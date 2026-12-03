export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { entroPlata, textoEstadoMp, textoRechazoMp } from "@/lib/pagos/motivo-en-castellano";
import { ArrowLeft, Stethoscope, User, FileText, CircleDollarSign, Clock } from "lucide-react";

// El reloj se lee acá y no en el cuerpo del componente: esta página es un
// Server Component y se evalúa una vez por request, pero la regla de pureza de
// React no distingue server de cliente.
function ahoraMs(): number {
  return new Date().getTime();
}


// Ficha de detalle de una atención (pedido Diego 04/08, tras un reclamo de un
// paciente que no recibió su documentación): toda la
// línea de tiempo, la plata, los documentos y los DATOS DE MÉDICO Y PACIENTE
// en un solo lugar — sin bucear en la base. /admin/layout ya gatea isAdmin.

const CIERRE_LABEL: Record<string, string> = {
  medico: "el médico tocó Finalizar",
  paciente: "el paciente cerró su pantalla final",
  webhook_video: "la sala de video quedó vacía (cierre automático)",
  desconexion: "desconexión sin retorno (cierre automático)",
  cierre_automatico: "cierre nocturno automático (quedó abierta)",
  rejoin_expirado: "corte sin reconexión, cerrada por el repaso de respaldo",
  admin_forzado: "cerrada a mano desde el panel admin",
};

const fmtHora = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("es-AR", {
        day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
        hour12: false, timeZone: "America/Argentina/Buenos_Aires",
      })
    : null;

const fmtARS = (n: number | null) =>
  n == null ? "—" : new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 }).format(Number(n));

export default async function DetalleAtencionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tipo?: string }>;
}) {
  const { id } = await params;
  const { tipo } = await searchParams;
  const esTurno = tipo === "turno";
  const admin = createAdminClient();

  const tabla = esTurno ? "turnos" : "consultas";
  const { data: at } = await admin.from(tabla).select("*").eq("id", id).maybeSingle();
  if (!at) notFound();

  const [{ data: medico }, { data: docs }, { data: refund }, { data: presencia }, { data: rechazos }] = await Promise.all([
    admin
      .from("medicos")
      .select("id, nombre_completo, especialidad, email_personal, celular_personal, telefono, jurisdicciones, estado_registro, disponible")
      .eq("id", at.medico_id)
      .maybeSingle(),
    admin.from("documentos").select("tipo, created_at").eq(esTurno ? "turno_id" : "consulta_id", id),
    admin.from("refunds_pendientes").select("estado, neto_medico, application_fee").eq("tipo", esTurno ? "turno" : "consulta").eq("recurso_id", id).maybeSingle(),
    // Quién entró de verdad a la videollamada (`video_presencia`, lib/video/presencia).
    // `en_curso_at` NO es eso: en una consulta inmediata lo escribe el pago al
    // acreditarse. La ficha decía "Video iniciado" sobre una paciente que nunca
    // entró (caso 13/10/2026, dos veces).
    admin.from("video_presencia").select("rol, evento, ocurrido_at").eq("tipo", esTurno ? "turno" : "consulta").eq("recurso_id", id).order("ocurrido_at", { ascending: true }),
    // El motivo del rechazo de ESTE pago, no el de otro intento.
    admin.from("eventos_funnel").select("metadata").eq("evento", "pago_rechazado").eq("metadata->>recursoId", id).eq("metadata->>paymentId", String(at.pago_id ?? "")).order("created_at", { ascending: false }).limit(1),
  ]);

  const entroMedico = (presencia ?? []).find((p) => p.rol === "medico" && p.evento === "joined")?.ocurrido_at ?? null;
  const entroPaciente = (presencia ?? []).find((p) => p.rol === "paciente" && p.evento === "joined")?.ocurrido_at ?? null;
  // "Nunca entró" solo con evidencia: hubo presencia (alguien entró) y la atención ya cerró.
  const cerradaEn = (at.completada_at ?? at.resuelta_at ?? null) as string | null;
  const pacienteNuncaEntro = (presencia ?? []).length > 0 && !entroPaciente && !!cerradaEn ? cerradaEn : null;

  // consultas.paciente_id = user_id; turnos.paciente_id = pacientes.id → doble intento.
  let paciente = null as null | Record<string, unknown>;
  if (at.paciente_id) {
    const porUser = await admin.from("pacientes").select("id, user_id, nombre_completo, email, telefono, dni, provincia, obra_social, nro_afiliado, tiene_cobertura, fecha_nacimiento").eq("user_id", at.paciente_id).maybeSingle();
    paciente = porUser.data ?? (await admin.from("pacientes").select("id, user_id, nombre_completo, email, telefono, dni, provincia, obra_social, nro_afiliado, tiene_cobertura, fecha_nacimiento").eq("id", at.paciente_id).maybeSingle()).data;
  }

  // Retención de la reserva. `reservado_hasta` = instante de la reserva + 15 min
  // (`reservarTurno`), así que restarle 15 da el momento exacto en que el
  // paciente tomó el lugar — dato que no está en ninguna columna y que era lo
  // único que explicaba qué pasó en un turno sin pago.
  const HOLD_MIN = 15;
  const reservadoHastaMs = at.reservado_hasta ? new Date(at.reservado_hasta).getTime() : null;
  const reservadoEn = reservadoHastaMs ? new Date(reservadoHastaMs - HOLD_MIN * 60000).toISOString() : null;
  const retencionVencida = reservadoHastaMs !== null && reservadoHastaMs < ahoraMs();
  const huboPago = entroPlata(at);
  const motivoRechazo = (rechazos?.[0]?.metadata as { detalle?: string | null } | undefined)?.detalle;
  // Mismo criterio que `liberar-reservas`: con un pago en camino el lugar no se suelta.
  const seLiberaSola = !huboPago && (!at.pago_id || at.mp_status === "rejected");
  const porQueSinPago = at.mp_status === "rejected" ? textoRechazoMp(motivoRechazo) : textoEstadoMp(at.mp_status);

  const timeline: { hora: string | null; label: string }[] = esTurno
    ? [
        { hora: fmtHora(reservadoEn), label: `Reservó el lugar — retención de ${HOLD_MIN} min` },
        {
          hora: seLiberaSola && retencionVencida ? fmtHora(at.reservado_hasta) : null,
          // El pago es fundacional (Diego, 10/08): sin pago a los 15 minutos, el
          // lugar vuelve a la oferta en la próxima corrida del cron (≤10 min).
          label: "Venció la retención sin pago — el lugar vuelve a estar disponible solo",
        },
        { hora: fmtHora(at.mp_payment_created_at), label: `Reserva pagada (${fmtARS(at.monto)})` },
        { hora: at.fecha ? `${String(at.fecha).split("-").reverse().slice(0, 2).join("/")} ${String(at.hora_inicio).slice(0, 5)}` : null, label: "Cita programada" },
        { hora: fmtHora(at.en_curso_at), label: "El profesional abrió la videollamada" },
        { hora: fmtHora(entroMedico), label: "El profesional entró a la videollamada" },
        { hora: fmtHora(entroPaciente), label: "El paciente entró a la videollamada" },
        { hora: fmtHora(pacienteNuncaEntro), label: "El paciente nunca entró a la videollamada" },
        { hora: fmtHora(at.desconectado_at), label: "Corte de conexión (sin retorno)" },
        { hora: fmtHora(at.completada_at), label: `Cierre — ${CIERRE_LABEL[at.cierre_origen as string] ?? "sin firma (anterior al 04/08)"}` },
      ]
    : [
        // El pedido de una CI NO se paga al pedirlo: el paciente paga DESPUÉS de
        // que el profesional acepta. Este renglón decía "Solicitada y pagada"
        // siempre, incluso en consultas sin un peso cobrado — y la ficha se
        // contradecía a sí misma con el bloque PLATA de abajo ("Sin pago").
        // Caso 08/09: pedida 08:01, aceptada 08:02, nunca pagada, y la línea de
        // tiempo la daba por pagada.
        { hora: fmtHora(at.created_at), label: "Solicitada" },
        { hora: fmtHora(at.aceptada_at), label: "Aceptada por el médico" },
        { hora: fmtHora(at.mp_payment_created_at), label: `Pagada (${fmtARS(at.monto)})` },
        // Un pago real salta de `aceptada` a `en_curso` al acreditarse: esto es
        // "puede entrar", no "entró". Quién entró lo dicen las dos filas siguientes.
        { hora: fmtHora(at.en_curso_at), label: "Habilitada para entrar a la videollamada" },
        { hora: fmtHora(entroMedico), label: "El profesional entró a la videollamada" },
        { hora: fmtHora(entroPaciente), label: "El paciente entró a la videollamada" },
        { hora: fmtHora(pacienteNuncaEntro), label: "El paciente nunca entró a la videollamada" },
        { hora: fmtHora(at.desconectado_at), label: "Corte de conexión (sin retorno)" },
        { hora: fmtHora(at.completada_at), label: `Cierre — ${CIERRE_LABEL[at.cierre_origen as string] ?? "sin firma (anterior al 04/08)"}` },
      ];

  const duracionMin =
    at.en_curso_at && at.completada_at
      ? Math.max(1, Math.round((new Date(at.completada_at).getTime() - new Date(at.en_curso_at).getTime()) / 60000))
      : null;

  const neto = at.mp_net_amount_medico ?? (at.monto && at.mp_application_fee ? Number(at.monto) - Number(at.mp_application_fee) : null);

  return (
    <div className="mx-auto max-w-3xl p-6 lg:p-8">
      <Link href="/admin/consultas" className="inline-flex items-center gap-1.5 text-sm text-[#378ADD] hover:underline">
        <ArrowLeft size={15} /> Volver a Consultas
      </Link>

      <div className="mt-4 flex items-center justify-between">
        <h1 className="text-xl font-bold text-gray-900">
          {esTurno ? "Turno" : "Consulta inmediata"}
          <span className="ml-3 rounded-full bg-gray-100 px-2.5 py-0.5 text-sm font-medium text-gray-600">
            {at.estado === "reservado_pendiente" ? "Pendiente de pago" : String(at.estado)}
          </span>
        </h1>
        {duracionMin && (
          <span className="inline-flex items-center gap-1 text-sm text-gray-500"><Clock size={14} /> {duracionMin} min</span>
        )}
      </div>
      {"motivo_consulta" in at && at.motivo_consulta ? (
        <p className="mt-1 text-sm text-gray-500">Motivo: {String(at.motivo_consulta)}</p>
      ) : null}

      {/* Línea de tiempo */}
      <div className="mt-6 rounded-xl bg-white p-5" style={{ border: "1px solid #e5e7eb" }}>
        <h2 className="text-[13px] font-semibold uppercase tracking-wide text-gray-400">Línea de tiempo</h2>
        <div className="mt-3 space-y-2">
          {timeline.map((t, i) =>
            t.hora ? (
              <div key={i} className="flex items-baseline gap-3 text-sm">
                <span className="w-28 shrink-0 font-mono text-gray-500">{t.hora}</span>
                <span className="text-gray-800">{t.label}</span>
              </div>
            ) : null
          )}
        </div>
      </div>

      {/* Plata */}
      <div className="mt-4 rounded-xl bg-white p-5" style={{ border: "1px solid #e5e7eb" }}>
        <h2 className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wide text-gray-400"><CircleDollarSign size={14} /> Plata</h2>
        <div className="mt-2 flex flex-wrap gap-x-8 gap-y-1 text-sm text-gray-700">
          {/* Sin pago NO se dice "Pagado". Acá decía `Pagado: $15.000 (sin pago)`
              sobre un turno que nadie pagó: ese número es el precio del lugar al
              momento de publicarlo, no plata que entró. Se leía como un cobro y
              costó una investigación. Ojo: el precio del turno puede diferir del
              precio actual del profesional — el slot conserva el de su creación,
              que es el que se le prometió al paciente. */}
          {huboPago ? (
            <>
              <span>Pagado: <strong>{fmtARS(at.monto)}</strong> ({textoEstadoMp(at.mp_status)})</span>
              <span>Comisión Docto: {fmtARS(at.mp_application_fee)}</span>
              <span>Neto médico: {fmtARS(neto)}</span>
            </>
          ) : (
            <>
              <span>Precio del lugar: <strong>{fmtARS(at.monto)}</strong></span>
              <span className="font-medium text-[#BA7517]">
                Sin pago{at.mp_status ? ` — ${porQueSinPago}` : " — no tenemos registro de un pago en esta atención"}
              </span>
            </>
          )}
          {refund && <span className="font-medium text-[#E24B4A]">Reembolso: {String(refund.estado)}</span>}
          {"reintegro_estado" in at && at.reintegro_estado ? (
            <span className="font-medium text-[#BA7517]">Reintegro: {String(at.reintegro_estado)}</span>
          ) : null}
        </div>
      </div>

      {/* Documentos + evolución */}
      <div className="mt-4 rounded-xl bg-white p-5" style={{ border: "1px solid #e5e7eb" }}>
        <h2 className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wide text-gray-400"><FileText size={14} /> Documentación</h2>
        <div className="mt-2 text-sm text-gray-700">
          {docs && docs.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {docs.map((d, i) => (
                <span key={i} className="rounded bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">{d.tipo}</span>
              ))}
            </div>
          ) : (
            <p className="font-medium text-[#D85A30]">Sin documentos emitidos</p>
          )}
          {"evolucion" in at && at.evolucion ? (
            <p className="mt-3 whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-[13px] text-gray-600">{String(at.evolucion)}</p>
          ) : (
            <p className="mt-2 text-[13px] text-gray-400">Sin evolución registrada.</p>
          )}
        </div>
      </div>

      {/* Médico y paciente lado a lado */}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl bg-white p-5" style={{ border: "1px solid #e5e7eb" }}>
          <h2 className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wide text-gray-400"><Stethoscope size={14} /> Médico</h2>
          {medico ? (
            <div className="mt-2 space-y-1 text-sm text-gray-700">
              <p className="font-semibold text-gray-900">{medico.nombre_completo}</p>
              <p className="text-gray-500">{medico.especialidad} · {((medico.jurisdicciones as string[] | null) ?? []).join(", ") || "sin jurisdicción"}</p>
              {medico.email_personal && <p><a className="text-[#378ADD] hover:underline" href={`mailto:${medico.email_personal}`}>{medico.email_personal}</a></p>}
              {medico.celular_personal && <p>Cel: <a className="text-[#378ADD] hover:underline" href={`tel:${medico.celular_personal}`}>{String(medico.celular_personal)}</a></p>}
              <p className="pt-1">
                <Link href="/admin/medicos" className="text-[13px] text-[#378ADD] hover:underline">Ver en Médicos →</Link>
              </p>
            </div>
          ) : (
            <p className="mt-2 text-sm text-gray-400">No encontrado</p>
          )}
        </div>
        <div className="rounded-xl bg-white p-5" style={{ border: "1px solid #e5e7eb" }}>
          <h2 className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wide text-gray-400"><User size={14} /> Paciente</h2>
          {paciente ? (
            <div className="mt-2 space-y-1 text-sm text-gray-700">
              <p className="font-semibold text-gray-900">{String(paciente.nombre_completo)}</p>
              <p className="text-gray-500">
                {paciente.provincia ? String(paciente.provincia) : "sin provincia"}
                {paciente.dni ? ` · DNI ${paciente.dni}` : ""}
              </p>
              {paciente.email ? <p><a className="text-[#378ADD] hover:underline" href={`mailto:${paciente.email}`}>{String(paciente.email)}</a></p> : null}
              {paciente.telefono ? <p>Tel: <a className="text-[#378ADD] hover:underline" href={`tel:${paciente.telefono}`}>{String(paciente.telefono)}</a></p> : null}
              <p className="text-gray-500">
                {paciente.tiene_cobertura ? `${paciente.obra_social ?? "Obra social"}${paciente.nro_afiliado ? ` · ${paciente.nro_afiliado}` : ""}` : "Sin cobertura declarada"}
              </p>
              <p className="pt-1">
                <Link href="/admin/pacientes" className="text-[13px] text-[#378ADD] hover:underline">Ver en Pacientes →</Link>
              </p>
            </div>
          ) : (
            <p className="mt-2 text-sm text-gray-400">Sin paciente (slot de agenda)</p>
          )}
        </div>
      </div>
    </div>
  );
}
