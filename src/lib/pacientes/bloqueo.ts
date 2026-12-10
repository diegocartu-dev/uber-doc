// Una cuenta de paciente pausada o bloqueada no entra más (10/12).
//
// Hasta el 10/12, «Pausar» y «Bloquear» del panel solo escribían
// `pacientes.estado_cuenta`, y nada leía esa columna: el paciente seguía
// entrando. Ahora el estado se hace cumplir donde no hay vuelta: en el login.
// Supabase Auth rechaza la sesión de un usuario con `ban_duration`, con
// contraseña o con Google, y también la renovación de una sesión abierta.
//
// Una sola puerta: la usan el panel (/api/admin/pacientes) y cualquier script.
// Nunca se bloquea así una cuenta que también es de un profesional o del equipo:
// el bloqueo es del usuario entero y lo dejaría afuera de su panel.

import type { SupabaseClient } from "@supabase/supabase-js";

export type AccionCuenta = "pausar" | "bloquear" | "reactivar";
export type EstadoCuenta = "activo" | "pausado" | "bloqueado";

/** Cien años: Supabase no tiene "para siempre". */
export const BLOQUEO_INDEFINIDO = "876000h";

/** El `ban_duration` que corresponde a cada acción. `dias` solo vale para pausar. */
export function duracionDelBloqueo(accion: AccionCuenta, dias: number | null): string {
  if (accion === "reactivar") return "none";
  if (accion === "pausar" && dias && dias > 0) return `${Math.round(dias * 24)}h`;
  return BLOQUEO_INDEFINIDO;
}

export function estadoDe(accion: AccionCuenta): EstadoCuenta {
  return accion === "reactivar" ? "activo" : accion === "pausar" ? "pausado" : "bloqueado";
}

export type ResultadoCambio =
  | { ok: true; estado: EstadoCuenta; userId: string }
  | { ok: false; status: number; error: string };

/**
 * Cambia el estado de la cuenta de un paciente y lo hace cumplir en el login.
 * Primero el login (si falla, la columna no cambia y no miente); después la
 * columna (si falla, se intenta devolver el login a como estaba).
 */
export async function cambiarEstadoPaciente(
  admin: SupabaseClient,
  p: { pacienteId: string; accion: AccionCuenta; motivo: string; dias?: number | null; estadoHasta?: string | null },
): Promise<ResultadoCambio> {
  const { data: pac, error: errPac } = await admin
    .from("pacientes")
    .select("id, user_id, estado_cuenta")
    .eq("id", p.pacienteId)
    .maybeSingle();
  if (errPac) return { ok: false, status: 500, error: errPac.message };
  if (!pac?.user_id) return { ok: false, status: 404, error: "Paciente no encontrado" };
  const userId = String(pac.user_id);

  if (p.accion !== "reactivar") {
    const [{ data: med, error: errMed }, { data: adm, error: errAdm }] = await Promise.all([
      admin.from("medicos").select("id").eq("user_id", userId).limit(1),
      admin.from("admin_users").select("id").eq("user_id", userId).limit(1),
    ]);
    if (errMed || errAdm) return { ok: false, status: 500, error: (errMed ?? errAdm)!.message };
    if ((med?.length ?? 0) > 0 || (adm?.length ?? 0) > 0) {
      return { ok: false, status: 409, error: "Esta cuenta también es de un profesional o del equipo: bloquearla lo dejaría afuera de su panel" };
    }
  }

  const { error: errBan } = await admin.auth.admin.updateUserById(userId, {
    ban_duration: duracionDelBloqueo(p.accion, p.dias ?? null),
  });
  if (errBan) return { ok: false, status: 502, error: `No se pudo cambiar el acceso: ${errBan.message}` };

  const estado = estadoDe(p.accion);
  const { error: errUpd } = await admin
    .from("pacientes")
    .update({ estado_cuenta: estado, motivo_estado: p.motivo, estado_hasta: p.estadoHasta ?? null })
    .eq("id", p.pacienteId);
  if (errUpd) {
    // Volver el login a como estaba la columna, para que las dos digan lo mismo.
    const previo = (pac.estado_cuenta as EstadoCuenta | null) ?? "activo";
    const deshacer = previo === "activo" ? "none" : BLOQUEO_INDEFINIDO;
    const { error: errDeshacer } = await admin.auth.admin.updateUserById(userId, { ban_duration: deshacer });
    if (errDeshacer) console.error("[bloqueo-paciente] el acceso y la columna quedaron distintos:", userId, errDeshacer.message);
    return { ok: false, status: 500, error: errUpd.message };
  }
  return { ok: true, estado, userId };
}
