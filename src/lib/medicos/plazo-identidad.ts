// Desde cuándo corren los 30 días para completar la identidad (30/11/2026).
//
// Los avisos al profesional (aviso-identidad.ts) y el rechazo automático
// (rechazo-identidad.ts) miden el mismo plazo, y tiene que ser el mismo: nadie
// se rechaza sin haber tenido sus 30 días de avisos. El plazo arranca en lo
// último de estas tres cosas:
//   · el alta de la ficha;
//   · su última aprobación: un aprobado que vuelve a revisión (por ejemplo,
//     porque cambió la matrícula sin tener la identidad validada) arranca de
//     nuevo, no se rechaza en la pasada siguiente por la antigüedad del alta;
//   · el día en que empezaron los avisos (`PLAZO_CORRE_DESDE`): antes nadie le
//     escribía a una ficha en revisión, así que ninguna ficha vieja se rechaza
//     sin haber recibido los avisos.

import type { SupabaseClient } from "@supabase/supabase-js";

export const PLAZO_PARA_COMPLETAR_MS = 30 * 24 * 60 * 60 * 1000;
export const PLAZO_CORRE_DESDE = "2026-11-30T00:00:00-03:00";

// La palabra que escribe el panel y la aprobación automática en
// `admin_audit_log` (ACCION_APROBAR en aprobacion-automatica.ts; no se importa
// para no cerrar un ciclo de imports). El test compara las dos.
export const ACCION_APROBAR_EN_LOG = "aprobar_medico";

/** Momento (ms) en que arranca el plazo. NaN si el alta no es una fecha. Pura. */
export function inicioDelPlazo(createdAt: string | null, ultimaAprobacionAt: string | null | undefined): number {
  const alta = createdAt ? Date.parse(createdAt) : NaN;
  if (Number.isNaN(alta)) return NaN;
  const aprobacion = ultimaAprobacionAt ? Date.parse(ultimaAprobacionAt) : NaN;
  return Math.max(alta, Number.isNaN(aprobacion) ? alta : aprobacion, Date.parse(PLAZO_CORRE_DESDE));
}

/**
 * La última aprobación de cada ficha, del log de auditoría. `null` si no se
 * pudo leer: quien llama no decide nada con un "no sé".
 */
export async function ultimasAprobaciones(admin: SupabaseClient, ids: string[]): Promise<Map<string, string> | null> {
  const resultado = new Map<string, string>();
  // En tandas: con cientos de ids, una sola consulta no entra en la URL.
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await admin
      .from("admin_audit_log")
      .select("recurso_id, creado_en")
      .eq("recurso_tipo", "medico")
      .eq("accion", ACCION_APROBAR_EN_LOG)
      .in("recurso_id", ids.slice(i, i + 100));
    if (error) {
      console.error("[plazo-identidad] no se pudo leer las aprobaciones previas:", error.message);
      return null;
    }
    for (const fila of (data ?? []) as Array<{ recurso_id: string; creado_en: string }>) {
      const previa = resultado.get(fila.recurso_id);
      if (!previa || Date.parse(fila.creado_en) > Date.parse(previa)) resultado.set(fila.recurso_id, fila.creado_en);
    }
  }
  return resultado;
}
