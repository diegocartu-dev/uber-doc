// Cuántas fichas en revisión esperan algo del EQUIPO (30/11/2026).
//
// Diego: "no quiero ver ahí cosas que terminan en un mail para que hagan ellos
// de nuevo". Una ficha a la que le falta un paso del profesional (no empezó la
// verificación de identidad, la dejó a medias o la tiene que repetir) no es
// trabajo del equipo: no cuenta en el globito del menú ni en los tableros, y en
// el panel va a «Le falta un paso», no a «Pendientes». Qué le toca a cada ficha
// lo decide `pasoIdentidadDeFicha`.

import type { SupabaseClient } from "@supabase/supabase-js";
import { esInstitucional } from "@/lib/instancia";
import { esperaAlProfesional, pasoIdentidadDeFicha } from "./estado-identidad";

export async function contarPendientesDelEquipo(admin: SupabaseClient): Promise<number> {
  const { data, error } = await admin
    .from("medicos")
    .select("identidad_validada, biometria_exenta, didit_status, identidad_revision_motivo")
    .eq("estado_registro", "pendiente_revision")
    .eq("es_cuenta_test", false);
  if (error) {
    console.error("[pendientes-equipo] no se pudo contar las fichas en revisión:", error.message);
    return 0;
  }
  // En la instancia institucional no hay biometría ni avisos: cuenta todo.
  if (esInstitucional()) return (data ?? []).length;
  return (data ?? []).filter((f) => !esperaAlProfesional(pasoIdentidadDeFicha(f))).length;
}
