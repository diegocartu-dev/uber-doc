// Solo se bloquea cuando WhatsApp dice que el número no puede recibir mensajes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { esDestinatarioInvalido, levantarBloqueoWhatsApp, motivoDeCodigo } from "./bloqueo-whatsapp";

test("bloquean los errores de destinatario inválido; un corte o un aviso demorado, no", () => {
  for (const c of ["63024", "63003", "21211", "21614"]) assert.equal(esDestinatarioInvalido(c), true);
  for (const c of [null, undefined, "", "30003", "30008", "63016"]) assert.equal(esDestinatarioInvalido(c), false);
});

test("el motivo se le explica al profesional en criollo", () => {
  assert.match(motivoDeCodigo("63024"), /no tiene WhatsApp activo/);
  assert.match(motivoDeCodigo("21614"), /no es un celular/);
});

/** Cliente falso: `bloqueo` es la fila activa (o null) y se anota lo que pasa. */
function clienteFalso(bloqueo: { previo: unknown } | null, pasos: string[]) {
  return {
    from: (tabla: string) => ({
      update: () => {
        pasos.push(`update ${tabla}`);
        const q = {
          eq: () => q,
          is: () => q,
          select: () => q,
          maybeSingle: async () => ({ data: bloqueo, error: null }),
          then: (ok: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(ok),
        };
        return q;
      },
    }),
  } as unknown as NonNullable<Parameters<typeof levantarBloqueoWhatsApp>[2]>["admin"];
}

test("al levantar un bloqueo se prueba el número, después de devolver la visibilidad", async () => {
  const pasos: string[] = [];
  const admin = clienteFalso({ previo: { oculto_clinica: false, visible_consultorio_particular: true } }, pasos);
  const r = await levantarBloqueoWhatsApp("m1", "cambio_celular", {
    admin,
    probarNumero: async (id) => { pasos.push(`prueba ${id}`); },
  });
  assert.equal(r, true);
  assert.deepEqual(pasos, ["update medicos_bloqueos", "update medicos", "prueba m1"]);
});

test("sin bloqueo activo, guardar el celular no manda nada", async () => {
  const pasos: string[] = [];
  const r = await levantarBloqueoWhatsApp("m1", "cambio_celular", {
    admin: clienteFalso(null, pasos),
    probarNumero: async () => { pasos.push("prueba"); },
  });
  assert.equal(r, false);
  assert.ok(!pasos.includes("prueba"));
});

test("si la prueba falla, el bloqueo queda levantado igual", async () => {
  const r = await levantarBloqueoWhatsApp("m1", "admin", {
    admin: clienteFalso({ previo: {} }, []),
    probarNumero: async () => { throw new Error("sin red"); },
  });
  assert.equal(r, true);
});
