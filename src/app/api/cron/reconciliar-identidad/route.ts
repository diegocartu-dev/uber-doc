import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { reconciliarIdentidad, type MedicoIdentidad } from "@/lib/didit/reconciliar";
import { getFlag } from "@/lib/feature-flags";
import { enviarEmailRecordatorioIdentidad } from "@/lib/email";
import { withCron } from "@/lib/cron-guard";
import { sendDoctoAlert } from "@/lib/alertas";
import { aprobarPendientesEnVerde } from "@/lib/medicos/aprobacion-automatica";
import { avisarIdentidadPendientes } from "@/lib/medicos/aviso-identidad";
import { rechazarSinIdentidad } from "@/lib/medicos/rechazo-identidad";

/**
 * Cron cada 10 min: BACKSTOP de la validación de identidad biométrica (Didit).
 *
 * El webhook de Didit es la vía principal (reacciona al instante cuando el médico
 * termina la verificación). Este cron existe porque un webhook NUNCA es garantía
 * de entrega: si la URL queda mal apuntada, si Didit no reintenta, o si nuestro
 * endpoint estuvo caído, el resultado se pierde EN SILENCIO y el médico queda
 * trabado. Caso real 07/2026: el webhook apuntaba al dominio pelado docto.com.ar,
 * Vercel redirigía 307 → www, y 24 verificaciones aprobadas nunca llegaron a
 * nuestra base — nadie se enteró durante semanas.
 *
 * Reconcilia a los médicos con sesión Didit iniciada y sin validar: le pregunta a
 * Didit el resultado autoritativo y aplica el MISMO cruce anti-suplantación que el
 * webhook (lógica compartida en `reconciliarIdentidad`). Nunca depender solo del
 * webhook para una transición crítica — misma lección que Realtime/LiveKit.
 */

// Didit (obtenerDecisionDidit, 15s) + REFEPS en el peor caso (~51s: token frío +
// 2 reintentos del Bus) corren en serie por candidato → hasta ~66s. 90s da margen.
export const maxDuration = 90;

const MAX_POR_CORRIDA = 10;
// La aprobación automática no empieza una ficha nueva pasados 60 s de la
// corrida (de 90): cada aprobación lleva un mail y no puede quedar a medias.
const PLAZO_APROBACION_MS = 60_000;
// Estados terminales de Didit: no tiene sentido re-consultarlos (no cambian sin una
// sesión NUEVA, que crear-sesion registra con otro session_id + status no-terminal).
// Nota: son NULL-safe abajo; hoy todos los pendientes están en "Not Started" (el
// webhook nunca pudo escribir su estado), así que en la primera corrida no se saltea
// a nadie y el backfill los procesa a todos.
const TERMINALES = new Set(["Declined", "Expired", "Abandoned"]);

async function handler(req: Request) {
  const arranque = Date.now();
  // Fail-closed: sin CRON_SECRET configurado, "Bearer undefined" pasaría el check.
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ error: "CRON_SECRET no configurado" }, { status: 500 });
  }
  const authHeader = req.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  const admin = createAdminClient();
  const { data: pendientes, error } = await admin
    .from("medicos")
    .select(
      "id, nombre_completo, dni, numero_matricula, identidad_validada, didit_session_id, didit_status, biometria_exenta, es_cuenta_test"
    )
    .not("didit_session_id", "is", null)
    .order("created_at", { ascending: true });
  if (error) {
    console.error("[cron/reconciliar-identidad] query falló:", error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Filtro NULL-safe en JS (default de columnas booleanas nuevas puede ser NULL):
  // pendientes reales = con sesión, no validados, no exentos, no test, no terminales.
  const todos = (pendientes ?? []).filter(
    (m) =>
      !!m.didit_session_id &&
      !m.identidad_validada &&
      !m.es_cuenta_test &&
      !m.biometria_exenta &&
      !TERMINALES.has(m.didit_status ?? "")
  );
  // Ventana ROTATIVA, no "los 10 más viejos": un In Review nuestro (DNI que no
  // coincide, varias matrículas…) no sale de la lista hasta que alguien lo
  // resuelve, y con 10 de esos el corte fijo dejaba afuera PARA SIEMPRE a todo
  // el que viniera después — justo el que quedó sin decidir o al que no le llegó
  // el webhook. Rotando por corrida, cada candidato pasa al menos cada
  // ceil(n / 10) corridas.
  const corrida = Math.floor(Date.now() / (10 * 60 * 1000));
  const inicio = todos.length > MAX_POR_CORRIDA ? (corrida * MAX_POR_CORRIDA) % todos.length : 0;
  const candidatos = [...todos.slice(inicio), ...todos.slice(0, inicio)].slice(0, MAX_POR_CORRIDA);

  // OJO: sin early-return acá — aunque no haya nada que reconciliar, el bloque
  // de recordatorios de abajo tiene que correr igual (con 0 candidatos,
  // allSettled([]) resuelve vacío y sigue de largo).
  const resultados = await Promise.allSettled(
    candidatos.map((m) =>
      reconciliarIdentidad(
        admin,
        {
          id: m.id,
          dni: m.dni,
          numero_matricula: m.numero_matricula,
          identidad_validada: !!m.identidad_validada,
          nombre_completo: m.nombre_completo,
          didit_status: m.didit_status,
        } satisfies MedicoIdentidad,
        m.didit_session_id as string
      )
    )
  );

  const resumen = candidatos.map((m, i) => {
    const r = resultados[i];
    return {
      medico: m.nombre_completo,
      resultado:
        r.status === "fulfilled"
          ? r.value.outcome
          : `error: ${String(r.reason).slice(0, 120)}`,
    };
  });
  const validados = resultados.filter(
    (r) => r.status === "fulfilled" && r.value.outcome === "validado"
  ).length;

  if (candidatos.length > 0) {
    console.log(
      "[cron/reconciliar-identidad]",
      JSON.stringify({ procesados: candidatos.length, validados, resumen })
    );
  }

  // ── Recordatorio al MÉDICO trabado (gate sin muro, 13/07/2026) ──────────────
  // Con el gate ACTIVO, un aprobado no exento sin validar no aparece en la
  // clínica. El empujón va al médico por mail (decisión Diego: al admin se le
  // avisa con el badge del panel, no por mail). Timing: >24 h desde la
  // aprobación (que no pise el mail de bienvenida) y máximo 1 mail cada 72 h
  // por médico (identidad_recordatorio_at). Incluye a los que nunca iniciaron
  // sesión de Didit (didit_session_id null — el filtro de arriba no los ve).
  let recordatorios = 0;
  if (await getFlag("identidad_gate_activa")) {
    const hace24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const hace72h = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();
    // Tope temporal (gate Roberto #263 O2): se insiste solo los primeros 30 días
    // post-aprobación (~10 mails máx.); después queda el badge del panel admin y
    // la gestión manual. Los "Declined" se excluyen del mail automático: un
    // rechazo de Didit lo revisa el admin (badge rojo) ANTES de invitar a
    // reintentar — puede no ser un problema de foto.
    const hace30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const { data: trabados, error: errTrabados } = await admin
      .from("medicos")
      .select("id, nombre_completo, identidad_recordatorio_at, didit_status")
      .eq("estado_registro", "aprobado")
      .eq("es_cuenta_test", false)
      .neq("identidad_validada", true)
      .neq("biometria_exenta", true)
      .lt("verificado_at", hace24h)
      .gte("verificado_at", hace30d)
      .order("verificado_at", { ascending: true })
      .limit(50);
    if (errTrabados) {
      console.error("[cron/reconciliar-identidad] query trabados falló:", errTrabados.message);
    } else {
      const aRecordar = (trabados ?? [])
        .filter((m) => m.didit_status !== "Declined")
        .filter((m) => !m.identidad_recordatorio_at || m.identidad_recordatorio_at < hace72h)
        .slice(0, 10);
      for (const m of aRecordar) {
        await enviarEmailRecordatorioIdentidad(m.id);
        // Chequear el error del throttle (gate Roberto #263 O3): si este update
        // falla, el médico se re-mailearía a los 10 min — al menos que quede rastro.
        const { error: errThrottle } = await admin
          .from("medicos")
          .update({ identidad_recordatorio_at: new Date().toISOString() })
          .eq("id", m.id);
        if (errThrottle) {
          console.error(
            "[cron/reconciliar-identidad] no se pudo registrar el throttle del recordatorio:",
            errThrottle.message
          );
        }
        recordatorios++;
      }
      if (recordatorios > 0) {
        console.log(
          "[cron/reconciliar-identidad] recordatorios enviados:",
          JSON.stringify(aRecordar.map((m) => m.nombre_completo))
        );
      }
    }
  }

  // ── Avisos al profesional EN REVISIÓN (16/11/2026) ──────────────────────────
  // El recordatorio de arriba es para aprobados. Quien terminó el registro y
  // dejó la identidad sin hacer, a medias, o con un resultado que Didit no
  // aprobó, no recibía nada. Qué aviso y cuándo: lib/medicos/aviso-identidad.ts.
  // Solo B2C. Un aviso que falla nunca voltea la reconciliación.
  let avisosEnRevision = 0;
  try {
    const avisos = await avisarIdentidadPendientes(admin);
    avisosEnRevision = avisos.enviados;
    // Un mail que no salió es un proceso que falló: suena, una vez por pasada.
    // El próximo intento a esa ficha es a las 72 h, no en la pasada siguiente.
    if (avisos.fallidos > 0) {
      await sendDoctoAlert(
        `🟠 ${avisos.fallidos} aviso(s) de identidad a profesionales en revisión no salieron`,
        `El sistema intentó escribirles a ${avisos.fallidos} profesional(es) en revisión por su verificación de identidad y el mail no salió (sin mail cargado, los mails apagados o falló el envío). Se vuelve a intentar a las 72 h.\n\n¿Tenés que hacer algo? No hace falta decidir nada. Si se repite, hay que mirar el envío de mails.\n\n———\nDetalle técnico (para Claude): cron reconciliar-identidad, avisarIdentidadPendientes, fallidos=${avisos.fallidos}; el detalle por ficha está en los logs ([aviso-identidad]).`
      );
    }
  } catch (e) {
    console.error(
      "[cron/reconciliar-identidad] los avisos a profesionales en revisión fallaron:",
      e instanceof Error ? e.message : String(e)
    );
  }

  // ── Rechazo a los 30 días sin completar la identidad (30/11/2026) ──────────
  // Lo que falta es del profesional y ya recibió los avisos de arriba: la ficha
  // sale de la revisión sola. Si vuelve y la completa, se aprueba sola
  // (lib/medicos/rechazo-identidad.ts). Solo B2C. Nunca voltea el cron.
  let rechazadasSinIdentidad = 0;
  try {
    rechazadasSinIdentidad = (await rechazarSinIdentidad(admin)).rechazadas;
  } catch (e) {
    console.error(
      "[cron/reconciliar-identidad] el rechazo por identidad incompleta falló:",
      e instanceof Error ? e.message : String(e)
    );
  }

  // ── Los que ya nadie está empujando ────────────────────────────────────────
  //
  // El mail automático tiene dos frenos deliberados: no se le manda a un
  // "Declined" (ese rechazo lo mira un humano antes de invitar a reintentar) y
  // se deja de insistir a los 30 días de la aprobación. Los dos son correctos.
  //
  // El problema es lo que pasa DESPUÉS de esos frenos: el profesional queda
  // aprobado, sin poder recibir un solo paciente, y el único rastro es un badge
  // en un panel que hay que acordarse de mirar. Medido el 09/08/2026: 13
  // profesionales así, uno rechazado hacía 38 días sin que nadie lo tocara.
  //
  // Un badge que nadie mira no es un aviso. Esto va POR MAIL A DOCTO —no al
  // profesional, que sigue con sus dos frenos intactos— una vez por semana,
  // mientras haya alguien trabado. Es oferta médica apagada: cada uno de estos
  // es un profesional aprobado que el paciente no puede elegir.
  const ANTI_SPAM_MS = 7 * 24 * 60 * 60 * 1000;
  let trabadosSinEmpuje = 0;
  try {
    const { data: sinAtender } = await admin
      .from("medicos")
      .select("didit_status, verificado_at, identidad_recordatorio_at")
      .eq("estado_registro", "aprobado")
      .eq("es_cuenta_test", false)
      .neq("identidad_validada", true)
      .neq("biometria_exenta", true);

    const hace30d = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const abandonados = (sinAtender ?? []).filter(
      (m) =>
        m.didit_status === "Declined" ||
        (m.verificado_at ? Date.parse(m.verificado_at) < hace30d : false)
    );
    trabadosSinEmpuje = abandonados.length;

    if (trabadosSinEmpuje > 0) {
      const { data: previo } = await admin
        .from("cron_runs")
        .select("last_alerted_at")
        .eq("cron_key", "identidad-trabados")
        .maybeSingle();
      const yaAvisado =
        previo?.last_alerted_at && Date.now() - Date.parse(previo.last_alerted_at) < ANTI_SPAM_MS;

      if (!yaAvisado) {
        const rechazados = abandonados.filter((m) => m.didit_status === "Declined").length;
        const nunca = abandonados.filter((m) => !m.didit_status).length;
        const ahora = new Date().toISOString();
        await admin.from("cron_runs").upsert({
          cron_key: "identidad-trabados",
          last_run_at: ahora,
          last_status: `${trabadosSinEmpuje} trabados`,
          last_alerted_at: ahora,
          updated_at: ahora,
        });
        await sendDoctoAlert(
          `${trabadosSinEmpuje} profesionales aprobados que no pueden recibir pacientes`,
          [
            `Hay ${trabadosSinEmpuje} profesionales con la cuenta aprobada que NO aparecen en la`,
            "clínica, porque les falta la verificación de identidad. Ya no reciben el",
            "recordatorio automático, así que nadie los está empujando.",
            "",
            rechazados > 0
              ? `· ${rechazados} con la verificación RECHAZADA. A estos el sistema no les escribe a propósito: un rechazo lo mira una persona antes de invitar a reintentar, porque puede no ser un problema de foto.`
              : "",
            nunca > 0 ? `· ${nunca} que nunca la arrancaron y ya pasaron los 30 días de insistencia.` : "",
            "",
            "Qué significa: son profesionales que se registraron, aprobaste, y hoy no",
            "pueden atender a nadie. Oferta apagada.",
            "",
            "Dónde verlos: el panel de médicos (/admin/medicos) los marca con el badge",
            "de identidad. Desde ahí se los puede contactar o eximir de la biometría.",
            "",
            "Este aviso se repite una vez por semana mientras quede alguno.",
          ]
            .filter(Boolean)
            .join("\n")
        );
      }
    }
  } catch (e) {
    // Un aviso que falla NUNCA voltea la reconciliación, que es lo importante.
    console.error(
      "[cron/reconciliar-identidad] no se pudo revisar los trabados sin empuje:",
      e instanceof Error ? e.message : String(e)
    );
  }

  // ── Aprobación automática (15/11/2026) ──────────────────────────────────────
  // La ficha en revisión con REFEPS y biometría en verde se aprueba sola
  // (lib/medicos/aprobacion-automatica.ts). El webhook lo hace en el momento;
  // esto es el respaldo, y también aprueba a los que esta misma pasada acaba de
  // validar. Va al final y con plazo: si la reconciliación ya gastó el tiempo
  // (REFEPS lento), no arranca y queda para la pasada siguiente. En la
  // instancia institucional no hace nada.
  let aprobadosSolos = 0;
  try {
    aprobadosSolos = (await aprobarPendientesEnVerde(admin, { hasta: arranque + PLAZO_APROBACION_MS })).aprobadas;
  } catch (e) {
    console.error(
      "[cron/reconciliar-identidad] la aprobación automática falló:",
      e instanceof Error ? e.message : String(e)
    );
  }

  return NextResponse.json({
    ok: true,
    procesados: candidatos.length,
    validados,
    aprobados_solos: aprobadosSolos,
    recordatorios,
    avisos_en_revision: avisosEnRevision,
    rechazadas_sin_identidad: rechazadasSinIdentidad,
    trabados_sin_empuje: trabadosSinEmpuje,
    resumen,
  });
}

export const GET = withCron("reconciliar-identidad", handler);
