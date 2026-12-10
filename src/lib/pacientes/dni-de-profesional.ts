// Un profesional entra como profesional (Diego, 10/12).
//
// Las cuentas de paciente que más miraban la clínica eran de profesionales que
// abrían una segunda cuenta (casi siempre con Google) y cargaban su propio DNI.
// Al completar los datos del paciente, un DNI que es de un profesional de Docto
// frena el alta con «Ese DNI es de un profesional de Docto. Entrá con tu cuenta
// de profesional.» (texto aprobado por Diego el 10/12).
//
// No frena: las fichas de prueba, las rechazadas o dadas de baja (esa persona
// no es profesional de Docto y puede ser paciente), ni el mismo usuario.
// Si la consulta falla, no frena: ante la duda, el paciente sigue.
// `medicos.dni` no tiene grant para la sesión del usuario: va con service role.

import type { SupabaseClient } from "@supabase/supabase-js";

export function soloDigitos(dni: string | null | undefined): string {
  return (dni ?? "").replace(/\D/g, "");
}

export async function esDniDeProfesional(admin: SupabaseClient, dni: string, userId: string): Promise<boolean> {
  const limpio = soloDigitos(dni);
  if (limpio.length < 7) return false;
  const { data, error } = await admin
    .from("medicos")
    .select("user_id, estado_registro, dado_de_baja, es_cuenta_test")
    .eq("dni", limpio)
    .limit(5);
  if (error) {
    console.error("[dni-de-profesional] no se pudo consultar:", error.message);
    return false;
  }
  return (data ?? []).some(
    (m) => m.user_id !== userId && m.es_cuenta_test !== true && m.dado_de_baja !== true && m.estado_registro !== "rechazado",
  );
}

/** El texto del login para una cuenta bloqueada (aprobado por Diego el 10/12). */
export const MENSAJE_CUENTA_BLOQUEADA = "Esta cuenta está bloqueada. Si creés que es un error, escribinos a soporte@docto.com.ar.";

/** Supabase Auth responde así a un usuario con `ban_duration`. */
export function esErrorCuentaBloqueada(e: { message?: string; code?: string } | null | undefined): boolean {
  return !!e && (e.code === "user_banned" || /banned/i.test(e.message ?? ""));
}
