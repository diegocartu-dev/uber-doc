// Qué pasó con el pago, dicho para una persona (Diego, 03/12/2026: "necesitamos
// que tenga un mensaje simple y claro, porque esto no es entendible por mí", por
// el código `cc_rejected_high_risk` en el panel).
//
// Única fuente de verdad: el porqué de cada atención (diagnostico.ts), la ficha
// del panel y el mail al equipo usan esto. Nunca se muestra un código de Mercado
// Pago conocido. Uno que no está en la lista se muestra entre paréntesis, porque
// es la única pista que hay: se agrega acá con su traducción y deja de verse.
//
// El código crudo no se pierde: queda en `pago_rechazado.metadata.detalle`.

const RECHAZOS_MP: Record<string, string> = {
  cc_rejected_high_risk: "lo frenó por seguridad (su control antifraude), no por falta de saldo",
  cc_rejected_insufficient_amount: "al paciente no le alcanzó la plata",
  cc_rejected_call_for_authorize: "el banco pide que el paciente autorice el pago antes",
  cc_rejected_card_disabled: "la tarjeta no está activada",
  cc_rejected_card_error: "no pudo procesar esa tarjeta",
  cc_rejected_blacklist: "lo frenó por seguridad (su control antifraude), no por falta de saldo",
  cc_rejected_3ds_mandatory: "la tarjeta exige una verificación del banco que no se hizo",
  cc_amount_rate_limit_exceeded: "superó el límite del medio de pago",
  insufficient_amount: "al paciente no le alcanzó la plata",
  rejected_by_bank: "lo rechazó el banco",
  bank_error: "hubo un error del banco",
  rejected_by_regulations: "lo frenó una regulación",
  rejected_insufficient_data: "faltaban datos para aprobarlo",
  cc_rejected_duplicated_payment: "el paciente ya había hecho un pago igual hace un momento",
  cc_rejected_max_attempts: "el paciente llegó al límite de intentos con esa tarjeta",
  cc_rejected_invalid_installments: "la tarjeta no acepta esa cantidad de cuotas",
  cc_rejected_bad_filled_card_number: "el número de la tarjeta estaba mal cargado",
  cc_rejected_bad_filled_date: "el vencimiento de la tarjeta estaba mal cargado",
  cc_rejected_bad_filled_security_code: "el código de seguridad de la tarjeta estaba mal cargado",
  cc_rejected_bad_filled_other: "algún dato de la tarjeta estaba mal cargado",
  cc_rejected_other_reason: "el banco o la tarjeta no lo aprobó, sin decir por qué",
};

const limpiar = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** "Mercado Pago rechazó el pago: …", con el motivo en castellano. */
export function textoRechazoMp(statusDetail: string | null | undefined): string {
  const codigo = limpiar(statusDetail);
  if (!codigo || codigo === "sin motivo") return "Mercado Pago rechazó el pago y no tenemos el motivo";
  const motivo = RECHAZOS_MP[codigo];
  return motivo
    ? `Mercado Pago rechazó el pago: ${motivo}`
    : `Mercado Pago rechazó el pago por un motivo que todavía no tenemos traducido (${codigo})`;
}

// Los motivos que escribe `api/pago/crear-v2` cuando corta antes de llegar a MP.
const RECHAZOS_DOCTO: Record<string, string> = {
  cuenta_test: "es una cuenta de prueba",
  cobro_deshabilitado: "el cobro real está apagado",
  sin_cuenta_mp: "el profesional no tiene conectada su cuenta de Mercado Pago",
  sin_token: "no pudimos usar la cuenta de Mercado Pago del profesional",
  preferencia_mp: "Mercado Pago no aceptó crear el cobro",
};

/** El paciente tocó Pagar y lo cortó nuestro servidor. */
export function textoRechazoDocto(motivo: string): string {
  const codigo = limpiar(motivo);
  const texto = RECHAZOS_DOCTO[codigo];
  if (texto) return `El paciente tocó Pagar y no pudo: ${texto}`;
  return codigo && codigo !== "sin motivo"
    ? `El paciente tocó Pagar y nuestro servidor no lo dejó (${codigo})`
    : "El paciente tocó Pagar y nuestro servidor no lo dejó, sin registro del motivo";
}

const ESTADOS_MP: Record<string, string> = {
  approved: "aprobado",
  refunded: "devuelto",
  charged_back: "desconocido por el paciente ante su banco",
  in_mediation: "en reclamo en Mercado Pago",
  authorized: "autorizado, todavía sin cobrar",
  pending: "Mercado Pago todavía no lo confirmó",
  in_process: "Mercado Pago lo está revisando",
  cancelled: "el pago se canceló en Mercado Pago",
  rejected: "Mercado Pago rechazó el pago",
};

/** El estado de un pago de MP (`mp_status`) en castellano. */
export function textoEstadoMp(mpStatus: string | null | undefined): string {
  const estado = limpiar(mpStatus);
  if (!estado) return "sin estado registrado";
  return ESTADOS_MP[estado] ?? `estado sin traducir (${estado})`;
}

const ENTRO_PLATA = new Set(["approved", "refunded", "charged_back", "in_mediation"]);

/**
 * ¿Entró plata por esta atención? Un `pago_id` solo no alcanza: un pago
 * RECHAZADO también lo tiene, y la ficha decía "Pagado: $X (rejected)". Solo
 * cuenta sin estado en las filas viejas, que no lo guardaban.
 */
export function entroPlata(fila: { mp_status?: string | null; pago_id?: string | null }): boolean {
  const estado = limpiar(fila.mp_status);
  return estado ? ENTRO_PLATA.has(estado) : !!fila.pago_id;
}
