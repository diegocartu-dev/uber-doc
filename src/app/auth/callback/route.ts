import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { createAdminClient } from "@/lib/supabase/admin";
import { permiteAutoCrearPaciente } from "@/lib/instancia";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = searchParams.get("next") ?? "";
  const safeNext = next.startsWith("/") && !next.includes("://") ? next : "";

  // Links de recuperación vencidos/ya usados (o prefetcheados por el cliente de
  // mail): Supabase redirige SIN code. Mandar al login mudo es un dead-end — se
  // reencamina a pedir un link nuevo con aviso visible.
  const esRecuperacion = safeNext === "/auth/nueva-contrasena";

  // Una cuenta bloqueada (10/12): Supabase vuelve sin code y con el motivo.
  if (!code && /banned/i.test(searchParams.get("error_description") ?? "")) {
    return NextResponse.redirect(`${origin}/auth/login?motivo=bloqueada`);
  }

  if (!code) {
    return NextResponse.redirect(
      `${origin}${esRecuperacion ? "/auth/recuperar?motivo=link-invalido" : "/auth/login"}`
    );
  }

  const destination = safeNext && safeNext !== "/" ? safeNext : "/";
  const response = NextResponse.redirect(`${origin}${destination}`);

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          const cookieHeader = request.headers.get("cookie") ?? "";
          if (!cookieHeader) return [];
          return cookieHeader.split("; ").map((c) => {
            const [name, ...rest] = c.split("=");
            return { name, value: rest.join("=") };
          });
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const { error, data } = await supabase.auth.exchangeCodeForSession(code);

  if (error && /banned/i.test(error.message ?? "")) {
    return NextResponse.redirect(`${origin}/auth/login?motivo=bloqueada`);
  }

  if (error) {
    // Mismo criterio: en recuperación, el exchange fallido (link usado dos veces,
    // vencido, u otro navegador que el que lo pidió — PKCE) vuelve a pedir link.
    return NextResponse.redirect(
      `${origin}${esRecuperacion ? "/auth/recuperar?motivo=link-invalido" : "/auth/login"}`
    );
  }

  // Crear registro paciente si no existe (bypass RLS con admin client)
  // Solo para usuarios que NO son médicos NI admins.
  // Si es médico → forzar redirect a /dashboard (evita que caiga en / → onboarding).
  // Si es admin → redirect a /admin y NO crearle registro de paciente.
  if (data.user) {
    // Recuperación de contraseña: el link del mail loguea y va SIEMPRE a definir
    // la clave nueva, sin importar el rol (médico/paciente/admin). Tiene que ir
    // ANTES del ruteo por rol — la rama médico ignora `next` y se comería el flujo.
    if (safeNext === "/auth/nueva-contrasena") {
      return response;
    }

    const admin = createAdminClient();

    const { isAdmin } = await import("@/lib/admin-auth");
    if (await isAdmin(data.user.id)) {
      const adminResponse = NextResponse.redirect(`${origin}/admin`);
      response.cookies.getAll().forEach((cookie) => {
        adminResponse.cookies.set(cookie.name, cookie.value, cookie);
      });
      return adminResponse;
    }

    // Médico = rol en metadata (signUp de Fase A) O ficha ya existente. En el
    // registro nuevo la cuenta se crea (Fase A) ANTES de la ficha (Fase B), así
    // que NO alcanza con mirar la tabla. La ficha, si existe, manda a /dashboard
    // (preserva el comportamiento de los médicos ya registrados). Si es médico →
    // nunca se le crea fila de paciente.
    const esMedicoRol = data.user.user_metadata?.role === "medico";
    const { data: medicoRow } = await admin
      .from("medicos")
      .select("id")
      .eq("user_id", data.user.id)
      .maybeSingle();
    if (esMedicoRol || medicoRow) {
      // Con ficha → dashboard (médico existente). Sin ficha → completar registro
      // (recién confirmó el mail en Fase A).
      const dest = medicoRow ? "/dashboard" : "/registro-medico/continuar";
      const medicoResponse = NextResponse.redirect(`${origin}${dest}`);
      response.cookies.getAll().forEach((cookie) => {
        medicoResponse.cookies.set(cookie.name, cookie.value, cookie);
      });
      return medicoResponse;
    }

    // OPERADOR INSTITUCIONAL (spec institucional §11.9, gate #402): un operador
    // del call center que entre por acá (link de mail, recuperación) no es
    // médico ni admin — sin este check caería en la rama de abajo y se
    // AUTO-CREARÍA una fila de `pacientes`, contaminando el padrón institucional
    // (que es de alta provisionada, nunca de auto-registro). El gate por modo
    // vive ADENTRO de resolverRolInstitucional: en B2C devuelve null sin tocar
    // la DB y este bloque es un no-op idéntico al comportamiento actual.
    const { resolverRolInstitucional, rutaOperador } = await import(
      "@/lib/auth/rol-institucional"
    );
    const rolInstitucional = await resolverRolInstitucional(data.user.id);
    if (rolInstitucional) {
      const operadorResponse = NextResponse.redirect(`${origin}${rutaOperador(rolInstitucional)}`);
      response.cookies.getAll().forEach((cookie) => {
        operadorResponse.cookies.set(cookie.name, cookie.value, cookie);
      });
      return operadorResponse;
    }

    // No es médico → crear paciente si no existe.
    // En la instancia institucional el auto-create NO va (spec §5.3): el padrón
    // es de ALTA PROVISIONADA (R17) y una sesión sin ficha de paciente es un
    // error, no un usuario nuevo — crearla mete basura en el padrón provincial.
    // El check de operador de arriba ya cubre al call center; esto cubre al
    // resto (un enlace a un alta a medias, un usuario de prueba). En B2C
    // `permiteAutoCrearPaciente()` es true: idéntico a lo de siempre.
    if (permiteAutoCrearPaciente()) {
      const { data: existente } = await admin
        .from("pacientes")
        .select("id")
        .eq("user_id", data.user.id)
        .maybeSingle();

      if (!existente) {
        const fullName = data.user.user_metadata?.full_name ?? data.user.email?.split("@")[0] ?? "";
        await admin.from("pacientes").insert({
          user_id: data.user.id,
          nombre_completo: fullName,
          email: data.user.email ?? null,
        });
      }
    }
  }

  return response;
}
