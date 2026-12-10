// Derivación de un pedido sin respuesta. Datos sintéticos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { puedeDerivar, msHastaDerivar, MINUTOS_DERIVACION } from "./derivacion";

const T0 = Date.parse("2026-12-10T12:00:00-03:00");
const base = { estado: "esperando", aceptada_at: null, created_at: new Date(T0).toISOString(), sala_video_url: null, mp_status: null, pago_id: null };
const min = (m: number) => T0 + m * 60_000;

test("el plazo es de 4 minutos (lo aprobó Diego; cambiarlo vuelve a él)", () => {
  assert.equal(MINUTOS_DERIVACION, 4);
});

test("a los 4 minutos sin respuesta se puede derivar; antes, no", () => {
  assert.equal(puedeDerivar(base, min(3.9)), false);
  assert.equal(puedeDerivar(base, min(4)), true);
  assert.equal(puedeDerivar(base, min(9)), true);
});

test("aceptada, con pago, con sala o cerrada: no hay derivación", () => {
  for (const c of [
    { ...base, aceptada_at: new Date(min(2)).toISOString() },
    { ...base, mp_status: "approved" },
    { ...base, pago_id: "p1" },
    { ...base, sala_video_url: "https://sala" },
    { ...base, estado: "aceptada" },
    { ...base, estado: "cancelada" },
    { ...base, created_at: null },
    { ...base, canal_origen: "consultorio_privado" },
  ]) {
    assert.equal(puedeDerivar(c, min(6)), false, JSON.stringify(c));
  }
});

test("cuenta regresiva hasta la derivación", () => {
  assert.equal(msHastaDerivar(base.created_at, min(1)), 3 * 60_000);
  assert.equal(msHastaDerivar(base.created_at, min(5)), 0);
});
