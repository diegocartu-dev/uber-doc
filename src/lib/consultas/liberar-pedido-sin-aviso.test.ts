// Pedido liberado apenas WhatsApp rechaza el número del profesional. Datos sintéticos.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { liberarPedidoSinAviso } from "./sin-respuesta";

function baseFalsa(fila: Record<string, unknown> | null, error: { message: string } | null = null) {
  const llamadas: { payload?: Record<string, unknown>; filtros: string[] }[] = [];
  const cliente = {
    from(tabla: string) {
      const reg = { payload: undefined as Record<string, unknown> | undefined, filtros: [] as string[] };
      llamadas.push(reg);
      const b = {
        update(p: Record<string, unknown>) { reg.payload = p; return b; },
        eq(c: string, v: unknown) { reg.filtros.push(`${c}=${v}`); return b; },
        is(c: string, v: unknown) { reg.filtros.push(`${c} is ${v}`); return b; },
        or(f: string) { reg.filtros.push(`or ${f}`); return b; },
        select() { return b; },
        maybeSingle() { return Promise.resolve({ data: tabla === "consultas" ? fila : null, error }); },
      };
      return b;
    },
    rpc() { return Promise.resolve({ data: 1, error: null }); },
  };
  return { cliente: cliente as unknown as SupabaseClient, llamadas };
}

test("libera el pedido sin aceptar, condicionado a que siga esperando y sin pago", async () => {
  const { cliente, llamadas } = baseFalsa({ id: "c1" });
  assert.equal(await liberarPedidoSinAviso("c1", "m1", cliente), true);
  const u = llamadas[0];
  assert.equal(u.payload?.estado, "cancelada");
  assert.equal(u.payload?.resuelta_por, "sistema");
  assert.equal(u.payload?.resolucion_motivo, "aviso_no_llega");
  for (const f of ["id=c1", "medico_id=m1", "estado=esperando", "aceptada_at is null", "sala_video_url is null", "pago_id is null"]) {
    assert.ok(u.filtros.includes(f), f);
  }
});

test("si ya lo aceptaron o se pagó (no hay fila), no hace nada", async () => {
  const { cliente } = baseFalsa(null);
  assert.equal(await liberarPedidoSinAviso("c1", "m1", cliente), false);
});

test("un error de la base no lanza", async () => {
  const { cliente } = baseFalsa(null, { message: "falló" });
  assert.equal(await liberarPedidoSinAviso("c1", "m1", cliente), false);
});
