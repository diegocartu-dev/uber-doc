// Derivación de un pedido sin respuesta (D3, aprobada por Diego el 05/10;
// construida el 10/12).
//
// A los 4 minutos de un pedido de consulta inmediata que el profesional no
// aceptó, la sala le muestra al paciente otros profesionales de la MISMA
// atención (`mismaAtencion`) y de su jurisdicción, disponibles ahora. Nunca es
// una sustitución silenciosa: el paciente elige y confirma, y recién ahí se
// cancela su pedido (sin cargo, `cambio_profesional`) y se crea el nuevo con lo
// que ya escribió (`cambiarDeProfesional` en src/app/clinica/actions.ts).
//
// Un pedido sin respuesta es siempre anterior al pago (se paga cuando el
// profesional acepta): derivar nunca toca plata. Con pago o con el profesional
// ya en la sala, no hay derivación. Tampoco para quien llegó por el link propio
// del profesional (consultorio privado): es su paciente.

/** Minutos sin respuesta a partir de los cuales se le ofrece otro profesional. */
export const MINUTOS_DERIVACION = 4;

export type PedidoParaDerivar = {
  estado: string | null;
  aceptada_at: string | null;
  created_at: string | null;
  sala_video_url: string | null;
  mp_status: string | null;
  pago_id?: string | null;
  /** El que llegó por el link propio del profesional es su paciente: no se deriva. */
  canal_origen?: string | null;
};

/** ¿Se le puede ofrecer otro profesional al paciente de este pedido, ahora? */
export function puedeDerivar(c: PedidoParaDerivar, ahoraMs: number): boolean {
  if (c.estado !== "esperando") return false;
  if (c.canal_origen === "consultorio_privado") return false;
  if (c.aceptada_at || c.sala_video_url || c.pago_id || c.mp_status === "approved") return false;
  const creado = Date.parse(c.created_at ?? "");
  if (!Number.isFinite(creado)) return false;
  return ahoraMs - creado >= MINUTOS_DERIVACION * 60_000;
}

/** Cuántos ms faltan para que la derivación corresponda (0 si ya corresponde). */
export function msHastaDerivar(createdAt: string, ahoraMs: number): number {
  const creado = Date.parse(createdAt);
  if (!Number.isFinite(creado)) return 0;
  return Math.max(0, creado + MINUTOS_DERIVACION * 60_000 - ahoraMs);
}
