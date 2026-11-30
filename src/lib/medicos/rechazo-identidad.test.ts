// Rechazo automático a los 30 días sin completar la identidad. Datos sintéticos.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ACCION_RECHAZO_AUTOMATICO,
  decidirRechazoPorIdentidad,
  rechazarSinIdentidad,
  type FichaRechazo,
} from "./rechazo-identidad";
import { MOTIVO_DNI_NO_COINCIDE, MOTIVO_SIN_PROFESIONAL_EN_REFEPS } from "./matricula-refeps";
import { PLAZO_CORRE_DESDE } from "./plazo-identidad";

// Después del día en que empezaron los avisos (PLAZO_CORRE_DESDE).
const AHORA = Date.parse("2027-01-20T15:00:00-03:00");
const haceDias = (d: number) => new Date(AHORA - d * 86_400_000).toISOString();

const ficha = (cambios: Partial<FichaRechazo> = {}): FichaRechazo => ({
  estado_registro: "pendiente_revision",
  es_cuenta_test: false,
  dado_de_baja: false,
  created_at: haceDias(31),
  identidad_validada: false,
  biometria_exenta: false,
  didit_status: null,
  identidad_revision_motivo: null,
  ...cambios,
});

test("a los 30 días sin completar lo que le toca, se rechaza", () => {
  assert.equal(decidirRechazoPorIdentidad(ficha(), AHORA), true);
  assert.equal(decidirRechazoPorIdentidad(ficha({ didit_status: "Abandoned" }), AHORA), true);
  assert.equal(decidirRechazoPorIdentidad(ficha({ didit_status: "In Progress" }), AHORA), true);
  assert.equal(decidirRechazoPorIdentidad(ficha({ didit_status: "Declined" }), AHORA), true);
  assert.equal(decidirRechazoPorIdentidad(ficha({ didit_status: "In Review" }), AHORA), true);
  assert.equal(
    decidirRechazoPorIdentidad(ficha({ didit_status: "In Review", identidad_revision_motivo: MOTIVO_DNI_NO_COINCIDE }), AHORA),
    true
  );
  assert.equal(decidirRechazoPorIdentidad(ficha({ created_at: haceDias(30) }), AHORA), true);
});

test("antes de los 30 días, no", () => {
  assert.equal(decidirRechazoPorIdentidad(ficha({ created_at: haceDias(29) }), AHORA), false);
  assert.equal(decidirRechazoPorIdentidad(ficha({ created_at: null }), AHORA), false);
  assert.equal(decidirRechazoPorIdentidad(ficha({ created_at: "no es una fecha" }), AHORA), false);
});

test("si lo que falta es del equipo o de Docto, o ya está habilitada, no", () => {
  assert.equal(decidirRechazoPorIdentidad(ficha({ didit_status: "Approved" }), AHORA), false);
  assert.equal(
    decidirRechazoPorIdentidad(ficha({ didit_status: "In Review", identidad_revision_motivo: MOTIVO_SIN_PROFESIONAL_EN_REFEPS }), AHORA),
    false
  );
  assert.equal(decidirRechazoPorIdentidad(ficha({ identidad_validada: true }), AHORA), false);
  assert.equal(decidirRechazoPorIdentidad(ficha({ biometria_exenta: true }), AHORA), false);
});

test("una aprobación previa reinicia el plazo, y ninguna ficha se rechaza antes de sus 30 días de avisos", () => {
  // Aprobado que volvió a revisión hace 3 días: no se rechaza por la antigüedad del alta.
  assert.equal(decidirRechazoPorIdentidad(ficha({ created_at: haceDias(300), ultima_aprobacion_at: haceDias(3) }), AHORA), false);
  assert.equal(decidirRechazoPorIdentidad(ficha({ created_at: haceDias(300), ultima_aprobacion_at: haceDias(31) }), AHORA), true);
  // Una ficha vieja no se rechaza hasta 30 días después del día en que empezaron los avisos.
  const lanzamiento = Date.parse(PLAZO_CORRE_DESDE);
  const vieja = ficha({ created_at: "2026-09-01T12:00:00-03:00" });
  assert.equal(decidirRechazoPorIdentidad(vieja, lanzamiento + 3600_000), false);
  assert.equal(decidirRechazoPorIdentidad(vieja, lanzamiento + 29 * 86_400_000), false);
  assert.equal(decidirRechazoPorIdentidad(vieja, lanzamiento + 30 * 86_400_000), true);
});

test("solo fichas en revisión, reales y sin baja", () => {
  for (const estado of ["aprobado", "rechazado", "suspendido", null]) {
    assert.equal(decidirRechazoPorIdentidad(ficha({ estado_registro: estado }), AHORA), false);
  }
  assert.equal(decidirRechazoPorIdentidad(ficha({ es_cuenta_test: true }), AHORA), false);
  assert.equal(decidirRechazoPorIdentidad(ficha({ dado_de_baja: true }), AHORA), false);
});

// ─── El barrido ──────────────────────────────────────────────────────────────

type Fila = Record<string, unknown>;

function baseFalsa(
  filas: Fila[],
  opciones: { antesDeEscribir?: (f: Fila) => void; aprobaciones?: Array<{ recurso_id: string; creado_en: string }>; fallaRastro?: boolean } = {}
) {
  const log: Fila[] = [];
  const updates: Array<{ payload: Fila; filtros: Array<[string, unknown]> }> = [];
  let proximoId = 1;
  const cliente = {
    from(tabla: string) {
      let op: "select" | "update" | "insert" | "delete" = "select";
      let payload: Fila = {};
      const filtros: Array<[string, unknown]> = [];
      const b = {
        select() { return b; },
        update(p: Fila) { op = "update"; payload = p; return b; },
        insert(p: Fila) { op = "insert"; payload = p; return b; },
        delete() { op = "delete"; return b; },
        eq(col: string, v: unknown) { filtros.push([col, v]); return b; },
        in() { return b; },
        not() { return b; },
        lt() { return b; },
        order() { return b; },
        limit() { return b; },
        then(ok: (r: { data: unknown; error: unknown }) => void) {
          const r = (data: unknown, error: unknown = null) => Promise.resolve({ data, error }).then(ok);
          if (tabla === "admin_audit_log") {
            if (op === "select") return r(opciones.aprobaciones ?? []);
            if (op === "insert") {
              if (opciones.fallaRastro) return r(null, { message: "falló" });
              const fila = { id: proximoId++, ...payload };
              log.push(fila);
              return r([{ id: fila.id }]);
            }
            if (op === "delete") {
              const id = filtros.find(([c]) => c === "id")?.[1];
              const i = log.findIndex((f) => f.id === id);
              if (i >= 0) log.splice(i, 1);
              return r(null);
            }
          }
          if (op === "select") return r(filas.map((f) => ({ ...f })));
          updates.push({ payload, filtros });
          const fila = filas.find((f) => f.id === filtros.find(([c]) => c === "id")?.[1]);
          if (!fila) return r([]);
          opciones.antesDeEscribir?.(fila);
          if (!filtros.every(([c, v]) => fila[c] === v)) return r([]);
          Object.assign(fila, payload);
          return r([{ id: fila.id }]);
        },
      };
      return b;
    },
  };
  return { cliente: cliente as unknown as SupabaseClient, log, updates, filas };
}

test("rechaza con la ficha como se leyó y deja el rastro sin administrador", async () => {
  const { cliente, log, updates, filas } = baseFalsa([
    { id: "a", ...ficha() },
    { id: "b", ...ficha({ created_at: haceDias(3) }) },
    { id: "c", ...ficha({ didit_status: "Approved" }) },
  ]);
  const r = await rechazarSinIdentidad(cliente, { ahora: () => AHORA });
  assert.deepEqual(r, { rechazadas: 1 });
  assert.equal(filas[0].estado_registro, "rechazado");
  assert.equal(filas[0].verificado, false);
  assert.equal(filas[0].disponible, false);
  assert.equal(filas[1].estado_registro, "pendiente_revision");
  assert.equal(filas[2].estado_registro, "pendiente_revision");
  assert.equal(updates.length, 1);
  assert.deepEqual(Object.fromEntries(updates[0].filtros), { id: "a", estado_registro: "pendiente_revision", identidad_validada: false });
  assert.equal(log.length, 1);
  assert.equal(log[0].accion, ACCION_RECHAZO_AUTOMATICO);
  assert.equal(log[0].admin_user_id, null);
  assert.equal(log[0].recurso_id, "a");
});

test("al que tuvo una aprobación hace poco no lo rechaza", async () => {
  const { cliente, filas } = baseFalsa([{ id: "a", ...ficha({ created_at: haceDias(300) }) }], {
    aprobaciones: [
      { recurso_id: "a", creado_en: haceDias(200) },
      { recurso_id: "a", creado_en: haceDias(2) },
    ],
  });
  assert.deepEqual(await rechazarSinIdentidad(cliente, { ahora: () => AHORA }), { rechazadas: 0 });
  assert.equal(filas[0].estado_registro, "pendiente_revision");
});

test("si en el medio validó la identidad, no la rechaza y el rastro se borra", async () => {
  const { cliente, log, filas } = baseFalsa([{ id: "a", ...ficha() }], {
    antesDeEscribir: (f) => { f.identidad_validada = true; },
  });
  const r = await rechazarSinIdentidad(cliente, { ahora: () => AHORA });
  assert.deepEqual(r, { rechazadas: 0 });
  assert.equal(filas[0].estado_registro, "pendiente_revision");
  assert.equal(log.length, 0);
});

test("sin rastro no hay rechazo: la puerta de vuelta depende de él", async () => {
  const { cliente, filas, updates } = baseFalsa([{ id: "a", ...ficha() }], { fallaRastro: true });
  assert.deepEqual(await rechazarSinIdentidad(cliente, { ahora: () => AHORA }), { rechazadas: 0 });
  assert.equal(filas[0].estado_registro, "pendiente_revision");
  assert.equal(updates.length, 0);
});
