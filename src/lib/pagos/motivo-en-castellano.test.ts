import { test } from "node:test";
import assert from "node:assert/strict";
import { entroPlata, textoEstadoMp, textoRechazoDocto, textoRechazoMp } from "./motivo-en-castellano";

test("un motivo conocido de Mercado Pago nunca muestra el código", () => {
  const t = textoRechazoMp("cc_rejected_high_risk");
  assert.equal(t, "Mercado Pago rechazó el pago: lo frenó por seguridad (su control antifraude), no por falta de saldo");
  for (const c of ["cc_rejected_insufficient_amount", "cc_rejected_other_reason", " CC_REJECTED_CALL_FOR_AUTHORIZE "]) {
    assert.doesNotMatch(textoRechazoMp(c), /rejected/i);
  }
});

test("sin motivo se dice que no lo tenemos; uno desconocido deja la pista", () => {
  for (const c of [null, undefined, "", "sin motivo"]) {
    assert.equal(textoRechazoMp(c), "Mercado Pago rechazó el pago y no tenemos el motivo");
  }
  assert.match(textoRechazoMp("codigo_nuevo"), /\(codigo_nuevo\)/);
});

test("lo que corta nuestro servidor también va en castellano", () => {
  assert.equal(textoRechazoDocto("sin_cuenta_mp"), "El paciente tocó Pagar y no pudo: el profesional no tiene conectada su cuenta de Mercado Pago");
  assert.match(textoRechazoDocto("otro_gate"), /\(otro_gate\)/);
  assert.doesNotMatch(textoRechazoDocto("sin motivo"), /\(/);
});

test("el estado del pago, en castellano", () => {
  assert.equal(textoEstadoMp("approved"), "aprobado");
  assert.equal(textoEstadoMp(null), "sin estado registrado");
});

test("un pago rechazado tiene pago_id y no es plata que entró", () => {
  assert.equal(entroPlata({ mp_status: "rejected", pago_id: "1" }), false);
  assert.equal(entroPlata({ mp_status: "pending", pago_id: "1" }), false);
  assert.equal(entroPlata({ mp_status: "approved", pago_id: null }), true);
  assert.equal(entroPlata({ mp_status: "refunded", pago_id: "1" }), true);
  assert.equal(entroPlata({ mp_status: null, pago_id: "1" }), true);
  assert.equal(entroPlata({ mp_status: null, pago_id: null }), false);
});
