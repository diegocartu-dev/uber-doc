export const dynamic = "force-dynamic";

import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ACCION_RECHAZO_AUTOMATICO } from "@/lib/medicos/rechazo-identidad";
import { ACCIONES_QUE_FRENAN } from "@/lib/medicos/aprobacion-automatica";
import LinkNav from "@/components/ui/LinkNav";
import AppNavbar from "@/components/AppNavbar";
import DashboardMedicoProvider from "./DashboardMedicoProvider";
import AvisoControladosMedico from "./AvisoControladosMedico";
import { profesionDeLaFicha } from "@/lib/medicos/profesion-ficha";
import BloqueConsultaInmediata from "./BloqueConsultaInmediata";
import TurnosEnEspera from "./TurnosEnEspera";
import AgendaHoy from "./AgendaHoy";
import MetricasMedico from "./MetricasMedico";
import MisTurnosPaciente from "./MisTurnosPaciente";
import HistorialInline from "./HistorialInline";
import NovaWidget from "./NovaWidget";
import { BadgeEsperando, BotonSilenciar, PopupEsperando, PopupPagada, PopupApagado} from "./NotificacionMedicoUI";
import AvisoCancelacionPaciente from "./AvisoCancelacionPaciente";
import { Building2 } from "lucide-react";
import CardConsultorio from "./CardConsultorio";
import PantallaVerificacion from "./PantallaVerificacion";
import BotonNoPudeAtender from "./BotonNoPudeAtender";
import CampanaMedico from "./CampanaMedico";
import BannerActivacion from "./BannerActivacion";
import BannerMercadoPago from "./BannerMercadoPago";
import BannerIdentidad from "./BannerIdentidad";
import { bloqueoActivo } from "@/lib/medicos/bloqueo-whatsapp";
import DocumentacionPendiente from "./DocumentacionPendiente";
import AvisoDocumentacionPendiente from "./AvisoDocumentacionPendiente";
import AvatarDropdown from "./AvatarDropdown";
import BotonPush from "@/components/BotonPush";
import PresenciaTracker from "@/components/PresenciaTracker";
import ModalPushMedico from "./ModalPushMedico";
import { getFlag } from "@/lib/feature-flags";
import { medianocheARenUTC } from "@/lib/insights/fechas";
import { esInstitucional } from "@/lib/instancia";
import { isAdmin } from "@/lib/admin-auth";
import { resolverRolInstitucional, rutaOperador } from "@/lib/auth/rol-institucional";
import { formatNombreMedico, articuloMedico } from "@/lib/utils/texto";
import { perfilMedicoCompleto, camposFaltantesMedico, identidadHabilitada } from "@/lib/perfil-medico";

/**
 * Nombre del médico listo para meter en una frase que lleva artículo
 * ("tu consulta con **la Dra.** García").
 *
 * El título lo elige el médico en su registro (`medicos.titulo`) y hay que
 * traerlo en el SELECT: sin él no se inventa nada, y la frase queda "tu consulta
 * con Ana García" — correcta, en vez de arriesgar un "el" equivocado.
 */
function conArticulo(nombre: string, titulo?: string | null): string {
  const articulo = articuloMedico(titulo);
  const formateado = formatNombreMedico(nombre, titulo);
  return articulo ? `${articulo} ${formateado}` : formateado;
}

/**
 * Relleno para cuando la fila del médico no se pudo leer. Pasa de verdad: la
 * policy RLS de `medicos` solo deja ver la fila propia o la de un médico
 * verificado + aprobado + no oculto. Si el médico del turno quedó oculto o
 * suspendido DESPUÉS de que el paciente sacó el turno, el paciente no lee ni
 * nombre ni título y caemos acá.
 */
const MEDICO_SIN_DATO = "Médico";

/**
 * "Dra. García te atendera en breve". Si no hay nombre legible (ver
 * MEDICO_SIN_DATO) devuelve una frase neutra: "Médico te atendera en breve"
 * quedaría escrito como un robot, y "tu médico" vuelve a meter un género que
 * no siempre es el correcto.
 */
function fraseEspera(nombre: string, titulo?: string | null): string {
  if (!nombre || nombre === MEDICO_SIN_DATO) return "Te van a atender en breve";
  return `${formatNombreMedico(nombre, titulo)} te atendera en breve`;
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; identidad?: string }>;
}) {
  // `identidad` (callback de Didit) ya no se usa acá: la verificación vive en
  // /medico/identidad; si un callback viejo cae en /dashboard, se ignora.
  const { from } = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  // Admin SIEMPRE va al panel admin — aunque también tenga fila de médico o paciente.
  // (Precedencia admin > médico > paciente; fuente de verdad en src/lib/auth/rol.ts.)
  // Antes este chequeo estaba al final y quedaba "tapado" cuando el admin tenía rol
  // médico/paciente, así que el admin caía en la vista equivocada.
  if (await isAdmin(user.id)) redirect("/admin");

  // Operador institucional (otorgador / admin_institucion) → su pantalla. El login
  // reusa el flujo B2C y aterriza acá; la resolución central (rol.ts) lo reencamina.
  // Gate ADENTRO del helper: con INSTITUCIONAL apagado devuelve null sin tocar la DB.
  const rolOperador = await resolverRolInstitucional(user.id);
  if (rolOperador) redirect(rutaOperador(rolOperador));

  const fullName = user.user_metadata?.full_name || user.email;
  let role = user.user_metadata?.role;

  if (!role) {
    const { data: esMedico } = await supabase
      .from("medicos").select("id").eq("user_id", user.id).maybeSingle();
    if (esMedico) {
      role = "medico";
    } else {
      const { data: esPaciente } = await supabase
        .from("pacientes").select("id").eq("user_id", user.id).maybeSingle();
      if (esPaciente) role = "paciente";
    }
  }


  // Feature flags para UI
  const [flagNovaAi, flagCiGlobal, flagIdentidadGate] = await Promise.all([
    getFlag("nova_ai"),
    getFlag("consulta_inmediata_global"),
    getFlag("identidad_gate_activa"),
  ]);

  // AR timezone
  const ahoraAR = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Argentina/Buenos_Aires" }));
  const pad = (n: number) => n.toString().padStart(2, "0");
  const hoy = `${ahoraAR.getFullYear()}-${pad(ahoraAR.getMonth() + 1)}-${pad(ahoraAR.getDate())}`;

  // ─── MÉDICO DATA ───
  let medico: {
    id: string; disponible: boolean; disponible_desde: string | null;
    disponible_hasta: string | null; duracion_consulta: number; precio_consulta: number;
    oculto_clinica: boolean; visible_consultorio_particular: boolean; verificado: boolean; estado_registro: string;
    especialidad: string; tipo_matricula: string; numero_matricula: string;
    foto_credencial_url: string | null; slug: string | null;
    nombre_completo: string; titulo: string | null; telefono: string | null; celular_personal: string | null; foto_url: string | null;
    domicilio_consultorio: string | null; perfil_completo: boolean;
    identidad_validada: boolean; biometria_exenta: boolean; didit_status: string | null;
  } | null = null;

  let consultasPendientes: {
    id: string; especialidad: string; estado: string; created_at: string;
    paciente_nombre: string; paciente_tabla_id: string | null;
    motivo_consulta: string | null; fecha_nacimiento: string | null;
    canal_origen?: string;
  }[] = [];

  let consultasEnCurso: {
    id: string; especialidad: string; estado: string; paciente_nombre: string; paciente_tabla_id: string | null;
    sala_video_url: string | null; motivo_consulta: string | null;
    sintomas: string[] | null; created_at: string; fecha_nacimiento: string | null;
    canal_origen?: string;
  }[] = [];

  let completadasHoy = 0;
  let ingresosHoy = 0;
  let netoHoy = 0;
  let turnosEsperaCompletos: { id: string; fecha: string; hora_inicio: string; paciente_nombre: string; paciente_tabla_id: string | null; especialidad: string; canal_origen?: string }[] = [];
  let turnosHoy: { id: string; hora_inicio: string; hora_fin: string; estado: string; paciente_nombre: string }[] = [];
  let proximosTurnos: { id: string; fecha: string; hora_inicio: string; hora_fin: string; estado: string; paciente_nombre: string }[] = [];
  let tieneAgendaFutura = false;
  let turnoEnCurso: { id: string; hora_inicio: string; paciente_nombre: string } | null = null;
  let modelosActivosList: { id: string; nombre: string }[] = [];

  // ─── PACIENTE DATA ───
  // `medico_titulo` viaja al lado del nombre en todo el bloque del paciente: es el
  // título que el médico eligió en su registro y lo que evita tratar de "Dr." a una
  // médica en la tarjeta donde el paciente la ve.
  let consultaActiva: {
    id: string; especialidad: string; estado: string;
    sala_video_url: string | null; medico_nombre: string; medico_titulo: string | null;
  } | null = null;

  let turnosPaciente: {
    id: string; fecha: string; hora_inicio: string; estado: string;
    especialidad: string; medico_nombre: string; medico_titulo: string | null;
  }[] = [];

  let turnoEnCursoPaciente: {
    id: string; medico_nombre: string; medico_titulo: string | null; hora_inicio: string;
  } | null = null;

  if (role === "paciente") {
    const { data: pacienteData } = await supabase
      .from("pacientes").select("id").eq("user_id", user.id).maybeSingle();

    if (pacienteData) {
      const { data: turnosData } = await supabase
        .from("turnos")
        .select("id, fecha, hora_inicio, estado, medico_id")
        .eq("paciente_id", pacienteData.id)
        .in("estado", ["confirmado", "en_espera"])
        .gte("fecha", hoy)
        .order("fecha", { ascending: true })
        .order("hora_inicio", { ascending: true });

      if (turnosData && turnosData.length > 0) {
        const medIds = [...new Set(turnosData.map((t) => t.medico_id))];
        const { data: meds } = await supabase
          .from("medicos").select("id, nombre_completo, titulo, especialidad").in("id", medIds);
        const medMap = new Map((meds ?? []).map((m) => [m.id, m]));

        turnosPaciente = turnosData.map((t) => {
          const med = medMap.get(t.medico_id);
          return {
            id: t.id, fecha: t.fecha, hora_inicio: t.hora_inicio, estado: t.estado,
            especialidad: med?.especialidad ?? "", medico_nombre: med?.nombre_completo ?? MEDICO_SIN_DATO,
            medico_titulo: med?.titulo ?? null,
          };
        });
      }

      // Turno en curso del paciente
      const { data: turnoECPac } = await supabase
        .from("turnos").select("id, hora_inicio, medico_id")
        .eq("paciente_id", pacienteData.id).eq("estado", "en_curso")
        .limit(1).maybeSingle();

      if (turnoECPac) {
        const { data: medEC } = await supabase
          .from("medicos").select("nombre_completo, titulo").eq("id", turnoECPac.medico_id).maybeSingle();
        turnoEnCursoPaciente = {
          id: turnoECPac.id, hora_inicio: turnoECPac.hora_inicio,
          medico_nombre: medEC?.nombre_completo ?? MEDICO_SIN_DATO,
          medico_titulo: medEC?.titulo ?? null,
        };
      }
    }

    const { data: activa } = await supabase
      .from("consultas")
      .select("id, especialidad, estado, sala_video_url, medico_id")
      .eq("paciente_id", user.id)
      .in("estado", ["aceptada", "pagada", "en_curso"])
      .order("created_at", { ascending: false })
      .limit(1)
      .single();

    if (activa) {
      const { data: med } = await supabase
        .from("medicos").select("nombre_completo, titulo").eq("id", activa.medico_id).single();
      consultaActiva = {
        id: activa.id, especialidad: activa.especialidad, estado: activa.estado,
        sala_video_url: activa.sala_video_url, medico_nombre: med?.nombre_completo ?? MEDICO_SIN_DATO,
        medico_titulo: med?.titulo ?? null,
      };
    }
  }

  if (role === "medico") {
    // Fila PROPIA del médico vía service role (NO el cliente con RLS): el SELECT
    // incluye columnas sin GRANT para `authenticated` (ej. celular_personal, PII)
    // y PostgREST falla la query entera → data=null → el médico caía al render de
    // paciente. No se puede grantear celular_personal a authenticated (lo expondría
    // a cualquier paciente vía la policy pública de medicos). Es el dato propio del
    // usuario, leído server-side por su user_id: seguro.
    const adminDb = createAdminClient();
    const { data, error: medicoError } = await adminDb
      .from("medicos")
      .select("id, disponible, disponible_desde, disponible_hasta, duracion_consulta, precio_consulta, oculto_clinica, visible_consultorio_particular, verificado, estado_registro, especialidad, tipo_matricula, numero_matricula, foto_credencial_url, slug, nombre_completo, titulo, telefono, celular_personal, foto_url, domicilio_consultorio, firma_manuscrita_url, perfil_completo, identidad_validada, biometria_exenta, didit_status, es_cuenta_test")
      .eq("user_id", user.id)
      .single();
    medico = data;

    // Estado "limbo" del registro en 2 fases: el médico confirmó el mail (rol
    // 'medico' en metadata) pero todavía no completó datos (Fase B), así que NO
    // tiene ficha. PostgREST devuelve PGRST116 (0 filas) → lo mandamos a terminar
    // el registro, no a un 500. Cualquier OTRO error (fallo real de carga) sí es
    // fail-closed ruidoso: no caemos al render de paciente con el rol equivocado.
    if (!medico) {
      if (!medicoError || medicoError.code === "PGRST116") {
        redirect("/registro-medico/continuar");
      }
      throw new Error("No se pudo cargar el perfil del médico. Reintentá en unos segundos.");
    }

    // ── El profesional invitado a una REUNIÓN DE DEMOSTRACIÓN ──────────────
    // Su llave no es una contraseña: es un enlace temporal que se proyecta en
    // una pared. Revocarlo (regenerar el QR, limpiar la reunión) tiene que
    // echarlo también de la sesión que ese enlace ya minteó — si no, alguien que
    // fotografió el QR se queda adentro del dashboard clínico, con lista de
    // pacientes e historia clínica, hasta que a alguien se le ocurra mirar.
    //
    // Gate ADENTRO del helper y en una query aparte: con INSTITUCIONAL apagado
    // devuelve `true` sin tocar la base, y para cualquier profesional que no sea
    // de demostración también (un profesional real no tiene esta cookie).
    // `demo_sesion_id` NO se puede sumar al SELECT de arriba: en el B2C esa
    // columna no existe y PostgREST falla la query entera.
    const { profesionalDemoSigueAdentro } = await import("@/lib/institucional/demo");
    const { COOKIE_ACCESO } = await import("@/lib/institucional/accesos");
    const accesoDemo = (await (await import("next/headers")).cookies()).get(COOKIE_ACCESO)?.value;
    if (!(await profesionalDemoSigueAdentro({ medicoId: medico.id, accesoId: accesoDemo }))) {
      redirect("/acceso/invalido");
    }

    if (data) {
      async function fetchPacientes(ids: string[]) {
        if (ids.length === 0) return new Map<string, { id: string; nombre: string; nacimiento: string | null }>();
        const { data: pacs } = await supabase
          .from("pacientes").select("id, user_id, nombre_completo, fecha_nacimiento").in("user_id", ids);
        return new Map(
          (pacs ?? []).map((p) => [p.user_id, { id: p.id, nombre: p.nombre_completo, nacimiento: p.fecha_nacimiento }])
        );
      }

      // Consultas en espera
      const { data: esperando } = await supabase
        .from("consultas")
        .select("id, especialidad, estado, created_at, paciente_id, motivo_consulta, canal_origen")
        .eq("medico_id", data.id).eq("estado", "esperando")
        .order("created_at", { ascending: true });

      if (esperando && esperando.length > 0) {
        const pacMap = await fetchPacientes(esperando.map((c) => c.paciente_id));
        consultasPendientes = esperando.map((c) => {
          const p = pacMap.get(c.paciente_id);
          return {
            id: c.id, especialidad: c.especialidad, estado: c.estado, created_at: c.created_at,
            paciente_nombre: p?.nombre ?? "Paciente", paciente_tabla_id: p?.id ?? null,
            motivo_consulta: c.motivo_consulta, fecha_nacimiento: p?.nacimiento ?? null,
            canal_origen: (c as { canal_origen?: string }).canal_origen ?? undefined,
          };
        });
      }

      // Consultas aceptadas + en curso
      const { data: enCurso } = await supabase
        .from("consultas")
        .select("id, especialidad, estado, paciente_id, sala_video_url, motivo_consulta, sintomas, created_at, canal_origen")
        .eq("medico_id", data.id).in("estado", ["aceptada", "pagada", "en_curso"])
        .order("created_at", { ascending: true });

      if (enCurso && enCurso.length > 0) {
        const pacMap = await fetchPacientes(enCurso.map((c) => c.paciente_id));
        consultasEnCurso = enCurso.map((c) => {
          const p = pacMap.get(c.paciente_id);
          return {
            id: c.id, especialidad: c.especialidad, estado: c.estado,
            paciente_nombre: p?.nombre ?? "Paciente",
            paciente_tabla_id: p?.id ?? null, sala_video_url: c.sala_video_url,
            motivo_consulta: c.motivo_consulta, sintomas: c.sintomas,
            created_at: c.created_at, fecha_nacimiento: p?.nacimiento ?? null,
            canal_origen: (c as { canal_origen?: string }).canal_origen ?? undefined,
          };
        });
      }

      // Turnos en espera (solo de HOY en adelante — un turno de días pasados que quedó
      // "en espera" es stale y no debe seguir apareciéndole al médico. gte, no eq, para
      // no descartar el borde de medianoche. El TTL real se resuelve aparte (Fase 3).
      const { data: turnosEspera } = await supabase
        .from("turnos")
        .select("id, fecha, hora_inicio, paciente_id, estado, canal_origen")
        .eq("medico_id", data.id).eq("estado", "en_espera")
        .gte("fecha", hoy)
        .order("hora_inicio", { ascending: true });

      if (turnosEspera && turnosEspera.length > 0) {
        const pacIdsEsp = [...new Set(turnosEspera.map((t) => t.paciente_id).filter(Boolean))];
        const { data: pacsEsp } = pacIdsEsp.length > 0
          ? await supabase.from("pacientes").select("id, nombre_completo").in("id", pacIdsEsp)
          : { data: [] };
        const nombresEsp = new Map((pacsEsp ?? []).map((p) => [p.id, p.nombre_completo]));
        turnosEsperaCompletos = turnosEspera.map((t) => ({
          id: t.id, fecha: t.fecha, hora_inicio: t.hora_inicio,
          paciente_nombre: nombresEsp.get(t.paciente_id) ?? "Paciente",
          paciente_tabla_id: t.paciente_id, especialidad: "",
          canal_origen: (t as { canal_origen?: string }).canal_origen,
        }));
      }

      // Turno en curso
      const { data: turnoEC } = await supabase
        .from("turnos").select("id, hora_inicio, paciente_id")
        .eq("medico_id", data.id).eq("estado", "en_curso")
        .limit(1).maybeSingle();

      if (turnoEC) {
        const { data: pacEC } = await supabase
          .from("pacientes").select("nombre_completo").eq("id", turnoEC.paciente_id).maybeSingle();
        turnoEnCurso = {
          id: turnoEC.id, hora_inicio: turnoEC.hora_inicio,
          paciente_nombre: pacEC?.nombre_completo ?? "Paciente",
        };
      }

      // Completadas hoy (consultas + turnos)
      // `created_at` es timestamptz: comparar contra "2026-08-28" a secas lo lee
      // como 00:00 UTC = 21:00 ART del día ANTERIOR, así que una consulta de las
      // 22 hs le aparecía al médico en el día siguiente — y su plata también.
      // Los turnos van por `fecha`, que ya es una fecha argentina.
      const { data: compConsHoy } = await supabase
        .from("consultas").select("id, monto, comision_docto_pct")
        .eq("medico_id", data.id).eq("estado", "completada").gte("created_at", medianocheARenUTC(hoy));
      const { data: compTurnosHoy } = await supabase
        .from("turnos").select("id, monto, comision_docto_pct")
        .eq("medico_id", data.id).eq("estado", "completado").eq("fecha", hoy);
      completadasHoy = (compConsHoy?.length ?? 0) + (compTurnosHoy?.length ?? 0);
      // Ingresos = suma de montos reales facturados; Neto = menos comisión Docto
      // por consulta (default 5%). MISMA fórmula que fetchMetricasMedico (actions.ts),
      // así "Hoy" no difiere entre la carga de la página y el botón.
      const _compHoy = [...(compConsHoy ?? []), ...(compTurnosHoy ?? [])];
      ingresosHoy = _compHoy.reduce((s, x) => s + (x.monto ?? 0), 0);
      netoHoy = Math.round(
        _compHoy.reduce((s, x) => s + (x.monto ?? 0) * (1 - (Number(x.comision_docto_pct) || 5) / 100), 0)
      );

      // Modelos activos (lista para sidebar)
      const { data: modelosData } = await supabase
        .from("agenda_modelos").select("id, nombre")
        .eq("medico_id", data.id).eq("activo", true).order("nombre");
      modelosActivosList = modelosData ?? [];

      // Turnos del día para agenda
      const { data: turnosHoyData } = await supabase
        .from("turnos")
        .select("id, fecha, hora_inicio, hora_fin, estado, paciente_id")
        .eq("medico_id", data.id).eq("fecha", hoy)
        .in("estado", ["confirmado", "en_espera", "en_curso", "completado"])
        .order("hora_inicio", { ascending: true });

      if (turnosHoyData && turnosHoyData.length > 0) {
        const pacIdsTH = [...new Set(turnosHoyData.map((t) => t.paciente_id).filter(Boolean))];
        const { data: pacsTH } = pacIdsTH.length > 0
          ? await supabase.from("pacientes").select("id, nombre_completo").in("id", pacIdsTH)
          : { data: [] };
        const nombresTH = new Map((pacsTH ?? []).map((p) => [p.id, p.nombre_completo]));
        turnosHoy = turnosHoyData.map((t) => ({
          id: t.id, hora_inicio: t.hora_inicio, hora_fin: t.hora_fin,
          estado: t.estado, paciente_nombre: nombresTH.get(t.paciente_id) ?? "Paciente",
        }));
      }

      // Próximos turnos (después de hoy, max 5)
      // ¿Tiene agenda armada? Es lo que decide qué le ofrece el widget de Nova.
      // Cuenta sin traer filas (head) y mira lugares LIBRES a futuro: los
      // `proximosTurnos` de abajo son los ya reservados, que es otra cosa.
      const { count: slotsFuturos } = await supabase
        .from("turnos")
        .select("id", { count: "exact", head: true })
        .eq("medico_id", data.id).gte("fecha", hoy).eq("estado", "disponible");
      tieneAgendaFutura = (slotsFuturos ?? 0) > 0;

      const { data: proximosData } = await supabase
        .from("turnos")
        .select("id, fecha, hora_inicio, hora_fin, estado, paciente_id")
        .eq("medico_id", data.id).gt("fecha", hoy)
        .in("estado", ["confirmado", "en_espera"])
        .order("fecha", { ascending: true })
        .order("hora_inicio", { ascending: true })
        .limit(5);

      if (proximosData && proximosData.length > 0) {
        const pacIdsP = [...new Set(proximosData.map((t) => t.paciente_id).filter(Boolean))];
        const { data: pacsP } = pacIdsP.length > 0
          ? await supabase.from("pacientes").select("id, nombre_completo").in("id", pacIdsP)
          : { data: [] };
        const nombresP = new Map((pacsP ?? []).map((p) => [p.id, p.nombre_completo]));
        proximosTurnos = proximosData.map((t) => ({
          id: t.id, fecha: t.fecha, hora_inicio: t.hora_inicio, hora_fin: t.hora_fin,
          estado: t.estado, paciente_nombre: nombresP.get(t.paciente_id) ?? "Paciente",
        }));
      }

    }
  }

  // MP account + firma electrónica check for banners
  let mpConectado = false;
  let firmaConfigurada = false;
  if (role === "medico" && medico) {
    const { createAdminClient } = await import("@/lib/supabase/admin");
    const adminDb = createAdminClient();
    const [mpRes, firmaRes] = await Promise.all([
      adminDb
        .from("medicos_mp_accounts")
        .select("estado")
        .eq("medico_id", medico.id)
        .eq("estado", "activo")
        .maybeSingle(),
      adminDb
        .from("medico_claves")
        .select("id")
        .eq("medico_id", medico.id)
        .maybeSingle(),
    ]);
    // Modo institucional: el requisito de MP se apaga por env (spec §9 Capa B)
    // — sin esto el banner "Conectá Mercado Pago" apuntaría a un OAuth que
    // devuelve 404. En B2C, esInstitucional() es false: idéntico.
    mpConectado = esInstitucional() || !!mpRes.data;
    firmaConfigurada = !!firmaRes.data;
  }

  const initials = fullName.split(" ").map((w: string) => w[0]).slice(0, 2).join("").toUpperCase();
  const hayAlgoEnCurso = consultasEnCurso.length > 0 || turnoEnCurso !== null;
  const hayTurnosActivosHoy = turnosHoy.some((t) => t.estado === "en_curso");
  const hayUrgenciaTurnos = turnosEsperaCompletos.length > 0 || turnoEnCurso !== null;
  const hayUrgenciaConsulta = consultasPendientes.length > 0 || consultasEnCurso.length > 0;

  // ═══════════════════════════════════════
  // RENDER: MÉDICO
  // ═══════════════════════════════════════
  if (role === "medico" && medico && !medico.verificado) {
    // Rechazada por el sistema a los 30 días sin completar la identidad
    // (30/11/2026): se le sigue ofreciendo la verificación y, si la completa, se
    // aprueba sola. Una decisión del equipo (rechazo o suspensión) no: esa
    // pantalla queda como estaba. Ante un error de lectura, la de siempre.
    let rechazoPorIdentidad = false;
    if (medico.estado_registro === "rechazado" && !identidadHabilitada(medico)) {
      const { data: historial, error: errHistorial } = await createAdminClient()
        .from("admin_audit_log")
        .select("accion")
        .eq("recurso_tipo", "medico")
        .eq("recurso_id", medico.id)
        .in("accion", [ACCION_RECHAZO_AUTOMATICO, ...ACCIONES_QUE_FRENAN]);
      if (errHistorial) console.error("[dashboard] no se pudo leer el historial de la ficha:", errHistorial.message);
      const acciones = (historial ?? []).map((h: { accion: string }) => h.accion);
      rechazoPorIdentidad =
        acciones.includes(ACCION_RECHAZO_AUTOMATICO) &&
        !acciones.some((a) => (ACCIONES_QUE_FRENAN as readonly string[]).includes(a));
    }
    return (
      <>
        <PantallaVerificacion
          fullName={fullName}
          email={user.email ?? ""}
          estadoRegistro={medico.estado_registro}
          especialidad={medico.especialidad}
          tipoMatricula={medico.tipo_matricula}
          numeroMatricula={medico.numero_matricula}
          fotoCredencialUrl={medico.foto_credencial_url}
          userId={user.id}
          identidadPendiente={(medico.estado_registro === "pendiente_revision" || rechazoPorIdentidad) && !identidadHabilitada(medico)}
          rechazoPorIdentidad={rechazoPorIdentidad}
        />
        <CampanaMedico flotante />
      </>
    );
  }

  // Gate de identidad biométrica (Didit) SIN MURO (13/07/2026). Antes esto
  // devolvía PantallaIdentidad EN LUGAR del dashboard entero — el muro que dejó
  // 14 médicos presos 3 semanas cuando el webhook de Didit se rompió (22/06→12/07).
  // Ahora el médico entra normal y ve un banner que lo lleva a /medico/identidad;
  // el enforcement real (no aparecer en clínica/CI/turnos hasta validar) sigue
  // en listados y acciones vía identidadHabilitada().
  const identidadPendiente =
    role === "medico" &&
    !!medico &&
    flagIdentidadGate &&
    !identidadHabilitada(medico);

  // Identidad RECHAZADA por Didit → invitación a repetir SIEMPRE, con o sin
  // gate (Diego 17/07): sin esto, un médico Declined no tenía ningún camino
  // visible al reintento (el mecanismo existía; la puerta no).
  const identidadRechazada =
    role === "medico" &&
    !!medico &&
    medico.didit_status === "Declined" &&
    !medico.identidad_validada &&
    !medico.biometria_exenta;

  // Bloqueo por WhatsApp inválido (08/10/2026): no atiende ni oferta hasta
  // actualizar el celular. Se lee con service role (tabla solo del servidor).
  const bloqueoWhatsApp = role === "medico" && medico?.id ? await bloqueoActivo(medico.id) : null;

  if (role === "medico" && medico) {
    const capacidadCI = (() => {
      const d = medico.disponible_desde ?? "08:00";
      const h = medico.disponible_hasta ?? "18:00";
      const [hD, mD] = d.split(":").map(Number);
      const [hH, mH] = h.split(":").map(Number);
      const mins = hH * 60 + mH - (hD * 60 + mD);
      return mins > 0 ? Math.floor(mins / medico.duracion_consulta) : 0;
    })();

    // ── Hemisferios con estructura idéntica ──
    const hemiPad = "space-y-4 rounded-xl bg-white p-5";
    const hemiStyle = { border: "0.5px solid #e5e7eb" } as const;
    const titleClass = "text-[13px] font-semibold tracking-wide text-gray-900 uppercase";
    const footerClass = "flex items-center justify-between border-t border-gray-100 pt-3 mt-4";
    const actionClass = "text-sm font-medium text-[#378ADD] hover:underline transition-colors";

    // En psicología se atiende solo con turno (Diego, 13/10/2026): el panel no
    // muestra nada de consulta inmediata ni el término de controlados (no receta).
    // Va antes de armar las columnas porque AgendaHoy también lo necesita.
    const esPsicologo = (await profesionDeLaFicha(createAdminClient(), { medicoId: medico.id })) === "psicologo";

    const colTurnos = (
      <div className={hemiPad} style={{ ...hemiStyle, borderLeft: "4px solid #378ADD", boxShadow: "0 1px 2px 0 rgba(0,0,0,0.05)" }}>
        {/* Título */}
        <div className="flex items-center gap-2">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#378ADD]" />
          <h2 className="text-sm font-semibold tracking-wide uppercase text-[#378ADD]">Turnos programados</h2>
        </div>

        {/* Sub-métrica */}
        <p className="text-sm text-gray-500">
          {turnosHoy.length} turno{turnosHoy.length !== 1 ? "s" : ""} hoy
        </p>

        {/* Mi agenda */}
        <LinkNav href="/medico/agenda" className="w-full justify-center rounded-lg px-5 py-2.5 text-sm font-medium text-[#378ADD] transition-colors hover:bg-[#378ADD]/5" style={{ border: "1px solid #378ADD" }}>
          Mi agenda →
        </LinkNav>

        {/* Zona urgencia */}
        <TurnosEnEspera
          medicoId={medico.id}
          hayEnCurso={hayAlgoEnCurso}
        />

        {turnoEnCurso && (
          <div className="rounded-xl bg-white p-4" style={{ border: "1px solid #378ADD" }}>
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-[#378ADD]" />
                  <span className="text-xs font-medium tracking-wide text-[#378ADD]">TURNO EN CURSO</span>
                </div>
                <p className="mt-2 text-lg font-medium text-gray-900">{turnoEnCurso.paciente_nombre}</p>
                <p className="mt-0.5 text-sm text-gray-500">Turno de las {turnoEnCurso.hora_inicio.slice(0, 5)} hs</p>
              </div>
              <Link
                href={`/turno/${turnoEnCurso.id}/video`}
                className="shrink-0 rounded-lg bg-[#378ADD] px-6 py-3 text-base font-medium text-white hover:bg-[#2d75c4] active:scale-95 transition-all duration-100"
              >
                Ver consulta
              </Link>
            </div>
            {/* Salida ante falla técnica: cancela + reembolsa (antes la única opción era
                marcarlo completado — paciente pagaba sin recibir nada). */}
            <BotonNoPudeAtender turnoId={turnoEnCurso.id} />
          </div>
        )}

        {/* Lista del día */}
        <AgendaHoy turnos={turnosHoy} proximosTurnos={proximosTurnos} esPsicologo={esPsicologo} />

        {/* Pie — historial full-width */}
        <div className="border-t border-gray-100 pt-3 mt-4">
          <HistorialInline medicoId={medico.id} tipo="turno" />
        </div>
      </div>
    );

    // Completitud REAL del perfil (no el flag DB `perfil_completo`, que quedaba
    // desactualizado). Gobierna el gate del toggle "disponible" y el banner.
    const perfilCompletoReal = perfilMedicoCompleto(medico, { mpConectado, firmaConfigurada });

    const colConsulta = esPsicologo ? null : (
      <BloqueConsultaInmediata
        medicoId={medico.id}
        disponibleDesde={medico.disponible_desde}
        disponibleHasta={medico.disponible_hasta}
        duracionConsulta={medico.duracion_consulta}
        precioConsulta={medico.precio_consulta}
        consultasPendientesCount={consultasPendientes.length}
        ocultoClinica={medico.oculto_clinica}
        visibleConsultorioParticular={medico.visible_consultorio_particular ?? true}
        perfilCompleto={perfilCompletoReal}
        // Modo institucional: el bloque de canales del B2C no va (ver
        // DisponibilidadMedico). El flag viaja por PROP desde este server
        // component — nunca por env client (regla del README institucional).
        institucional={esInstitucional()}
      />
    );

    return (
      <DashboardMedicoProvider
        medicoId={medico.id}
        initialPendientes={consultasPendientes}
        initialEnCurso={consultasEnCurso}
        initialTurnosEspera={turnosEsperaCompletos.map((t) => ({ ...t, entradoEn: Date.now() }))}
        initialDisponible={medico.disponible}
        initialTurnosActivosHoy={hayTurnosActivosHoy}
        postVideollamada={from === "videollamada"}
      >
        <div className="min-h-full bg-[#f8f9fa]">
          <PresenciaTracker rol="medico" />
          <ModalPushMedico esPsicologo={esPsicologo} />
          <PopupEsperando />
          <PopupPagada />
          <PopupApagado />
          <AvisoCancelacionPaciente />
          {/* Término de controlados para quien ya estaba registrado (12/10/2026). Solo B2C: la instancia es marca blanca. */}
          {!esInstitucional() && !esPsicologo && <AvisoControladosMedico />}
          {/* Topbar */}
          <nav className="bg-white" style={{ borderBottom: "0.5px solid #e5e7eb" }}>
            <div className="mx-auto max-w-7xl px-4 lg:px-6">
              {/* Linea 1 */}
              <div className="flex h-14 items-center justify-between">
                <div className="flex items-center gap-4 lg:gap-5">
                  <span className="text-lg font-medium text-gray-900">Docto</span>
                  <BadgeEsperando />
                  {/* El punto describe la consulta inmediata, un canal que la psicología no tiene:
                      a un psicólogo no se le muestra (quedaría gris para siempre). */}
                  {!esPsicologo && (
                    <div className="flex items-center gap-1.5">
                      <span className={`inline-block h-2 w-2 rounded-full ${medico.disponible ? "bg-[#1D9E75] animate-pulse" : "bg-gray-300"}`} />
                      <span className="text-xs text-gray-500">{medico.disponible ? "Disponible" : "No disponible"}</span>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-3 lg:gap-4">
                  <BotonSilenciar />
                  {flagNovaAi && (
                    <Link href="/medico/nova" className="text-sm font-medium text-[#378ADD] hover:text-[#2e6fb5] transition-colors">
                      Nova
                    </Link>
                  )}
                  <CampanaMedico />
                  <span className="hidden text-sm text-gray-500 lg:inline">{fullName}</span>
                  <AvatarDropdown
                    initials={initials}
                    fullName={fullName}
                    email={user.email ?? ""}
                    perfilCompleto={perfilCompletoReal}
                  />
                </div>
              </div>
              {/* Linea 2 — solo mobile */}
              <div className="flex h-8 items-center lg:hidden">
                <p className="truncate text-sm text-gray-600">{fullName}</p>
              </div>
            </div>
          </nav>

          <div className="mx-auto max-w-7xl px-6 py-6">
            {/* Documentación que no llegó al paciente. Va PRIMERO: es lo único
                del dashboard que tiene a un paciente esperando del otro lado. */}
            <AvisoDocumentacionPendiente />

            {/* Nova widget — solo si flag activo */}
            {flagNovaAi && (
              <NovaWidget
                nombreMedico={fullName}
                tituloMedico={medico.titulo}
                turnosHoy={turnosHoy.length}
                tieneAgenda={tieneAgendaFutura}
                disponibleAhora={!!medico.disponible}
                ofreceConsultaInmediata={!esPsicologo}
              />
            )}

            {/* Activar notificaciones push */}
            <div className="mt-4">
              <BotonPush rol="medico" />
            </div>

            {/* Consultas cerradas sin documentación entregada. Va arriba de todo:
                es plata cobrada por una atención que el paciente no puede probar.
                Se autooculta si no hay nada pendiente. */}
            <DocumentacionPendiente />

            {/* Bloqueado porque su WhatsApp no recibe avisos: va primero, porque
                mientras dure no aparece en la clínica ni recibe consultas. */}
            {bloqueoWhatsApp && (
              <div className="mt-4 rounded-xl p-4" style={{ border: "1px solid #E24B4A", backgroundColor: "rgba(226,75,74,0.06)" }}>
                <p className="text-[15px] font-semibold text-gray-900">No te están llegando nuestros WhatsApp</p>
                <p className="mt-1 text-sm text-gray-700">
                  {bloqueoWhatsApp.motivo}. Sin esos avisos no te enterarías de los pacientes que te esperan, así que
                  {esPsicologo
                    ? " por ahora no aparecés en la sección de Psicología ni podés recibir turnos."
                    : " por ahora no aparecés en la clínica ni podés recibir consultas."}
                </p>
                <a
                  href="/medico/perfil"
                  className="mt-3 inline-block rounded-lg px-4 py-2 text-sm font-medium text-white"
                  style={{ backgroundColor: "#378ADD" }}
                >
                  Actualizar mi celular
                </a>
              </div>
            )}

            {/* Identidad: rechazada → invitación a repetir SIEMPRE (prioridad);
                pendiente (gate activo) → banner, nunca muro. */}
            {identidadRechazada ? (
              <div className="mt-4">
                <BannerIdentidad variante="rechazada" />
              </div>
            ) : identidadPendiente ? (
              <div className="mt-4">
                <BannerIdentidad />
              </div>
            ) : null}

            {/* Cartel grande de MP (Diego 21/07): médico aprobado sin cuenta MP
                activa → invitación protagonista a conectar (13/20 aprobados
                nunca lo hicieron — el paso post-aprobación era el cementerio). */}
            {medico.estado_registro === "aprobado" && !mpConectado && (
              <div className="mt-4">
                <BannerMercadoPago esPsicologo={esPsicologo} />
              </div>
            )}

            {/* Activación pendiente → una sola tarjeta que lleva al wizard guiado
                (/medico/onboarding). MP tiene su cartel propio arriba: acá solo
                los OTROS faltantes, para no duplicar el mismo pedido. */}
            {!perfilCompletoReal &&
              camposFaltantesMedico(medico, { mpConectado, firmaConfigurada }).some(
                (c) => c.anchor !== "cobros"
              ) && (
                <div className="mt-4">
                  <BannerActivacion
                    faltan={
                      camposFaltantesMedico(medico, { mpConectado, firmaConfigurada }).filter(
                        (c) => c.anchor !== "cobros"
                      ).length
                    }
                  />
                </div>
              )}

            {/* SIN PRECIO NO APARECE EN LA CLÍNICA, Y NADIE SE LO DECÍA
                (Diego, 29/09/2026). El precio NO está en `camposFaltantesMedico`,
                así que el cartel de activación no lo cuenta, y el asistente de
                /medico/onboarding no tiene un paso para cargarlo: el profesional
                se enteraba recién al intentar prender la disponibilidad. Medido
                ese día: 31 de 81 aprobados sin precio cargado.

                Va aparte del cartel de activación a propósito — ése lleva al
                asistente, y mandarlo ahí para algo que el asistente no resuelve
                es un callejón. Éste lleva a la pantalla donde el precio se carga. */}
            {!esPsicologo && !medico.precio_consulta && (
              <a
                href="/medico/como-atendes/consulta-inmediata"
                className="mt-4 block rounded-xl p-4"
                style={{ border: "1px solid #BA7517", background: "#FDF8EF" }}
              >
                <p className="text-[14px] font-semibold text-gray-900">
                  Falta el valor de tu consulta
                </p>
                <p className="mt-1 text-[13px] text-gray-600">
                  Sin ese dato no podés aparecer disponible en la clínica. Cargalo y
                  ya podés recibir pacientes.
                </p>
                <span className="mt-2 inline-block text-[13px] font-medium" style={{ color: "#BA7517" }}>
                  Cargar el valor →
                </span>
              </a>
            )}

            {/* ACTIVÁ LA CONSULTA INMEDIATA (Diego, 29/09/2026).
                Cartel FIJO, no una sugerencia que aparece y se va: de 80
                profesionales aprobados sólo 5 tenían la consulta inmediata
                prendida, y es el canal que trae el triple de consultas que los
                turnos. Mientras siga apagada, el cartel queda.

                No se apila con el del precio: si falta el precio, ése es el paso
                accionable y éste no tiene sentido todavía. Y no aparece si ya la
                tiene prendida. */}
            {!esPsicologo && !!medico.precio_consulta && !medico.disponible && (
              <a
                href="/medico/como-atendes/consulta-inmediata"
                className="mt-4 block rounded-xl p-4"
                style={{ border: "1px solid #378ADD", background: "#F5F9FE" }}
              >
                <p className="text-[14px] font-semibold text-gray-900">
                  Activá la consulta inmediata y empezá a monetizar tu tiempo
                </p>
                <p className="mt-1 text-[13px] text-gray-600">
                  Mientras esté apagada no aparecés en la clínica para quien necesita
                  atenderse ahora.
                </p>
                <span className="mt-2 inline-block text-[13px] font-medium" style={{ color: "#378ADD" }}>
                  Activar →
                </span>
              </a>
            )}

            {/* Hub "cómo atendés" (spec 14/07): entrada única a la config de CI,
                agendas y consultorio privado. Sin estado acá — el hub calcula. */}
            <a
              href="/medico/como-atendes"
              className="mt-4 flex items-center justify-between rounded-xl bg-white px-4 py-3 transition hover:bg-gray-50"
              style={{ border: "0.5px solid #e5e7eb" }}
            >
              <div>
                <p className="text-[14px] font-semibold text-gray-900">Configurá cómo atendés</p>
                <p className="text-[12px] text-gray-500">{esPsicologo ? "Agendas y tu consultorio privado" : "Consulta inmediata, agendas y tu consultorio privado"}</p>
              </div>
              <span className="text-sm font-medium" style={{ color: "var(--color-text-link)" }}>→</span>
            </a>

            {/* Métricas full width */}
            <MetricasMedico
              medicoId={medico.id}
              inicial={{
                turnos: turnosHoy.filter((t) => t.estado === "confirmado" || t.estado === "en_espera").length,
                enEspera: turnosEsperaCompletos.length + consultasPendientes.length,
                completadas: completadasHoy,
                ingresos: ingresosHoy,
                neto: netoHoy,
              }}
            />

            {/* Dos hemisferios — desktop */}
            <div className={`mt-6 hidden gap-6 lg:grid lg:items-start ${esPsicologo ? "" : "lg:grid-cols-2"}`}>
              {colTurnos}
              {colConsulta}
            </div>

            {/* Mobile — urgencia primero */}
            <div className="mt-6 space-y-8 lg:hidden">
              {hayUrgenciaConsulta && !hayUrgenciaTurnos ? (
                <>{colConsulta}{colTurnos}</>
              ) : (
                <>{colTurnos}{colConsulta}</>
              )}
            </div>

            {/* Consultorio Particular — al fondo del scroll, acceso discreto */}
            {medico.slug && (
              <div className="mt-8">
                <CardConsultorio slug={medico.slug} />
              </div>
            )}
          </div>
        </div>
      </DashboardMedicoProvider>
    );
  }

  // ═══════════════════════════════════════
  // RENDER: PACIENTE
  // ═══════════════════════════════════════
  const hayUrgenciaPaciente = turnoEnCursoPaciente || consultaActiva || turnosPaciente.some((t) => t.estado === "en_espera");

  return (
    <div className="min-h-full" style={{ backgroundColor: "var(--color-bg-secondary)" }}>
      <AppNavbar userName={fullName} userRole="paciente" />

      <main className="mx-auto max-w-lg px-6 py-8">
        {/* -- ESTADO 1: Turno en curso (programado) -- */}
        {turnoEnCursoPaciente && (
          <div className="mb-5 rounded-[var(--radius-lg)] bg-white p-5" style={{ border: "1.5px solid var(--color-info)" }}>
            <div className="flex items-center gap-2">
              <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full" style={{ backgroundColor: "var(--color-info)" }} />
              <span className="text-xs font-semibold tracking-wide" style={{ color: "var(--color-info)" }}>CONSULTA EN CURSO</span>
            </div>
            <p className="mt-3 text-[15px] font-medium" style={{ color: "var(--color-text-primary)" }}>
              Tu consulta con {conArticulo(turnoEnCursoPaciente.medico_nombre, turnoEnCursoPaciente.medico_titulo)} esta en curso
            </p>
            <p className="mt-0.5 text-sm" style={{ color: "var(--color-text-secondary)" }}>Turno de las {turnoEnCursoPaciente.hora_inicio.slice(0, 5)} hs</p>
            <Link
              href={`/turno/${turnoEnCursoPaciente.id}/sala`}
              className="mt-4 block w-full rounded-[var(--radius-md)] py-2.5 text-center text-sm font-medium text-white active:scale-[0.97] transition-all duration-100"
              style={{ backgroundColor: "var(--color-info)" }}
            >
              Volver a la videollamada
            </Link>
          </div>
        )}

        {/* -- ESTADO 1: Consulta inmediata activa -- */}
        {consultaActiva && !turnoEnCursoPaciente && (
          <div
            className="mb-5 rounded-[var(--radius-lg)] bg-white p-5"
            style={{ border: `1.5px solid ${consultaActiva.estado === "en_curso" ? "var(--color-info)" : "var(--color-success)"}` }}
          >
            <div className="flex items-center gap-2">
              <span
                className="inline-block h-2.5 w-2.5 animate-pulse rounded-full"
                style={{ background: consultaActiva.estado === "en_curso" ? "var(--color-info)" : "var(--color-success)" }}
              />
              <span
                className="text-xs font-semibold tracking-wide"
                style={{ color: consultaActiva.estado === "en_curso" ? "var(--color-info)" : "var(--color-success)" }}
              >
                {consultaActiva.estado === "en_curso" ? "CONSULTA EN CURSO" : "EN SALA DE ESPERA"}
              </span>
            </div>
            <p className="mt-3 text-[15px] font-medium" style={{ color: "var(--color-text-primary)" }}>
              {/* Se nombra al médico en lugar de "tu medico te atendera": la frase
                  vieja obligaba a un género que no siempre era el correcto. */}
              {consultaActiva.estado === "en_curso"
                ? `Tu consulta con ${conArticulo(consultaActiva.medico_nombre, consultaActiva.medico_titulo)} esta en curso`
                : fraseEspera(consultaActiva.medico_nombre, consultaActiva.medico_titulo)}
            </p>
            <p className="mt-0.5 text-sm" style={{ color: "var(--color-text-secondary)" }}>{consultaActiva.especialidad}</p>
            <Link
              href={consultaActiva.estado === "en_curso" ? `/consulta/${consultaActiva.id}/sala` : `/sala-espera/${consultaActiva.id}`}
              className="mt-4 block w-full rounded-[var(--radius-md)] py-2.5 text-center text-sm font-medium text-white active:scale-[0.97] transition-all duration-100"
              style={{ background: consultaActiva.estado === "en_curso" ? "var(--color-info)" : "var(--color-success)" }}
            >
              {consultaActiva.estado === "en_curso" ? "Volver a la videollamada" : "Ir a la sala de espera"}
            </Link>
          </div>
        )}

        {/* -- ESTADO 1b: Turno en espera (esperando al medico) -- */}
        {!turnoEnCursoPaciente && !consultaActiva && (() => {
          const enEspera = turnosPaciente.find((t) => t.estado === "en_espera");
          if (!enEspera) return null;
          return (
            <div className="mb-5 rounded-[var(--radius-lg)] bg-white p-5" style={{ border: "1.5px solid var(--color-success)" }}>
              <div className="flex items-center gap-2">
                <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full" style={{ backgroundColor: "var(--color-success)" }} />
                <span className="text-xs font-semibold tracking-wide" style={{ color: "var(--color-success)" }}>EN SALA DE ESPERA</span>
              </div>
              {/* Idem: se nombra al médico con su título en vez de "tu medico". */}
              <p className="mt-3 text-[15px] font-medium" style={{ color: "var(--color-text-primary)" }}>
                {fraseEspera(enEspera.medico_nombre, enEspera.medico_titulo)}
              </p>
              <p className="mt-0.5 text-sm" style={{ color: "var(--color-text-secondary)" }}>Turno de las {enEspera.hora_inicio.slice(0, 5)} hs</p>
              <Link
                href={`/turno/${enEspera.id}/info-medica?redirect=/turno/${enEspera.id}/espera`}
                className="mt-4 block w-full rounded-[var(--radius-md)] py-2.5 text-center text-sm font-medium text-white active:scale-[0.97] transition-all duration-100"
                style={{ backgroundColor: "var(--color-success)" }}
              >
                Ir a sala de espera
              </Link>
            </div>
          );
        })()}

        {/* -- ESTADO 2: Proximo turno hoy -- */}
        {!hayUrgenciaPaciente && (() => {
          const proximoHoy = turnosPaciente.find((t) => {
            if (t.fecha !== hoy || t.estado !== "confirmado") return false;
            const [h, m] = t.hora_inicio.split(":").map(Number);
            const minTurno = h * 60 + m;
            const minAhora = ahoraAR.getHours() * 60 + ahoraAR.getMinutes();
            return minTurno - minAhora > -30;
          });
          if (!proximoHoy) return null;

          const [h, m] = proximoHoy.hora_inicio.split(":").map(Number);
          const minTurno = h * 60 + m;
          const minAhora = ahoraAR.getHours() * 60 + ahoraAR.getMinutes();
          const mostrarSala = minTurno - minAhora <= 15;

          return (
            <div className="mb-5 rounded-[var(--radius-lg)] bg-white p-5" style={{ border: "1px solid var(--color-border-default)" }}>
              <p className="text-xs font-semibold tracking-wide" style={{ color: "var(--color-text-tertiary)" }}>TU PROXIMO TURNO</p>
              <p className="mt-2 text-sm font-medium" style={{ color: "var(--color-text-primary)" }}>
                Hoy a las {proximoHoy.hora_inicio.slice(0, 5)} hs con {conArticulo(proximoHoy.medico_nombre, proximoHoy.medico_titulo)}
              </p>
              <p className="mt-0.5 text-xs" style={{ color: "var(--color-text-secondary)" }}>{proximoHoy.especialidad}</p>
              {mostrarSala && (
                <Link
                  href={`/turno/${proximoHoy.id}/info-medica?redirect=/turno/${proximoHoy.id}/espera`}
                  className="mt-3 block w-full rounded-[var(--radius-md)] py-2.5 text-center text-sm font-medium text-white active:scale-[0.97] transition-all duration-100"
                  style={{ backgroundColor: "var(--color-success)" }}
                >
                  Ir a sala de espera
                </Link>
              )}
            </div>
          );
        })()}

        {/* -- Accion principal: Clinica Virtual -- */}
        <Link
          href="/clinica"
          className="block rounded-[var(--radius-lg)] bg-white p-6 transition hover:shadow-[var(--shadow-xs)]"
          style={{ border: "1px solid var(--color-border-default)" }}
        >
          <Building2 size={32} strokeWidth={1.75} style={{ color: "var(--color-brand)" }} />
          <p className="mt-3 text-base font-medium" style={{ color: "var(--color-text-primary)" }}>Clinica Virtual</p>
          <p className="mt-1 text-sm" style={{ color: "var(--color-text-secondary)" }}>Consultá un médico ahora o agendá un turno</p>
        </Link>

        {/* -- Mis turnos -- */}
        <div className="mt-5">
          <MisTurnosPaciente turnos={turnosPaciente} />
        </div>
      </main>
    </div>
  );
}
