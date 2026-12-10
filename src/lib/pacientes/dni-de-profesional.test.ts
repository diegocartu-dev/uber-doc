// Un profesional entra como profesional. Datos sintéticos.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { esDniDeProfesional, esErrorCuentaBloqueada, soloDigitos } from "./dni-de-profesional";

function base(filas: Record<string, unknown>[], error: { message: string } | null = null) {
  const pedidos: string[] = [];
  const b = {
    select() { return b; },
    eq(c: string, v: unknown) { pedidos.push(`${c}=${v}`); return b; },
    limit() { return Promise.resolve({ data: error ? null : filas, error }); },
  };
  return { cliente: { from: () => b } as unknown as SupabaseClient, pedidos };
}

const prof = { user_id: "u-prof", estado_registro: "aprobado", dado_de_baja: false, es_cuenta_test: false };

test("frena el DNI de un profesional de Docto en otra cuenta, comparando solo dígitos", async () => {
  const { cliente, pedidos } = base([prof]);
  assert.equal(await esDniDeProfesional(cliente, "12.345.678", "u-pac"), true);
  assert.deepEqual(pedidos, ["dni=12345678"]);
});

test("no frena al mismo usuario, a fichas de prueba, rechazadas ni dadas de baja", async () => {
  for (const f of [
    { ...prof, user_id: "u-pac" },
    { ...prof, es_cuenta_test: true },
    { ...prof, estado_registro: "rechazado" },
    { ...prof, dado_de_baja: true },
  ]) {
    const { cliente } = base([f]);
    assert.equal(await esDniDeProfesional(cliente, "12345678", "u-pac"), false, JSON.stringify(f));
  }
});

test("frena también si la ficha está en revisión o suspendida", async () => {
  for (const estado of ["pendiente", "en_revision", "suspendido"]) {
    const { cliente } = base([{ ...prof, estado_registro: estado }]);
    assert.equal(await esDniDeProfesional(cliente, "12345678", "u-pac"), true, estado);
  }
});

test("ante un error de la base o un DNI corto, no frena", async () => {
  assert.equal(await esDniDeProfesional(base([prof], { message: "caída" }).cliente, "12345678", "u-pac"), false);
  assert.equal(await esDniDeProfesional(base([prof]).cliente, "123", "u-pac"), false);
});

test("reconoce el error de Supabase de una cuenta bloqueada", () => {
  assert.equal(esErrorCuentaBloqueada({ message: "User is banned" }), true);
  assert.equal(esErrorCuentaBloqueada({ code: "user_banned", message: "x" }), true);
  assert.equal(esErrorCuentaBloqueada({ message: "Invalid login credentials" }), false);
  assert.equal(esErrorCuentaBloqueada(null), false);
  assert.equal(soloDigitos(" 20.123.456 "), "20123456");
});
