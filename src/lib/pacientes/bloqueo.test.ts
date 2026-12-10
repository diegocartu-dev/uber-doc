// Un paciente bloqueado no entra más. Datos sintéticos.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cambiarEstadoPaciente, duracionDelBloqueo, BLOQUEO_INDEFINIDO } from "./bloqueo";

type Op = { tabla: string; payload?: Record<string, unknown> };

function baseFalsa(o: { esMedico?: boolean; esAdmin?: boolean; errBan?: string; errUpd?: string; paciente?: Record<string, unknown> | null } = {}) {
  const ops: Op[] = [];
  const bans: { id: string; ban: string }[] = [];
  const paciente = o.paciente === undefined ? { id: "p1", user_id: "u1", estado_cuenta: "activo" } : o.paciente;
  const cliente = {
    from(tabla: string) {
      const op: Op = { tabla };
      ops.push(op);
      const b = {
        select() { return b; },
        eq() { return b; },
        update(p: Record<string, unknown>) { op.payload = p; return b; },
        limit() {
          const hay = (tabla === "medicos" && o.esMedico) || (tabla === "admin_users" && o.esAdmin);
          return Promise.resolve({ data: hay ? [{ id: "x" }] : [], error: null });
        },
        maybeSingle() { return Promise.resolve({ data: paciente, error: null }); },
        then(r: (v: unknown) => unknown) { return Promise.resolve({ error: o.errUpd ? { message: o.errUpd } : null }).then(r); },
      };
      return b;
    },
    auth: { admin: { updateUserById(id: string, a: { ban_duration: string }) {
      bans.push({ id, ban: a.ban_duration });
      const falla = o.errBan && bans.length === 1;
      return Promise.resolve({ data: null, error: falla ? { message: o.errBan } : null });
    } } },
  };
  return { cliente: cliente as unknown as SupabaseClient, ops, bans };
}

test("duración: bloquear es indefinido, pausar por días, reactivar levanta", () => {
  assert.equal(duracionDelBloqueo("bloquear", null), BLOQUEO_INDEFINIDO);
  assert.equal(duracionDelBloqueo("pausar", 7), "168h");
  assert.equal(duracionDelBloqueo("pausar", null), BLOQUEO_INDEFINIDO);
  assert.equal(duracionDelBloqueo("reactivar", null), "none");
});

test("bloquear corta el login y después escribe la columna", async () => {
  const { cliente, ops, bans } = baseFalsa();
  const r = await cambiarEstadoPaciente(cliente, { pacienteId: "p1", accion: "bloquear", motivo: "m" });
  assert.deepEqual(r, { ok: true, estado: "bloqueado", userId: "u1" });
  assert.deepEqual(bans, [{ id: "u1", ban: BLOQUEO_INDEFINIDO }]);
  const upd = ops.find((x) => x.payload);
  assert.equal(upd?.payload?.estado_cuenta, "bloqueado");
});

test("nunca bloquea una cuenta que también es de un profesional o del equipo", async () => {
  for (const o of [{ esMedico: true }, { esAdmin: true }]) {
    const { cliente, bans, ops } = baseFalsa(o);
    const r = await cambiarEstadoPaciente(cliente, { pacienteId: "p1", accion: "bloquear", motivo: "m" });
    assert.equal(r.ok, false);
    assert.equal(bans.length, 0);
    assert.equal(ops.some((x) => x.payload), false);
  }
});

test("si el login no se pudo cortar, la columna no cambia", async () => {
  const { cliente, ops } = baseFalsa({ errBan: "caído" });
  const r = await cambiarEstadoPaciente(cliente, { pacienteId: "p1", accion: "bloquear", motivo: "m" });
  assert.equal(r.ok, false);
  assert.equal(ops.some((x) => x.payload), false);
});

test("si la columna falla, el login vuelve a como estaba", async () => {
  const { cliente, bans } = baseFalsa({ errUpd: "falló" });
  const r = await cambiarEstadoPaciente(cliente, { pacienteId: "p1", accion: "bloquear", motivo: "m" });
  assert.equal(r.ok, false);
  assert.deepEqual(bans.map((b) => b.ban), [BLOQUEO_INDEFINIDO, "none"]);
});

test("reactivar levanta el bloqueo sin mirar si es profesional", async () => {
  const { cliente, bans } = baseFalsa({ esMedico: true, paciente: { id: "p1", user_id: "u1", estado_cuenta: "bloqueado" } });
  const r = await cambiarEstadoPaciente(cliente, { pacienteId: "p1", accion: "reactivar", motivo: "motivo largo" });
  assert.equal(r.ok, true);
  assert.deepEqual(bans, [{ id: "u1", ban: "none" }]);
});

test("paciente inexistente: 404 y nada cambia", async () => {
  const { cliente, bans } = baseFalsa({ paciente: null });
  const r = await cambiarEstadoPaciente(cliente, { pacienteId: "p9", accion: "bloquear", motivo: "m" });
  assert.equal(r.ok, false);
  assert.equal(bans.length, 0);
});
