// Rechazo automático de la ficha que no completa la identidad (30/11/2026).
//
// Diego: "el proceso no debe dejarlos pendientes de nada, debe rechazarlos y
// hacer que ellos hagan nuevamente la parte pendiente". Una ficha en revisión a
// la que le falta un paso del profesional (la verificación de identidad sin
// hacer, a medias o para repetir, `esperaAlProfesional`) recibe avisos durante
// 30 días (aviso-identidad.ts). Pasados los 30 días sin completarla, el sistema
// la rechaza: sale de la revisión y queda en «Rechazados», con el rastro en el
// log de auditoría y sin administrador. Los 30 días son los mismos de los
// avisos: corren desde el alta, la última aprobación o el día en que empezaron
// los avisos, lo que sea último (plazo-identidad.ts).
//
// No es una decisión de una persona: si el profesional vuelve y completa la
// verificación, la aprobación automática la toma igual que a una en revisión
// (aprobacion-automatica.ts mira esta acción). Un rechazo o una suspensión del
// equipo, en cambio, no los deshace el sistema.
//
// No se le manda un mail aparte: ya recibió los avisos de esos 30 días. Su
// pantalla le sigue ofreciendo la verificación.
//
// Solo B2C (el institucional no tiene ni la biometría ni los avisos).

import type { SupabaseClient } from "@supabase/supabase-js";
import { esInstitucional } from "@/lib/instancia";
import { esperaAlProfesional, pasoIdentidadDeFicha } from "./estado-identidad";
import { inicioDelPlazo, PLAZO_PARA_COMPLETAR_MS, ultimasAprobaciones } from "./plazo-identidad";

export const ACCION_RECHAZO_AUTOMATICO = "rechazo_automatico_identidad";
export const ACCION_VUELVE_A_REVISION = "vuelve_a_revision_identidad";
const ACCIONES_DEL_EQUIPO = ["rechazar_medico", "suspender_medico"];
const MAX_POR_PASADA = 20;
const MAX_LEIDAS = 500;

export interface FichaRechazo {
  estado_registro: string | null;
  es_cuenta_test: boolean | null;
  dado_de_baja: boolean | null;
  created_at: string | null;
  identidad_validada: boolean | null;
  biometria_exenta: boolean | null;
  didit_status: string | null;
  identidad_revision_motivo: string | null;
  /** Última aprobación de la ficha (del log de auditoría), si tuvo. */
  ultima_aprobacion_at?: string | null;
}

/** ¿Esta ficha se rechaza ahora por no completar la identidad? Pura. */
export function decidirRechazoPorIdentidad(f: FichaRechazo, ahoraMs: number): boolean {
  if (f.estado_registro !== "pendiente_revision") return false;
  if (f.es_cuenta_test === true || f.dado_de_baja === true) return false;
  if (!esperaAlProfesional(pasoIdentidadDeFicha(f))) return false;
  const inicio = inicioDelPlazo(f.created_at, f.ultima_aprobacion_at);
  // Sin fecha de alta no se sabe cuánto lleva: no se rechaza.
  if (Number.isNaN(inicio)) return false;
  return ahoraMs - inicio >= PLAZO_PARA_COMPLETAR_MS;
}

/**
 * Barrido del cron. Rechaza las fichas que cumplen la regla y deja el rastro.
 * Nunca lanza: devuelve cuántas rechazó.
 */
export async function rechazarSinIdentidad(
  admin: SupabaseClient,
  deps: { ahora?: () => number } = {}
): Promise<{ rechazadas: number }> {
  if (esInstitucional()) return { rechazadas: 0 };
  const ahora = (deps.ahora ?? Date.now)();
  try {
    const { data, error } = await admin
      .from("medicos")
      .select("id, estado_registro, es_cuenta_test, dado_de_baja, created_at, identidad_validada, biometria_exenta, didit_status, identidad_revision_motivo")
      .eq("estado_registro", "pendiente_revision")
      .eq("identidad_validada", false)
      .not("es_cuenta_test", "is", true)
      .not("dado_de_baja", "is", true)
      .lt("created_at", new Date(ahora - PLAZO_PARA_COMPLETAR_MS).toISOString())
      .order("created_at", { ascending: true })
      .limit(MAX_LEIDAS);
    if (error) {
      console.error("[rechazo-identidad] no se pudo leer las fichas en revisión:", error.message);
      return { rechazadas: 0 };
    }
    const fichas = (data ?? []) as Array<FichaRechazo & { id: string }>;
    // Sin saber si tuvo una aprobación previa no se rechaza a nadie.
    const aprobaciones = await ultimasAprobaciones(admin, fichas.map((f) => f.id));
    if (!aprobaciones) return { rechazadas: 0 };
    let rechazadas = 0;
    for (const ficha of fichas) {
      if (rechazadas >= MAX_POR_PASADA) break;
      if (!decidirRechazoPorIdentidad({ ...ficha, ultima_aprobacion_at: aprobaciones.get(ficha.id) ?? null }, ahora)) continue;
      // El rastro va ANTES del cambio: sin él, la ficha quedaría rechazada sin
      // la puerta de vuelta (la aprobación automática y su pantalla lo buscan).
      // Si no se puede escribir, no se rechaza.
      const { data: rastro, error: errAudit } = await admin
        .from("admin_audit_log")
        .insert({
          admin_user_id: null,
          accion: ACCION_RECHAZO_AUTOMATICO,
          recurso_tipo: "medico",
          recurso_id: ficha.id,
          motivo: "Rechazo automático: 30 días sin completar la verificación de identidad",
          metadata: { actor: "sistema", paso: pasoIdentidadDeFicha(ficha), didit_status: ficha.didit_status },
        })
        .select("id");
      if (errAudit || !rastro?.length) {
        console.error("[rechazo-identidad] no se pudo dejar el rastro; no se rechaza:", errAudit?.message);
        continue;
      }
      // Solo si sigue como se leyó: si en el medio validó la identidad o alguien
      // la decidió a mano, no se pisa, y el rastro se borra.
      const { data: escritas, error: errEscritura } = await admin
        .from("medicos")
        .update({ estado_registro: "rechazado", verificado: false, disponible: false })
        .eq("id", ficha.id)
        .eq("estado_registro", "pendiente_revision")
        .eq("identidad_validada", false)
        .select("id");
      if (errEscritura || !escritas?.length) {
        if (errEscritura) console.error("[rechazo-identidad] no se pudo rechazar la ficha:", errEscritura.message);
        const { error: errBorrar } = await admin.from("admin_audit_log").delete().eq("id", (rastro[0] as { id: number }).id);
        if (errBorrar) console.error("[rechazo-identidad] quedó un rastro de un rechazo que no se hizo:", errBorrar.message);
        continue;
      }
      rechazadas++;
    }
    return { rechazadas };
  } catch (e) {
    console.error("[rechazo-identidad] el barrido falló:", e instanceof Error ? e.message : e);
    return { rechazadas: 0 };
  }
}

/**
 * La ficha que rechazó el sistema volvió, hizo la verificación y Didit la
 * aprobó, pero el cruce de Docto no cerró (matrícula sin una única respuesta,
 * DNI que REFEPS no encuentra). Eso es trabajo del equipo: vuelve a revisión
 * para que aparezca en «Pendientes». Una ficha que rechazó o suspendió una
 * persona no se toca. Nunca lanza.
 */
export async function devolverARevisionSiLaRechazoElSistema(admin: SupabaseClient, medicoId: string): Promise<boolean> {
  try {
    const { data: historial, error } = await admin
      .from("admin_audit_log")
      .select("accion")
      .eq("recurso_tipo", "medico")
      .eq("recurso_id", medicoId)
      .in("accion", [ACCION_RECHAZO_AUTOMATICO, ...ACCIONES_DEL_EQUIPO]);
    if (error || !historial) {
      if (error) console.error("[rechazo-identidad] no se pudo leer el historial:", error.message);
      return false;
    }
    const acciones = (historial as Array<{ accion: string }>).map((h) => h.accion);
    if (!acciones.includes(ACCION_RECHAZO_AUTOMATICO)) return false;
    if (acciones.some((a) => ACCIONES_DEL_EQUIPO.includes(a))) return false;
    const { data: escritas, error: errEscritura } = await admin
      .from("medicos")
      .update({ estado_registro: "pendiente_revision" })
      .eq("id", medicoId)
      .eq("estado_registro", "rechazado")
      .select("id");
    if (errEscritura) {
      console.error("[rechazo-identidad] no se pudo devolver a revisión:", errEscritura.message);
      return false;
    }
    if (!escritas?.length) return false;
    const { error: errAudit } = await admin.from("admin_audit_log").insert({
      admin_user_id: null,
      accion: ACCION_VUELVE_A_REVISION,
      recurso_tipo: "medico",
      recurso_id: medicoId,
      motivo: "Completó la verificación y el cruce quedó para el equipo: vuelve a revisión",
      metadata: { actor: "sistema" },
    });
    if (errAudit) console.error("[rechazo-identidad] la vuelta a revisión no quedó en el log:", errAudit.message);
    return true;
  } catch (e) {
    console.error("[rechazo-identidad] devolverARevision falló:", e instanceof Error ? e.message : e);
    return false;
  }
}
