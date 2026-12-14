"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { avisarContadoresCambiaron } from "../AdminShell";
import { CheckCircle, XCircle, ExternalLink, FileText, Loader2, Search, Eye, Ban, RotateCcw, ShieldCheck, ShieldAlert, LogIn, Clock, CreditCard } from "lucide-react";
import StatusBadge from "../components/StatusBadge";
import { BarraTabla, CabezaTabla, useVistaTabla, type Columna } from "@/components/tabla/TablaDatos";
import ConfirmDialog from "../components/ConfirmDialog";
import SidePanel from "../components/SidePanel";
import { derivarJurisdicciones } from "@/lib/jurisdicciones";
import {
  declaradaDesdeRefeps,
  esLaDeLaFicha,
  etiquetaMatricula,
  otrasHabilitadas,
  MOTIVO_DNI_NO_COINCIDE,
  MOTIVO_SIN_PROFESIONAL_EN_REFEPS,
  type MatriculaDeRefeps,
} from "@/lib/medicos/matricula-refeps";
import { profesionDe } from "@/lib/refeps/profesion";
import { esSiteArgentino, paisDeSite } from "@/lib/mp-site";
import { fechaAR, fechaARdeISO } from "@/lib/insights/fechas";
import { nombreCategoria } from "@/lib/categorias";
import { esperaAlProfesional, pasoIdentidadDeFicha } from "@/lib/medicos/estado-identidad";

interface Medico {
  id: string;
  nombre_completo: string;
  email: string;
  dni: string | null;
  tipo_matricula: string;
  numero_matricula: string;
  provincia_matricula: string | null;
  especialidad: string;
  foto_credencial_url: string | null;
  estado_registro: string;
  /** Teléfono del consultorio (fijo). */
  telefono?: string | null;
  /** Celular personal: es el destino de los avisos por WhatsApp. */
  celular_personal?: string | null;
  created_at: string;
  cuit: string | null;
  user_id: string;
  domicilio: string | null;
  verificado: boolean;
  verificado_at: string | null;
  verificado_por: string | null;
  disponible: boolean;
  notas_admin: string | null;
  slug: string | null;
  categoria: string | null;
  refeps_validado: boolean | null;
  refeps_data: Record<string, unknown> | null;
  refeps_validado_at: string | null;
  jurisdicciones: string[] | null;
  /** 'medico' | 'psicologo' (13/10/2026): qué matrícula de REFEPS vale. */
  profesion?: string | null;
  identidad_validada: boolean | null;
  biometria_exenta: boolean | null;
  didit_status: string | null;
  identidad_revision_motivo: string | null;
  // Cuenta de cobros (Mercado Pago). `mpSiteId` = país verificado contra MP:
  // "MLA" = Argentina (lo único que permite cobrarle a un paciente argentino),
  // otro código = cuenta de otro país, null = todavía sin verificar.
  mpConectado?: boolean;
  /** El permiso de cobro venció: tiene cuenta conectada pero HOY no puede cobrar. */
  mpVencido?: boolean;
  /** No hay cuenta de cobros conectada (o el profesional revocó la autorización). */
  mpSinCuenta?: boolean;
  mpExpiraAt?: string | null;
  mpSiteId?: string | null;
  mpSiteVerificadoAt?: string | null;
}

// La categoría se muestra con su porcentaje: sin él, "Fundador" no dice cuánto se cobra.
function etiquetaCategoria(m: Pick<Medico, "categoria">, comisiones: { founder: number; tradicional: number }): string {
  if (m.categoria === "founder") return `${nombreCategoria("founder")} · ${comisiones.founder}%`;
  return m.categoria ? `${nombreCategoria(m.categoria)} · ${comisiones.tradicional}%` : "—";
}

type Tab = "pendiente_revision" | "le_falta_un_paso" | "aprobado" | "rechazado" | "suspendido";

const TABS: { key: Tab; label: string }[] = [
  { key: "pendiente_revision", label: "Pendientes" },
  { key: "le_falta_un_paso", label: "Le falta un paso" },
  { key: "aprobado", label: "Aprobados" },
  { key: "rechazado", label: "Rechazados" },
  { key: "suspendido", label: "Suspendidos" },
];

// En qué pestaña va cada ficha (30/11/2026). Una ficha en revisión a la que le
// falta un paso del profesional (la verificación de identidad sin hacer, a
// medias o para repetir) no es trabajo del equipo: va a «Le falta un paso», no a
// «Pendientes», y no cuenta en el globito del menú (lib/medicos/pendientes-equipo.ts).
// El sistema le escribe al profesional y a los 30 días la rechaza solo. En la
// instancia institucional no hay biometría ni avisos: todo queda en Pendientes.
function pestanaDe(m: Medico, institucional: boolean): Tab {
  if (!institucional && m.estado_registro === "pendiente_revision" && esperaAlProfesional(pasoIdentidadDeFicha(m))) {
    return "le_falta_un_paso";
  }
  return m.estado_registro as Tab;
}

export default function MedicosClient({
  medicos: initial,
  gateIdentidadActiva,
  comisiones,
  institucional = false,
}: {
  medicos: Medico[];
  // Instancia institucional: sin la pestaña «Le falta un paso».
  institucional?: boolean;
  // Estado REAL del flag identidad_gate_activa, leído en el server (page.tsx).
  gateIdentidadActiva: boolean;
  // Coste por uso de cada categoría, de comisiones_config (page.tsx).
  comisiones: { founder: number; tradicional: number };
}) {
  const router = useRouter();
  const [medicos, setMedicos] = useState(initial);
  // El servidor manda (13/11/2026). La lista vivía en un useState(initial) que no
  // se enteraba de nada posterior a la carga: con el panel abierto desde temprano,
  // una profesional que se registró después no figuraba en ninguna pestaña ni en
  // el buscador, mientras el globito del menú ya la contaba. Cuando llega una
  // lista nueva del servidor, reemplaza a la de pantalla. Se resuelve durante el
  // render, no en un efecto (mismo patrón que el globito, en AdminShell).
  const [ultimaDelServidor, setUltimaDelServidor] = useState(initial);
  if (ultimaDelServidor !== initial) {
    setUltimaDelServidor(initial);
    setMedicos(initial);
  }
  const [tab, setTab] = useState<Tab>("pendiente_revision");
  const [search, setSearch] = useState("");
  const [procesando, setProcesando] = useState<string | null>(null);
  // Y la lista se pide sola: al volver la pestaña al frente, cuando el globito
  // avisa que cambió algo y cada minuto con la pantalla a la vista (el panel queda
  // abierto horas). No se pide con una acción en curso: una respuesta anterior al
  // guardado devolvería la ficha a como estaba hasta la siguiente.
  const accionEnCurso = procesando !== null;
  useEffect(() => {
    if (accionEnCurso) return;
    function pedirLista() {
      if (document.visibilityState === "visible") router.refresh();
    }
    document.addEventListener("visibilitychange", pedirLista);
    window.addEventListener("focus", pedirLista);
    const cadaMinuto = window.setInterval(pedirLista, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", pedirLista);
      window.removeEventListener("focus", pedirLista);
      window.clearInterval(cadaMinuto);
    };
  }, [router, accionEnCurso]);
  const [confirmando, setConfirmando] = useState<{ id: string; accion: string } | null>(null);
  // Se guarda el ID, no una copia del médico.
  //
  // Con una copia, la ficha quedaba congelada en el momento de abrirla: cualquier
  // acción que refrescara los datos (corregir el contacto, re-validar REFEPS)
  // grababa bien en la base y la ficha seguía mostrando el valor viejo. Se veía
  // igual que si no hubiera funcionado. Derivándolo del listado, la ficha
  // siempre muestra lo que hay.
  const [panelMedicoId, setPanelMedicoId] = useState<string | null>(null);
  const panelMedico = medicos.find((m) => m.id === panelMedicoId) ?? null;
  const [mensaje, setMensaje] = useState<{ texto: string; tipo: "ok" | "error" } | null>(null);
  const [filtroCategoria, setFiltroCategoria] = useState<string | null>(null);

  // «Le falta un paso» usa la misma tarjeta que Pendientes: el equipo puede
  // aprobar o rechazar desde ahí si hace falta (un fraude, por ejemplo).
  const esFlujo = tab === "pendiente_revision" || tab === "le_falta_un_paso";

  const filtered = medicos.filter((m) => {
    if (pestanaDe(m, institucional) !== tab) return false;
    if (filtroCategoria && m.categoria !== filtroCategoria) return false;
    // El buscador mira TODO lo que está a la vista en la fila (regla 1 del mandato de
    // tablas). Antes solo nombre, email, matrícula y DNI: escribir "cardiología" o
    // "Córdoba" no encontraba a nadie, aunque las dos cosas se leen en la tarjeta.
    // Y compara sin acentos: "cardiologia" tiene que encontrar "Cardiología".
    return coincideConTexto(m, search);
  });

  // El buscador filtra la pestaña abierta, pero lo buscado puede estar en otra
  // (13/11/2026: una profesional recién registrada estaba en Pendientes y no
  // "aparecía" buscándola desde otra pestaña). Se cuenta en cuáles coincide para
  // ofrecer el salto: nadie tiene que adivinar en qué estado está una ficha.
  const pestanas = institucional ? TABS.filter((t) => t.key !== "le_falta_un_paso") : TABS;
  const enOtrasPestanas = search.trim()
    ? pestanas.filter((t) => t.key !== tab)
        .map((t) => ({ ...t, n: medicos.filter((m) => pestanaDe(m, institucional) === t.key && coincideConTexto(m, search)).length }))
        .filter((t) => t.n > 0)
    : [];

  // Las columnas de las pestañas que son LISTA (aprobados, rechazados, suspendidos).
  // Pendientes no entra: es un flujo de aprobación con REFEPS, identidad y credencial,
  // y eso no se mete en una fila.
  const COLUMNAS: Columna<Medico>[] = useMemo(() => [
    { k: "profesional", t: "Profesional", val: (m) => m.nombre_completo,
      busca: (m) => `${m.nombre_completo} ${m.email} ${m.dni ?? ""}` },
    // Profesión (13/10/2026, psicólogos): dos valores cerrados → embudo. "Médico" va
    // primero en el embudo porque es lo que son todas las fichas anteriores.
    { k: "profesion", t: "Profesión", val: (m) => nombreProfesionTabla(m), rango: CICLO_PROFESION },
    { k: "especialidad", t: "Especialidad", val: (m) => m.especialidad },
    { k: "matricula", t: "Matrícula", val: (m) => `${m.tipo_matricula} ${m.numero_matricula}`, porEvento: true },
    { k: "categoria", t: "Categoría", val: (m) => etiquetaCategoria(m, comisiones),
      // Busca también por el nombre anterior (founder / tradicional).
      busca: (m) => `${etiquetaCategoria(m, comisiones)} ${m.categoria ?? ""}` },
    // Fecha de alta: sin ella, decidir una suspensión es a ciegas — el que se anotó
    // anteayer merece más tiempo que el de hace ocho meses. Crece sin techo, así que
    // lleva orden y NO embudo (mandato de tablas), y se busca por "14/09", no por ISO.
    { k: "registro", t: "Registro", val: (m) => m.created_at, tipo: "fecha", porEvento: true,
      busca: (m) => `${fechaCorta(m.created_at)} ${antiguedad(m.created_at)}` },
    { k: "cobros", t: "Cobros", val: (m) => estadoCobros(m), rango: CICLO_COBROS },
    { k: "identidad", t: "Identidad", val: (m) => estadoIdentidad(m), rango: CICLO_IDENTIDAD },
    { k: "acc", t: "Acciones", val: () => "", sinOrden: true, sinBuscar: true },
  ], [comisiones]);

  const vista = useVistaTabla(esFlujo ? [] : filtered, COLUMNAS, {
    clave: (m) => m.id,
    // Lo más nuevo arriba. El id es uuid: el desempate lo hace la clave, no un id numérico.
    defecto: (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
  });

  const counts: Record<Tab, number> = {
    pendiente_revision: 0,
    le_falta_un_paso: 0,
    aprobado: 0,
    rechazado: 0,
    suspendido: 0,
  };
  for (const m of medicos) {
    const p = pestanaDe(m, institucional);
    if (p in counts) counts[p]++;
  }

  async function handleAccion(medicoId: string, accion: string, motivo?: string) {
    setProcesando(medicoId);
    setMensaje(null);
    try {
      const res = await fetch("/api/admin/medicos", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ medicoId, accion, motivo }),
      });
      const data = await res.json();
      if (data.ok) {
        setMedicos((prev) =>
          prev.map((m) =>
            m.id === medicoId
              ? { ...m, estado_registro: data.estado, verificado: data.estado === "aprobado", notas_admin: motivo ?? m.notas_admin }
              : m
          )
        );
        setMensaje({ texto: `${accion.charAt(0).toUpperCase() + accion.slice(1)} exitoso`, tipo: "ok" });
        // Los dos avisos son distintos y hacen falta los dos:
        //
        // 1. `router.refresh()` vuelve a pedirle la LISTA al servidor.
        // 2. `avisarContadoresCambiaron()` pone al día el globito rojo del menú.
        //
        // El globito vive en el layout, que es un server component, y no se
        // actualizaba solo: el admin aprobaba al último médico pendiente, la lista
        // quedaba vacía y el menú seguía diciendo "1" hasta recargar el sitio
        // entero. Se había confiado en que `router.refresh()` alcanzara para
        // re-renderizar el layout (PR #362) y no alcanzó — por eso ahora el globito
        // se entera por este aviso y pregunta él mismo.
        router.refresh();
        avisarContadoresCambiaron();
      } else {
        setMensaje({ texto: data.error || "Error", tipo: "error" });
      }
    } catch {
      setMensaje({ texto: "Error de conexión", tipo: "error" });
    }
    setProcesando(null);
    setConfirmando(null);
  }

  // Tras una validación REFEPS manual (red de respaldo), reflejar el resultado en la
  // lista para que la card y el diálogo de aprobar muestren el estado fresco.
  function actualizarRefeps(
    medicoId: string,
    validado: boolean,
    data: Record<string, unknown> | null,
    jurisdicciones?: string[]
  ) {
    setMedicos((prev) =>
      prev.map((m) =>
        m.id === medicoId
          ? { ...m, refeps_validado: validado, refeps_data: data, ...(jurisdicciones?.length ? { jurisdicciones } : {}) }
          : m
      )
    );
  }

  // Cada acción parchea la lista a mano para que el cambio se vea en el momento,
  // sin esperar la vuelta del servidor (mismo patrón que `actualizarRefeps`). La
  // lista del servidor llega después y reemplaza a esta: ver arriba.
  function actualizarContacto(medicoId: string, celular: string | null, telefono: string | null) {
    setMedicos((prev) =>
      prev.map((m) => (m.id === medicoId ? { ...m, celular_personal: celular, telefono } : m))
    );
  }

  function actualizarMatricula(medicoId: string, campos: Partial<Medico>) {
    setMedicos((prev) => prev.map((m) => (m.id === medicoId ? { ...m, ...campos } : m)));
    // Un aprobado al que se le cambia la matrícula vuelve a pendientes: el
    // globito del menú y la lista del servidor tienen que enterarse.
    avisarContadoresCambiaron();
    router.refresh();
  }

  async function handleImpersonate(userId: string, nombre: string) {
    setProcesando(userId);
    setMensaje(null);
    try {
      const res = await fetch("/api/admin/impersonate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      const data = await res.json();
      if (data.ok && data.link) {
        // Abrir en nueva pestaña para no perder sesión admin
        window.open(data.link, "_blank");
        setMensaje({ texto: `Sesión abierta como ${nombre}`, tipo: "ok" });
      } else {
        setMensaje({ texto: data.error || "No se pudo generar el acceso", tipo: "error" });
      }
    } catch {
      setMensaje({ texto: "Error de conexión", tipo: "error" });
    }
    setProcesando(null);
  }

  return (
    <div className="p-6 lg:p-8">
      <h1 className="text-xl font-semibold text-gray-900">Médicos</h1>

      {/* Tabs */}
      <div className="mt-5 flex gap-1 border-b border-gray-200">
        {pestanas.map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`relative px-4 py-2.5 text-sm font-medium transition-colors ${
              tab === key
                ? "text-[#378ADD] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#378ADD]"
                : "text-gray-500 hover:text-gray-700"
            }`}
          >
            {label}
            {counts[key] > 0 && (
              <span className={`ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold ${
                key === "pendiente_revision" ? "bg-[#E24B4A] text-white" : "bg-gray-100 text-gray-600"
              }`}>
                {counts[key]}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Search */}
      <div className="relative mt-4">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por nombre, email, matrícula o DNI..."
          className="w-full rounded-lg border border-gray-200 bg-white py-2.5 pl-9 pr-4 text-sm text-gray-700 placeholder-gray-400 focus:border-[#378ADD] focus:outline-none focus:ring-1 focus:ring-[#378ADD]"
        />
      </div>

      {enOtrasPestanas.length > 0 && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-500">
          {filtered.length === 0 ? "No está en esta pestaña. Coincide en:" : "También coincide en:"}
          {enOtrasPestanas.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className="rounded-full border border-[#378ADD] px-2.5 py-0.5 font-medium text-[#378ADD] hover:bg-[#378ADD]/10"
            >
              {t.label} ({t.n})
            </button>
          ))}
        </p>
      )}

      {/* Filtro categoria - solo en tab aprobado */}
      {tab === "aprobado" && (
        <div className="mt-3 flex gap-2">
          {[
            { key: null, label: "Todos" },
            { key: "founder", label: nombreCategoria("founder") },
            { key: "tradicional", label: nombreCategoria("tradicional") },
          ].map(({ key, label }) => {
            const count = key
              ? medicos.filter((m) => m.estado_registro === "aprobado" && m.categoria === key).length
              : medicos.filter((m) => m.estado_registro === "aprobado").length;
            return (
              <button
                key={label}
                onClick={() => setFiltroCategoria(key)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  filtroCategoria === key
                    ? "bg-[#378ADD] text-white"
                    : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                }`}
              >
                {label} ({count})
              </button>
            );
          })}
        </div>
      )}

      {/* Message */}
      {mensaje && (
        <p className={`mt-3 text-center text-sm ${mensaje.tipo === "ok" ? "text-[#1D9E75]" : "text-[#E24B4A]"}`}>
          {mensaje.texto}
        </p>
      )}

      {/* List */}
      <div className="mt-4 space-y-4">
        {filtered.length === 0 && (
          <div className="rounded-xl bg-white p-8 text-center" style={{ border: "1px solid #e5e7eb" }}>
            <p className="text-gray-500">
              {search
                ? "No se encontraron resultados"
                : tab === "le_falta_un_paso"
                  ? "No hay fichas esperando un paso del profesional"
                  : `No hay médicos ${TABS.find((t) => t.key === tab)?.label.toLowerCase()}`}
            </p>
          </div>
        )}

        {esFlujo ? (
          filtered.map((m) => (
            <PendienteCard
              key={m.id}
              medico={m}
              gateIdentidadActiva={gateIdentidadActiva}
              procesando={procesando === m.id}
              confirmando={confirmando?.id === m.id ? confirmando.accion : null}
              onAprobar={() => handleAccion(m.id, "aprobar")}
              onRechazar={(motivo) => handleAccion(m.id, "rechazar", motivo)}
              onStartConfirm={(accion) => setConfirmando({ id: m.id, accion })}
              onCancelConfirm={() => setConfirmando(null)}
              onImpersonate={() => handleImpersonate(m.user_id, m.nombre_completo)}
              onRefepsActualizado={(validado, data, juris) => actualizarRefeps(m.id, validado, data, juris)}
              onMatriculaCorregida={actualizarMatricula}
            />
          ))
        ) : (
          <>
            <BarraTabla vista={vista} placeholder="Buscar por nombre, matrícula, especialidad…" cuenta="profesionales" />
            {/* El scroll vive acá, con tope de alto: la cabecera se pega al borde de ESTE
                cuadro y los títulos no se pierden al scrollear la página. */}
            <div className="overflow-auto rounded-xl bg-white max-h-[72vh]" style={{ border: "1px solid #e5e7eb" }}>
              <table className="w-full border-separate border-spacing-0 text-sm">
                <CabezaTabla vista={vista} />
                <tbody>
                  {vista.filas.length === 0 && (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-sm text-gray-400">
                        {vista.hay ? "Nada coincide con lo buscado." : "No hay profesionales en esta pestaña."}
                      </td>
                    </tr>
                  )}
                  {vista.filas.map((m) => (
                    <MedicoFila
                      key={m.id}
                      medico={m}
                      procesando={procesando === m.id}
                      confirmando={confirmando?.id === m.id ? confirmando.accion : null}
                      onAccion={(accion, motivo) => handleAccion(m.id, accion, motivo)}
                      onStartConfirm={(accion) => setConfirmando({ id: m.id, accion })}
                      onCancelConfirm={() => setConfirmando(null)}
                      onVerPerfil={() => setPanelMedicoId(m.id)}
                      onImpersonate={() => handleImpersonate(m.user_id, m.nombre_completo)}
                      categoria={etiquetaCategoria(m, comisiones)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Side panel */}
      <SidePanel
        open={!!panelMedico}
        onClose={() => setPanelMedicoId(null)}
        title={panelMedico?.nombre_completo ?? ""}
      >
        {panelMedico && <MedicoDetalle medico={panelMedico} categoria={etiquetaCategoria(panelMedico, comisiones)} onImpersonate={() => handleImpersonate(panelMedico.user_id, panelMedico.nombre_completo)} onContactoActualizado={actualizarContacto} onMatriculaCorregida={actualizarMatricula} onRefepsActualizado={(validado, data, juris) => actualizarRefeps(panelMedico.id, validado, data, juris)} />}
      </SidePanel>
    </div>
  );
}

// Errores de SISTEMA del Bus (timeout/caído): el resultado NO es definitivo — la
// validación automática (registro + cron) lo va a reintentar sola.
/** Texto comparable: minúsculas y sin acentos. Misma receta que src/lib/tabla.ts —
 *  normalizar a NFD ANTES de sacar diacríticos, si no "Atención" pierde la letra. */
function textoBuscable(v: unknown): string {
  return String(v ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

const TRATAMIENTOS = new Set(["dr", "dra", "lic", "doctor", "doctora"]);

/** ¿La ficha coincide con lo tipeado? Varias palabras separadas por espacio funcionan
 *  como Y: "cardiologia cordoba" trae al que cumple las dos cosas. */
function coincideConTexto(m: Medico, texto: string): boolean {
  // "Dra. Paz …" tiene que encontrar a Paz: el tratamiento no está en la ficha
  // que se compara, y con varias palabras = Y dejaba la búsqueda en cero.
  const q = textoBuscable(texto)
    .split(/\s+/)
    .filter((t) => t && !TRATAMIENTOS.has(t.replace(/\.$/, "")))
    .join(" ");
  if (!q) return true;
  const heno = textoBuscable([
    m.nombre_completo, m.email, m.numero_matricula, m.tipo_matricula, m.dni,
    m.especialidad, m.provincia_matricula, m.categoria === "founder" ? "founder fundador" : m.categoria ? "tradicional oro" : "",
    nombreProfesionTabla(m),
    ...(m.jurisdicciones ?? []),
  ].filter(Boolean).join(" "));
  return q.split(/\s+/).every((t) => heno.includes(t));
}

// ── LO QUE ANTES ERA UNA INSIGNIA, AHORA ES UNA COLUMNA ──────────────────────
// Las tarjetas mostraban "Sin cuenta de cobros", "Identidad rechazada", "No puede
// atender · faltan 3 de 5" como chips sueltos: informaban, pero no se podían filtrar.
// Como valor de columna, "mostrame los que no pueden cobrar" es un clic en el embudo.
// El texto largo con su explicación no se pierde: viaja en el `title` de la celda.

// Profesión como valor de columna: "Médico" para toda ficha anterior al 13/10/2026
// (y para la que no lo diga), "Psicólogo" solo si la ficha lo dice.
const CICLO_PROFESION = ["Médico", "Psicólogo"];
function nombreProfesionTabla(m: { profesion?: string | null }): string {
  return profesionDe(m.profesion) === "psicologo" ? "Psicólogo" : "Médico";
}

const CICLO_COBROS = ["Puede cobrar", "Sin cuenta", "Permiso vencido", "Cuenta de otro país"];
function estadoCobros(m: Medico): string {
  if (m.mpSinCuenta && m.estado_registro === "aprobado") return "Sin cuenta";
  if (m.mpVencido) return "Permiso vencido";
  if (m.mpConectado && m.mpSiteId && !esSiteArgentino(m.mpSiteId)) return "Cuenta de otro país";
  return "Puede cobrar";
}
function detalleCobros(m: Medico): string | undefined {
  const e = estadoCobros(m);
  if (e === "Sin cuenta") return "No tiene cuenta de Mercado Pago conectada. Puede figurar disponible y aceptar consultas, pero ningún paciente va a poder pagarle.";
  if (e === "Permiso vencido") return "El permiso que Mercado Pago nos dio para cobrar en su nombre venció. Puede aceptar consultas, pero el pago le va a fallar al paciente al final del flujo.";
  if (e === "Cuenta de otro país") return `La cuenta conectada es de ${paisDeSite(m.mpSiteId!)}: los pagos salen en otra moneda y ningún paciente argentino puede pagarle.`;
  return undefined;
}

const CICLO_IDENTIDAD = ["Validada", "Necesita revisión", "Rechazada", "Debe repetirla", "Pendiente", "Exenta"];
function estadoIdentidad(m: Medico): string {
  if (m.identidad_validada) return "Validada";
  if (m.biometria_exenta) return "Exenta";
  if (m.didit_status === "Declined") return "Rechazada";
  const paso = pasoIdentidadDeFicha(m);
  if (paso === "cruce_en_revision") return "Necesita revisión";
  if (paso === "repetir") return "Debe repetirla";
  return "Pendiente";
}

// ── CUÁNDO SE REGISTRÓ ───────────────────────────────────────────────────────
// El día se calcula en hora ARGENTINA (`fechaARdeISO`), no en la zona del proceso
// que dibuja: un alta de las 22:30 de anoche es de ANOCHE, no de hoy.

/** "14/09/2026" — el día argentino del alta. */
function fechaCorta(iso: string): string {
  const [a, m, d] = fechaARdeISO(iso).split("-");
  return `${d}/${m}/${a}`;
}

/** "hoy" · "ayer" · "hace 6 días" · "hace 3 meses" — la cifra con la que se decide. */
function antiguedad(iso: string): string {
  const aMediodia = (f: string) => Date.parse(`${f}T12:00:00Z`);
  const dias = Math.round((aMediodia(fechaAR()) - aMediodia(fechaARdeISO(iso))) / 86_400_000);
  if (dias <= 0) return "hoy";
  if (dias === 1) return "ayer";
  if (dias < 31) return `hace ${dias} días`;
  const meses = Math.round(dias / 30.44);
  if (meses < 12) return `hace ${meses} ${meses === 1 ? "mes" : "meses"}`;
  const anios = Math.max(1, Math.floor(dias / 365.25));
  return `hace ${anios} ${anios === 1 ? "año" : "años"}`;
}

const COLOR_ESTADO_TABLA: Record<string, string> = {
  "Puede cobrar": "#1D9E75", "Sin cuenta": "#E24B4A", "Permiso vencido": "#E24B4A", "Cuenta de otro país": "#E24B4A",
  "Validada": "#1D9E75", "Exenta": "#888780", "Rechazada": "#E24B4A", "Necesita revisión": "#E24B4A",
  "Debe repetirla": "#BA7517", "Pendiente": "#BA7517",
};

const REFEPS_ERRORES_SISTEMA = new Set(["REFEPS_TIMEOUT", "REFEPS_AUTH_ERROR", "REFEPS_ERROR_INTERNO"]);

// Estado ternario ÚNICO — lo leen la card Y el diálogo de aprobar, para que nunca
// cuenten historias distintas (gate Sofía #250).
function estadoRefeps(m: Pick<Medico, "refeps_validado" | "refeps_data">): "ok" | "no" | "pendiente" {
  if (m.refeps_validado === true) return "ok";
  const rd = m.refeps_data as { error?: string } | null;
  if (!rd || (rd.error ? REFEPS_ERRORES_SISTEMA.has(rd.error) : false)) return "pendiente";
  return "no";
}

// Jurisdicciones habilitadas para mostrar: preferir la columna derivada; si no, sacarlas
// de las matrículas habilitadas del resultado REFEPS, normalizadas a la lista canónica
// (sin normalizar podría mostrar "Provincial", que no es una jurisdicción).
function jurisdiccionesDe(m: { jurisdicciones: string[] | null; refeps_data: Record<string, unknown> | null; profesion?: string | null }): string[] {
  if (m.jurisdicciones?.length) return m.jurisdicciones;
  // Misma derivación que el servidor (una matrícula de otra profesión no cuenta).
  const mats = (m.refeps_data as { matriculas?: Array<{ tipo?: string; habilitada?: boolean; profesion?: string }> } | null)?.matriculas;
  return derivarJurisdicciones(mats, profesionDe(m.profesion)).jurisdicciones;
}

// Estado REFEPS resuelto de antemano (la validación corre sola al registrarse + cron cada
// 10min/6h). El admin se encuentra al médico YA verificado o no; el botón manual es SOLO
// la red para cuando la automática no pudo correr (Bus del Ministerio caído).
/**
 * Estado de la verificación biométrica (Didit) en la tarjeta de PENDIENTES —
 * mismo lenguaje visual que el bloque REFEPS. El PR #284 puso el badge en la
 * tarjeta general pero la pestaña Pendientes usa ESTA tarjeta y quedó sin nada
 * (reclamo Diego 18/07: "sigo sin ver si realizó o no la verificación").
 * Solo display: los campos ya viajan en el select del page.
 */
function BloqueIdentidad({ medico: m, gateActiva }: { medico: Medico; gateActiva: boolean }) {
  if (m.identidad_validada) {
    return (
      <div className="mt-3 rounded-lg border border-green-200 bg-green-50 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-green-800">
          <ShieldCheck size={16} /> Identidad biométrica verificada
        </div>
        <p className="mt-1 text-xs text-green-700">
          Completó la verificación (selfie + DNI) y la identidad coincide.
        </p>
      </div>
    );
  }
  if (m.biometria_exenta) {
    return (
      <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-gray-700">
          <ShieldCheck size={16} /> Identidad exenta
        </div>
        <p className="mt-1 text-xs text-gray-600">Cuenta test o excepción aprobada por Diego.</p>
      </div>
    );
  }
  if (m.didit_status === "Declined") {
    return (
      <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-red-800">
          <ShieldAlert size={16} /> Identidad RECHAZADA por el verificador
        </div>
        <p className="mt-1 text-xs text-red-700">
          Didit no pudo confirmar que sea quien dice ser. Revisar la credencial y el caso antes de aprobar
          (el botón de aprobar te lo va a volver a advertir).
        </p>
      </div>
    );
  }
  // "In Review" con motivo = SINTÉTICO (Didit aprobó, el cruce de Docto no cierra)
  // → necesita acción del ADMIN, nadie más lo va a resolver (caso Williana 20/07).
  // Sin motivo = revisión REAL de Didit → el profesional la hace de nuevo (16/11/2026).
  if (m.didit_status === "In Review" || m.didit_status === "Resubmitted") {
    // El documento no es el DNI de la ficha (30/11/2026): lo repite el
    // profesional, no lo revisa el equipo (`pasoIdentidad`). Este cartel seguía
    // pidiéndole la revisión al equipo (14/12/2026).
    if (m.identidad_revision_motivo === MOTIVO_DNI_NO_COINCIDE) {
      return (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <div className="flex items-center gap-2 text-sm font-medium text-amber-800">
            <Clock size={16} /> Tiene que repetir la verificación con su DNI
          </div>
          <p className="mt-1 text-xs text-amber-700">
            La hizo con un documento cuyo número no es el DNI de la ficha (por ejemplo, uno extranjero). No tenés
            que hacer nada: Docto se lo pide en su cuenta y por mail, y cuando la repite con su DNI argentino sigue solo.
          </p>
        </div>
      );
    }
    return m.identidad_revision_motivo ? (
      <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-red-800">
          <ShieldAlert size={16} /> Necesita TU revisión — identidad aprobada, cruce sin cerrar
        </div>
        <p className="mt-1 text-xs text-red-700">{m.identidad_revision_motivo}</p>
        <p className="mt-1 text-xs text-red-700">
          {m.identidad_revision_motivo === MOTIVO_SIN_PROFESIONAL_EN_REFEPS
            ? "Para el DNI que verificó la biometría, REFEPS no tiene a ningún profesional: elegir una matrícula no lo resuelve. Revisá la credencial; puede ser un profesional que REFEPS todavía no tiene cargado."
            : "Este caso no se pudo resolver solo. Mirá la credencial y, si la matrícula correcta es una de las que REFEPS tiene para esta persona, elegila abajo con «Usar esta»: la identidad queda validada en el momento."}
        </p>
      </div>
    ) : (
      <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-amber-800">
          <Clock size={16} /> Tiene que repetir la verificación
        </div>
        <p className="mt-1 text-xs text-amber-700">
          Didit no la aprobó sola (la dejó en revisión). No hay que decidir nada en Didit: cuando entra a su
          cuenta, Docto le pide que la haga de nuevo.
        </p>
      </div>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
      <div className="flex items-center gap-2 text-sm font-medium text-amber-800">
        <ShieldAlert size={16} /> Identidad biométrica NO realizada
      </div>
      <p className="mt-1 text-xs text-amber-700">
        {/* El texto refleja el estado REAL del flag identidad_gate_activa — antes
            afirmaba "el gate está apagado" hardcodeado, con el gate prendido en prod. */}
        {/* Ojo: NO decir "no va a aparecer en la clínica" — por decisión de Diego
            (22/06, ver src/app/clinica/page.tsx) los aprobados sin identidad SÍ
            aparecen, grisados y no reservables. El candado real vive en la reserva. */}
        {gateActiva
          ? "Todavía no hizo la verificación de identidad (selfie + DNI). Podés aprobarla igual, pero con el gate PRENDIDO va a aparecer grisada en la clínica (no reservable) y no va a poder atender ni recibir reservas hasta completarla. Le llegan recordatorios automáticos."
          : "Todavía no hizo la verificación de identidad (selfie + DNI). Con el gate apagado puede operar sin validarse — que aprobar sea una decisión consciente."}
      </p>
    </div>
  );
}

function BloqueRefeps({
  medico: m,
  onResultado,
}: {
  medico: Medico;
  onResultado: (validado: boolean, data: Record<string, unknown> | null, jurisdicciones?: string[]) => void;
}) {
  const [validando, setValidando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rd = m.refeps_data as { error?: string; encontrado?: boolean; activo?: boolean } | null;
  const estado = estadoRefeps(m);

  async function validarAhora() {
    setValidando(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/medicos/refeps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ medicoId: m.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Error desconocido");
        return;
      }
      const juris = derivarJurisdicciones(data.resultado?.matriculas, profesionDe(m.profesion)).jurisdicciones;
      onResultado(data.refeps_validado, data.resultado ?? null, juris);
    } catch {
      setError("Error de conexión");
    } finally {
      setValidando(false);
    }
  }

  if (estado === "ok" && hayCruceDeMatriculaPendiente(m)) {
    // La persona figura en REFEPS, pero la matrícula declarada no coincide: es un
    // pendiente, no un verde (el verde es solo para estados resueltos).
    return (
      <div className="mt-4 rounded-lg border border-[#BA7517]/40 bg-[#BA7517]/5 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-[#BA7517]">
          <ShieldAlert size={16} /> DNI verificado en REFEPS — la matrícula declarada todavía no coincide
        </div>
      </div>
    );
  }

  if (estado === "ok") {
    const juris = jurisdiccionesDe(m);
    return (
      <div className="mt-4 rounded-lg border border-green-200 bg-green-50 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-green-800">
          <ShieldCheck size={16} /> Verificado en REFEPS — matrícula activa
        </div>
        {juris.length > 0 ? (
          <p className="mt-1 text-xs text-green-700">
            Habilitado para atender en: <strong>{juris.join(", ")}</strong>
          </p>
        ) : (
          // Fail-open de la clínica: sin jurisdicciones derivadas, el médico aparece para
          // TODAS las provincias. La aprobación es el momento de enterarse y resolverlo.
          <p className="mt-1 text-xs text-amber-700">
            Sin jurisdicciones derivadas de REFEPS — va a aparecer para pacientes de todas las provincias hasta resolverlo.
          </p>
        )}
      </div>
    );
  }

  if (estado === "no") {
    // "No" definitivo: no figura / matrícula inactiva / sin matrícula registrada.
    const detalle =
      rd?.encontrado && rd?.activo === false
        ? "La matrícula figura INACTIVA en REFEPS."
        : rd?.error === "SIN_MATRICULA_REGISTRADA"
          ? "Figura en REFEPS pero sin matrícula registrada."
          : rd?.error === "REGISTRO_NO_ENCONTRADO"
            ? "El DNI no tiene matrícula registrada en REFEPS."
            : `REFEPS no pudo verificar la matrícula${rd?.error ? ` (código: ${rd.error})` : ""}.`;
    return (
      <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-amber-800">
          <ShieldAlert size={16} /> No verificado en REFEPS
        </div>
        <p className="mt-1 text-xs text-amber-700">{detalle} No se puede aprobar así.</p>
        <p className="mt-1 text-xs text-amber-700">
          Compará el DNI con la credencial: si está mal cargado, re-verificar no cambia nada.
        </p>
        {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
        <div className="mt-2 flex items-center gap-3">
          <button
            onClick={validarAhora}
            disabled={validando || !m.dni}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 px-3 py-1.5 text-xs font-medium text-amber-800 transition hover:bg-amber-100 disabled:opacity-50"
          >
            {validando ? <><Loader2 size={13} className="animate-spin" /> Re-verificando…</> : <>Re-verificar en REFEPS</>}
          </button>
          <a
            href="https://sisa.msal.gov.ar/refeps"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-amber-800 underline"
          >
            <ExternalLink size={12} /> Ver en SISA
          </a>
        </div>
      </div>
    );
  }

  // Pendiente: la automática no llegó a un resultado (Bus caído/lento). Acá SÍ tiene
  // sentido el botón manual — es la única situación en la que el admin aprieta algo.
  return (
    <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 p-3">
      <div className="flex items-center gap-2 text-sm font-medium text-gray-700">
        {validando ? <Loader2 size={16} className="animate-spin" /> : <Clock size={16} />} Verificación REFEPS pendiente
      </div>
      <p className="mt-1 text-xs text-gray-500">
        {rd?.error ? "El registro del Ministerio no respondió; se reintenta solo (10 min la primera hora, después cada 6 h)." : "La verificación automática todavía no corrió."}
      </p>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      <button
        onClick={validarAhora}
        disabled={validando || !m.dni}
        className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#378ADD] px-3 py-1.5 text-xs font-medium text-[#378ADD] transition hover:bg-blue-50 disabled:opacity-50"
      >
        {validando ? <><Loader2 size={13} className="animate-spin" /> Verificando…</> : <><ShieldCheck size={13} /> Verificar ahora</>}
      </button>
      {!m.dni && <p className="mt-1 text-xs text-gray-400">El médico no tiene DNI cargado</p>}
    </div>
  );
}

function PendienteCard({
  medico: m,
  gateIdentidadActiva,
  procesando,
  confirmando,
  onAprobar,
  onRechazar,
  onStartConfirm,
  onCancelConfirm,
  onImpersonate,
  onRefepsActualizado,
  onMatriculaCorregida,
}: {
  medico: Medico;
  gateIdentidadActiva: boolean;
  procesando: boolean;
  confirmando: string | null;
  onAprobar: () => void;
  onRechazar: (motivo: string) => void;
  onStartConfirm: (accion: string) => void;
  onCancelConfirm: () => void;
  onImpersonate: () => void;
  onRefepsActualizado: (validado: boolean, data: Record<string, unknown> | null, jurisdicciones?: string[]) => void;
  onMatriculaCorregida: (id: string, campos: Partial<Medico>) => void;
}) {
  // Una elección de matrícula en curso (Didit + REFEPS, hasta un minuto): aprobar o
  // rechazar en el medio desmontaría la tarjeta y su resultado no se vería nunca.
  const [eligiendo, setEligiendo] = useState(false);
  return (
    <div className="rounded-xl bg-white p-5" style={{ border: "1px solid #e5e7eb" }}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-gray-900">{m.nombre_completo}</h3>
          <p className="mt-0.5 text-sm text-gray-500">{m.especialidad}</p>
        </div>
        <StatusBadge status="pendiente_revision" />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
        <Field label="Email" value={m.email} />
        <Field label="DNI" value={m.dni} />
        <Field label="Matrícula" value={`${m.tipo_matricula} ${m.numero_matricula}${m.provincia_matricula ? ` (${m.provincia_matricula})` : ""}`} />
        <Field label="CUIT" value={m.cuit} />
        <Field label="Domicilio" value={m.domicilio} />
        <Field label="Registro" value={new Date(m.created_at).toLocaleDateString("es-AR")} />
      </div>

      <BloqueRefeps medico={m} onResultado={onRefepsActualizado} />

      <BloqueIdentidad medico={m} gateActiva={gateIdentidadActiva} />

      <BloqueElegirMatricula medico={m} onCorregida={onMatriculaCorregida} onOcupado={setEligiendo} />

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {/* Link nativo, no window.open: en Safari/iPhone (y en la PWA) el
            window.open se traga en silencio y el admin "no puede ver la
            credencial" (reporte Diego 07/09). Misma regla que DescargarPDF. */}
        {m.foto_credencial_url && (
          <a
            href={`/api/admin/credencial?path=${encodeURIComponent(m.foto_credencial_url!)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-600 transition hover:bg-gray-50"
          >
            <FileText size={14} /> Ver credencial
          </a>
        )}
        <button
          onClick={onImpersonate}
          disabled={procesando}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#378ADD] px-3 py-1.5 text-xs font-medium text-[#378ADD] transition hover:bg-blue-50 disabled:opacity-50"
        >
          <LogIn size={14} /> Ingresar como médico
        </button>
      </div>

      {confirmando === "aprobar" ? (
        <ConfirmDialog
          title={`Aprobar a ${m.nombre_completo}?`}
          description={`${
            // Guard anti aprobación-a-ciegas (Diego 17/07, caso real: se aprobó
            // una médica con identidad Declined sin que el panel lo mostrara).
            m.didit_status === "Declined" && !m.identidad_validada && !m.biometria_exenta
              ? "⚠️ IDENTIDAD RECHAZADA POR DIDIT: el cruce biométrico (cara + DNI) falló. Podés aprobar igual, pero revisá la credencial y el caso antes. "
              : ""
          }${m.especialidad} — ${m.tipo_matricula} ${m.numero_matricula}. ${
            estadoRefeps(m) === "ok" && hayCruceDeMatriculaPendiente(m)
              ? "DNI verificado en REFEPS, pero la matrícula declarada todavía no coincide con las suyas: si después la corregís con «Usar esta», vuelve a pendiente."
              : estadoRefeps(m) === "ok"
              ? `REFEPS OK${jurisdiccionesDe(m).length ? ` — habilitado en ${jurisdiccionesDe(m).join(", ")}` : ""}.`
              : estadoRefeps(m) === "no"
                ? "REFEPS dice que la matrícula no figura o está inactiva. Al aprobar se re-verifica contra el registro; si sigue igual, la aprobación se bloquea."
                : "REFEPS todavía sin resultado: se verifica en este paso y se bloquea si no figura."
          } ${
            // Mismo criterio que BloqueIdentidad: no afirmar "podrá atender"
            // si el gate de identidad prendido lo va a frenar. Y NO decir "no va a
            // aparecer en la clínica": los aprobados sin identidad SÍ aparecen,
            // grisados y no reservables (decisión Diego 22/06, src/app/clinica/page.tsx).
            gateIdentidadActiva && !m.identidad_validada && !m.biometria_exenta
              ? "Queda aprobado, pero con el gate de identidad PRENDIDO va a aparecer grisado en la clínica (no reservable) y no podrá atender ni recibir reservas hasta completar la verificación (selfie + DNI)."
              : "El medico podra atender pacientes en la plataforma."
          }`}
          confirmLabel={
            m.didit_status === "Declined" && !m.identidad_validada && !m.biometria_exenta
              ? "Aprobar igual (identidad rechazada)"
              : "Si, aprobar"
          }
          variant={
            m.didit_status === "Declined" && !m.identidad_validada && !m.biometria_exenta
              ? "danger"
              : "primary"
          }
          onConfirm={() => onAprobar()}
          onCancel={onCancelConfirm}
          isLoading={procesando}
        />
      ) : confirmando === "rechazar" ? (
        <ConfirmDialog
          title={`Rechazar el registro de ${m.nombre_completo}?`}
          description="El medico recibira una notificacion de rechazo."
          confirmLabel="Si, rechazar"
          variant="danger"
          requireReason
          reasonPlaceholder="Motivo del rechazo..."
          onConfirm={(motivo) => onRechazar(motivo!)}
          onCancel={onCancelConfirm}
          isLoading={procesando}
        />
      ) : (
        <div className="mt-4 flex gap-3 border-t border-gray-100 pt-4">
          <button
            onClick={() => onStartConfirm("aprobar")}
            disabled={procesando || eligiendo}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-[#378ADD] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#2d75c4] active:scale-[0.97] disabled:opacity-50"
          >
            {procesando ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle size={16} />}
            Aprobar
          </button>
          <button
            onClick={() => onStartConfirm("rechazar")}
            disabled={procesando || eligiendo}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-[#E24B4A] px-4 py-2.5 text-sm font-medium text-[#E24B4A] transition hover:bg-red-50 active:scale-[0.97] disabled:opacity-50"
          >
            <XCircle size={16} />
            Rechazar
          </button>
        </div>
      )}
    </div>
  );
}

/** Una fila de la tabla. Reemplaza a la tarjeta: lo que antes eran insignias sueltas
 *  —cobros, identidad, "puede atender"— ahora son COLUMNAS, así que se pueden ordenar y
 *  filtrar con el embudo. El texto largo de cada una no se pierde: va en el `title` de la
 *  celda, que es donde estaba antes. El detalle completo sigue en el panel lateral. */
function Celda({ valor, detalle }: { valor: string; detalle?: string }) {
  return (
    <span title={detalle} className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-gray-700">
      {valor !== "—" && (
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: COLOR_ESTADO_TABLA[valor] ?? "#888780" }} />
      )}
      {valor}
    </span>
  );
}

function MedicoFila({
  medico: m,
  procesando,
  confirmando,
  onAccion,
  onStartConfirm,
  onCancelConfirm,
  onVerPerfil,
  onImpersonate,
  categoria,
}: {
  medico: Medico;
  categoria: string;
  procesando: boolean;
  confirmando: string | null;
  onAccion: (accion: string, motivo?: string) => void;
  onStartConfirm: (accion: string) => void;
  onCancelConfirm: () => void;
  onVerPerfil: () => void;
  onImpersonate: () => void;
}) {
  return (
    <>
      <tr className="border-b border-gray-50 hover:bg-gray-50/50">
        <td className="px-3 py-2.5">
          <button onClick={onVerPerfil} className="block max-w-[220px] truncate text-left text-sm font-medium text-gray-900 hover:text-[#378ADD]">
            {m.nombre_completo}
          </button>
          <span className="block max-w-[220px] truncate text-[11px] text-gray-400">{m.email}</span>
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 text-[12px] text-gray-600">{nombreProfesionTabla(m)}</td>
        <td className="px-3 py-2.5 text-[12px] text-gray-600">{m.especialidad}</td>
        <td className="whitespace-nowrap px-3 py-2.5 text-[12px] text-gray-500">
          {m.tipo_matricula} {m.numero_matricula}
        </td>
        <td className="px-3 py-2.5">
          {m.categoria ? (
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
              m.categoria === "founder" ? "bg-blue-50 text-[#378ADD]" : "bg-gray-100 text-gray-600"
            }`}>
              {categoria}
            </span>
          ) : <span className="text-gray-300">—</span>}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5">
          <span className="block text-[12px] text-gray-600">{fechaCorta(m.created_at)}</span>
          <span className="block text-[11px] text-gray-400">{antiguedad(m.created_at)}</span>
        </td>
        <td className="px-3 py-2.5"><Celda valor={estadoCobros(m)} detalle={detalleCobros(m)} /></td>
        <td className="px-3 py-2.5"><Celda valor={estadoIdentidad(m)} detalle={m.identidad_revision_motivo ?? undefined} /></td>
        <td className="px-3 py-2.5">
          <div className="flex items-center justify-end gap-1.5">
            <button onClick={onVerPerfil} title="Ver perfil"
              className="rounded-lg border border-gray-200 p-1.5 text-gray-600 transition hover:bg-gray-50">
              <Eye size={14} />
            </button>
            <button onClick={onImpersonate} disabled={procesando} title="Ingresar como médico"
              className="rounded-lg border border-[#378ADD] p-1.5 text-[#378ADD] transition hover:bg-blue-50 disabled:opacity-50">
              <LogIn size={14} />
            </button>
            {m.estado_registro === "aprobado" && (
              <button onClick={() => onStartConfirm("suspender")} disabled={procesando} title="Suspender"
                className="rounded-lg border border-[#D85A30] p-1.5 text-[#D85A30] transition hover:bg-orange-50 disabled:opacity-50">
                <Ban size={14} />
              </button>
            )}
            {(m.estado_registro === "suspendido" || m.estado_registro === "rechazado") && (
              <button onClick={() => onStartConfirm("reactivar")} disabled={procesando} title="Reactivar"
                className="rounded-lg border border-[#378ADD] p-1.5 text-[#378ADD] transition hover:bg-blue-50 disabled:opacity-50">
                {procesando ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
              </button>
            )}
          </div>
        </td>
      </tr>
      {m.notas_admin && (
        <tr>
          <td colSpan={9} className="px-3 pb-2.5">
            <p className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-500">
              <span className="font-medium text-gray-600">Nota:</span> {m.notas_admin}
            </p>
          </td>
        </tr>
      )}
      {confirmando === "suspender" && (
        <ConfirmDialog
          title={`Suspender a ${m.nombre_completo}?`}
          description="El medico no podra atender ni aparecer en busquedas."
          confirmLabel="Si, suspender"
          variant="warning"
          requireReason
          reasonPlaceholder="Motivo de la suspension..."
          onConfirm={(motivo) => onAccion("suspender", motivo)}
          onCancel={onCancelConfirm}
          isLoading={procesando}
        />
      )}

      {confirmando === "reactivar" && (
        <ConfirmDialog
          title={`Reactivar a ${m.nombre_completo}?`}
          description="El medico volvera a poder atender y aparecer en busquedas."
          confirmLabel="Si, reactivar"
          variant="primary"
          requireReason
          minReasonLength={10}
          reasonPlaceholder="Motivo de la reactivacion..."
          onConfirm={(motivo) => onAccion("reactivar", motivo)}
          onCancel={onCancelConfirm}
          isLoading={procesando}
        />
      )}
    </>
  );
}

function BloqueContacto({
  medico,
  onGuardado,
}: {
  medico: Medico;
  onGuardado?: (id: string, celular: string | null, telefono: string | null) => void;
}) {
  const router = useRouter();
  const [editando, setEditando] = useState(false);
  const [celular, setCelular] = useState(medico.celular_personal ?? "");
  const [fijo, setFijo] = useState(medico.telefono ?? "");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function guardar() {
    setGuardando(true);
    setError(null);
    const res = await fetch("/api/admin/medicos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        medicoId: medico.id,
        accion: "cambiar_contacto",
        celular_personal: celular,
        telefono: fijo,
      }),
    });
    const data = await res.json().catch(() => ({}));
    setGuardando(false);
    if (!res.ok) {
      setError(typeof data.error === "string" ? data.error : "No se pudo guardar.");
      return;
    }
    // Se avisa hacia arriba con lo que devolvió el server (ya normalizado), no
    // con lo que se tipeó: el celular se guarda en formato E.164.
    onGuardado?.(
      medico.id,
      (data.celular_personal as string | null) ?? null,
      (data.telefono as string | null) ?? null
    );
    setEditando(false);
    router.refresh();
  }

  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Contacto</p>
      {!editando ? (
        <div className="mt-3 space-y-1 text-sm">
          <p className="text-gray-600">
            Celular (avisos WhatsApp):{" "}
            <span className={medico.celular_personal ? "text-gray-900" : "text-[#D85A30]"}>
              {medico.celular_personal || "sin cargar — no recibe avisos"}
            </span>
          </p>
          <p className="text-gray-600">
            Teléfono de consultorio: <span className="text-gray-900">{medico.telefono || "—"}</span>
          </p>
          <button
            onClick={() => setEditando(true)}
            className="mt-2 rounded-lg border border-[#378ADD] px-3 py-1.5 text-[13px] font-medium text-[#378ADD]"
          >
            Corregir
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <label className="block text-[13px] text-gray-600">
            Celular (avisos WhatsApp)
            <input
              value={celular}
              onChange={(e) => setCelular(e.target.value)}
              placeholder="3794571779"
              className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="block text-[13px] text-gray-600">
            Teléfono de consultorio
            <input
              value={fijo}
              onChange={(e) => setFijo(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
          {error && <p className="text-[13px] text-[#E24B4A]">{error}</p>}
          <div className="flex gap-2">
            <button
              onClick={guardar}
              disabled={guardando}
              className="rounded-lg bg-[#378ADD] px-3 py-1.5 text-[13px] font-medium text-white disabled:opacity-50"
            >
              {guardando ? "Guardando…" : "Guardar"}
            </button>
            <button
              onClick={() => { setEditando(false); setError(null); setCelular(medico.celular_personal ?? ""); setFijo(medico.telefono ?? ""); }}
              className="rounded-lg border border-gray-300 px-3 py-1.5 text-[13px] text-gray-600"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * ¿El cruce de identidad quedó sin cerrar POR LA MATRÍCULA? Mismas condiciones que
 * exige el servidor en usar_matricula_refeps. Validada la identidad, la base congela
 * la matrícula; si lo que no coincide es el DNI, elegir una matrícula no arregla nada.
 */
function hayCruceDeMatriculaPendiente(m: Medico): boolean {
  return (
    !m.identidad_validada &&
    !m.biometria_exenta &&
    m.didit_status === "In Review" &&
    !!m.identidad_revision_motivo &&
    m.identidad_revision_motivo !== MOTIVO_DNI_NO_COINCIDE &&
    m.identidad_revision_motivo !== MOTIVO_SIN_PROFESIONAL_EN_REFEPS
  );
}

/**
 * Elegir, entre las matrículas que REFEPS tiene para esta persona, la que va en la
 * ficha. No se escribe ningún número: el servidor vuelve a consultar REFEPS en vivo
 * y cierra el cruce en el momento. Vive en la tarjeta de Pendientes y en la ficha.
 */
function BloqueElegirMatricula({
  medico: m,
  onCorregida,
  onOcupado,
}: {
  medico: Medico;
  onCorregida?: (id: string, campos: Partial<Medico>) => void;
  /** Avisa mientras hay una elección en curso (la tarjeta frena Aprobar/Rechazar). */
  onOcupado?: (ocupado: boolean) => void;
}) {
  const [guardando, setGuardandoEstado] = useState<string | null>(null);
  const setGuardando = (v: string | null) => {
    setGuardandoEstado(v);
    onOcupado?.(v !== null);
  };
  const [confirmar, setConfirmar] = useState<MatriculaDeRefeps | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultado, setResultado] = useState<string | null>(null);

  const pendiente = hayCruceDeMatriculaPendiente(m);
  const deRefeps = ((m.refeps_data as { matriculas?: MatriculaDeRefeps[] } | null)?.matriculas ?? []) as MatriculaDeRefeps[];
  // Sin dato de profesión (validaciones anteriores) se ofrece igual: el servidor
  // vuelve a consultar REFEPS y solo acepta una matrícula habilitada de SU profesión.
  const candidatas = otrasHabilitadas(m, deRefeps, profesionDe(m.profesion));
  // Con la identidad ya validada (13/11/2026): la matrícula está congelada, pero se
  // puede pasar a otra de las que REFEPS le tiene habilitadas. Sigue aprobado.
  // Solo con biometría aprobada: sin ella el servidor no tiene con qué confirmar el DNI.
  const validada = m.identidad_validada === true && m.didit_status === "Approved" && candidatas.length > 0;
  // ¿La de la ficha figura hoy habilitada en lo que REFEPS devolvió?
  const laDeLaFichaHabilitada = deRefeps.some((mat) => mat.habilitada === true && esLaDeLaFicha(m, mat));
  if (!pendiente && !validada && !resultado) return null;
  const clave = (mat: MatriculaDeRefeps) => `${mat.tipo}|${mat.numero}`;
  const etiqueta = (mat: MatriculaDeRefeps) => {
    const enFicha = declaradaDesdeRefeps(mat);
    return enFicha ? etiquetaMatricula(enFicha) : `${mat.numero}`;
  };

  async function usar(mat: MatriculaDeRefeps, confirmado = false) {
    // Siempre se confirma: la matrícula elegida queda congelada en el mismo clic
    // (se valida la identidad), y a un aprobado lo devuelve a revisión.
    if (!confirmado) {
      setConfirmar(mat);
      return;
    }
    setConfirmar(null);
    setGuardando(clave(mat));
    setError(null);
    setResultado(null);
    try {
      const res = await fetch("/api/admin/medicos", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          medicoId: m.id,
          accion: validada ? "cambiar_matricula_validada" : "usar_matricula_refeps",
          matricula: { numero: mat.numero, tipo: mat.tipo },
          confirmado,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (data.requiereConfirmacion) {
          setConfirmar(mat);
          return;
        }
        setError(data.error || "No se pudo cambiar la matrícula.");
        return;
      }
      const ficha = (data.ficha ?? {}) as Partial<Medico>;
      const quedo = etiquetaMatricula({
        tipo_matricula: ficha.tipo_matricula,
        numero_matricula: ficha.numero_matricula,
        provincia_matricula: ficha.provincia_matricula,
      });
      setResultado(
        data.cruce === "validada"
          ? `Listo: la matrícula quedó en ${quedo}. Su estado no cambia.`
          : ficha.identidad_validada === true
          ? `Listo: la matrícula quedó en ${quedo} y la identidad está validada.${
              ficha.estado_registro === "aprobado"
                ? " Quedó aprobado."
                : m.verificado
                  ? " Quedó en revisión y no se aprobó solo: aprobalo con el botón «Aprobar»."
                  : ""
            }`
          : data.cruce === "en_revision"
            ? `La matrícula quedó en ${quedo}, pero el cruce sigue sin cerrar: ${ficha.identidad_revision_motivo ?? "mirá el motivo arriba"}`
            : `La matrícula quedó en ${quedo}, pero la validación no se pudo guardar (la ficha cambió mientras tanto o falló la escritura). El sistema vuelve a intentar en su próxima pasada.`
      );
      onCorregida?.(m.id, ficha);
    } catch {
      setError("Error de conexión");
    } finally {
      setGuardando(null);
    }
  }

  return (
    <div
      className={`mt-3 rounded-lg border bg-white p-3 text-xs text-gray-700 ${
        pendiente || !laDeLaFichaHabilitada ? "border-[#D85A30]/40" : "border-gray-200"
      }`}
    >
      {pendiente && (
        <>
          <p className="text-sm font-medium text-gray-900">Elegí la matrícula correcta</p>
          {m.identidad_revision_motivo && <p className="mt-1 text-gray-500">{m.identidad_revision_motivo}</p>}
          <p className="mt-1">
            En la ficha figura {etiquetaMatricula(m)}. Estas son las matrículas de médico habilitadas que
            REFEPS tiene para este DNI; mirá la credencial y elegí la que corresponde:
          </p>
          {candidatas.length === 0 ? (
            <p className="mt-2 text-gray-500">
              REFEPS no tiene, para este DNI, otra matrícula de médico habilitada para elegir: este caso no se
              resuelve eligiendo. Revisá la credencial.
            </p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {candidatas.map((mat) => (
                <li key={clave(mat)} className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-gray-900">{etiqueta(mat)}</span>
                  {mat.profesion && <span className="text-gray-500">· {mat.profesion}</span>}
                  <button
                    type="button"
                    onClick={() => usar(mat)}
                    disabled={guardando !== null}
                    className="rounded border border-[#378ADD] px-2 py-0.5 font-medium text-[#378ADD] hover:bg-[#378ADD]/10 disabled:opacity-50"
                  >
                    {guardando === clave(mat) ? "Consultando REFEPS…" : "Usar esta"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {!pendiente && validada && (
        <>
          <p className="text-sm font-medium text-gray-900">Cambiar la matrícula</p>
          <p className="mt-1">
            En la ficha figura {etiquetaMatricula(m)}
            {laDeLaFichaHabilitada ? "." : (
              <>
                , que <strong className="text-[#D85A30]">no figuraba habilitada en la última consulta a REFEPS</strong>.
              </>
            )}{" "}
            REFEPS le tiene habilitadas también estas; si atiende con otra, elegila:
          </p>
          <ul className="mt-2 space-y-1.5">
            {candidatas.map((mat) => (
              <li key={clave(mat)} className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-gray-900">{etiqueta(mat)}</span>
                {mat.profesion && <span className="text-gray-500">· {mat.profesion}</span>}
                <button
                  type="button"
                  onClick={() => usar(mat)}
                  disabled={guardando !== null}
                  className="rounded border border-[#378ADD] px-2 py-0.5 font-medium text-[#378ADD] hover:bg-[#378ADD]/10 disabled:opacity-50"
                >
                  {guardando === clave(mat) ? "Consultando REFEPS…" : "Usar esta"}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {confirmar && (
        <div className="mt-2 rounded-lg border border-[#D85A30]/40 bg-white p-2">
          {!pendiente && validada ? (
            <p>
              <strong>{etiqueta(confirmar)}</strong> pasa a ser su matrícula: es la que figura en su perfil y en los
              documentos que firme desde ahora. Su estado no cambia y los documentos ya firmados tampoco.
            </p>
          ) : (
          <p>
            <strong>{etiqueta(confirmar)}</strong> queda como su matrícula y la identidad se valida en el momento:
            después solo se puede cambiar por otra de las que REFEPS le tenga habilitadas.
            {m.verificado && (
              <>
                {" "}
                Además, como está <strong>aprobado</strong>, vuelve a «pendiente»: si REFEPS y la biometría cierran,
                se aprueba solo en el momento; si no, sale de la clínica hasta que lo apruebes de nuevo.
              </>
            )}
          </p>
          )}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => usar(confirmar, true)}
              className="rounded border border-[#378ADD] px-2 py-0.5 font-medium text-[#378ADD] hover:bg-[#378ADD]/10"
            >
              Sí, es esta
            </button>
            <button
              type="button"
              onClick={() => setConfirmar(null)}
              className="rounded border border-gray-300 px-2 py-0.5 text-gray-600 hover:bg-gray-50"
            >
              Dejarla como está
            </button>
          </div>
        </div>
      )}
      {resultado && <p className="mt-2 text-gray-800">{resultado}</p>}
      {error && <p className="mt-2 text-[#E24B4A]">{error}</p>}
    </div>
  );
}

function MedicoDetalle({
  medico: m,
  categoria,
  onImpersonate,
  onContactoActualizado,
  onMatriculaCorregida,
  onRefepsActualizado,
}: {
  medico: Medico;
  categoria: string;
  onImpersonate: () => void;
  onContactoActualizado?: (id: string, celular: string | null, telefono: string | null) => void;
  onMatriculaCorregida?: (id: string, campos: Partial<Medico>) => void;
  onRefepsActualizado?: (validado: boolean, data: Record<string, unknown> | null, jurisdicciones?: string[]) => void;
}) {
  const cruceDeMatriculaPendiente = hayCruceDeMatriculaPendiente(m);
  const [validando, setValidando] = useState(false);
  const [refepsResult, setRefepsResult] = useState<Record<string, unknown> | null>(m.refeps_data);
  const [refepsValidado, setRefepsValidado] = useState(m.refeps_validado);
  const [refepsError, setRefepsError] = useState<string | null>(null);
  // Si la ficha cambia afuera (por ejemplo, «Usar esta» acaba de validar), se refleja acá.
  useEffect(() => {
    setRefepsResult(m.refeps_data);
    setRefepsValidado(m.refeps_validado);
  }, [m.refeps_data, m.refeps_validado]);

  async function handleValidarRefeps() {
    setValidando(true);
    setRefepsError(null);
    try {
      const res = await fetch("/api/admin/medicos/refeps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ medicoId: m.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRefepsError(data.error || "Error desconocido");
        return;
      }
      setRefepsResult(data.resultado);
      setRefepsValidado(data.refeps_validado);
      onRefepsActualizado?.(!!data.refeps_validado, data.resultado ?? null, derivarJurisdicciones(data.resultado?.matriculas, profesionDe(m.profesion)).jurisdicciones);
    } catch {
      setRefepsError("Error de conexión");
    } finally {
      setValidando(false);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rd = refepsResult as any;
  const matriculasRefeps = rd?.matriculas as Array<{
    numero: string;
    tipo: string;
    entidad_certificante: string;
    habilitada?: boolean;
    profesion?: string;
  }> | undefined;

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Información personal</p>
        <div className="mt-3 space-y-2 text-sm">
          <Field label="Nombre" value={m.nombre_completo} />
          <Field label="Email" value={m.email} />
          <Field label="DNI" value={m.dni} />
          <Field label="CUIT" value={m.cuit} />
          <Field label="Domicilio" value={m.domicilio} />
        </div>
      </div>
      <BloqueContacto medico={m} onGuardado={onContactoActualizado} />
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Matrícula</p>
        <div className="mt-3 space-y-2 text-sm">
          <Field label="Profesión" value={nombreProfesionTabla(m)} />
          <Field label="Tipo" value={m.tipo_matricula} />
          <Field label="Número" value={m.numero_matricula} />
          <Field label="Provincia" value={m.provincia_matricula} />
          <Field label="Especialidad" value={m.especialidad} />
          <Field label="Categoría" value={categoria} />
        </div>
        <BloqueElegirMatricula medico={m} onCorregida={onMatriculaCorregida} />
      </div>

      {/* REFEPS Validation */}
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Validación REFEPS</p>
        <div className="mt-3">
          {refepsValidado ? (
            <div
              className={
                cruceDeMatriculaPendiente
                  ? "rounded-lg border border-[#BA7517]/40 bg-[#BA7517]/5 p-3"
                  : "rounded-lg border border-green-200 bg-green-50 p-3"
              }
            >
              <div className={`flex items-center gap-2 text-sm font-medium ${cruceDeMatriculaPendiente ? "text-[#BA7517]" : "text-green-800"}`}>
                {cruceDeMatriculaPendiente ? <ShieldAlert size={16} /> : <ShieldCheck size={16} />}
                {/* Con el cruce pendiente, lo verificado es la persona, no la matrícula declarada. */}
                {cruceDeMatriculaPendiente ? "DNI verificado en REFEPS — la matrícula declarada todavía no coincide" : "Matrícula verificada en REFEPS"}
              </div>
              {matriculasRefeps && matriculasRefeps.length > 0 && (
                <div className="mt-2 space-y-1">
                  {matriculasRefeps.map((mat, i) => (
                    <p key={i} className="text-xs text-green-700">
                      {mat.habilitada ? "✓" : "✗"} Matrícula {mat.numero} — {mat.tipo}
                      {mat.entidad_certificante ? ` (${mat.entidad_certificante})` : ""}
                      {mat.profesion ? ` · ${mat.profesion}` : ""}
                    </p>
                  ))}
                </div>
              )}
              {m.refeps_validado_at && (
                <p className="mt-2 text-xs text-green-600">
                  Validado: {new Date(m.refeps_validado_at).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                </p>
              )}
            </div>
          ) : refepsResult && !refepsValidado ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
              <div className="flex items-center gap-2 text-sm font-medium text-amber-800">
                <ShieldAlert size={16} />
                No encontrado en REFEPS
              </div>
              <p className="mt-1 text-xs text-amber-700">
                {rd?.error === "REGISTRO_NO_ENCONTRADO"
                  ? "El DNI no tiene matrícula registrada en REFEPS"
                  : rd?.error || "Error en la validación"}
              </p>
            </div>
          ) : null}

          {refepsError && (
            <p className="mt-2 text-xs text-red-600">{refepsError}</p>
          )}

          <button
            onClick={handleValidarRefeps}
            disabled={validando || !m.dni}
            className="mt-3 inline-flex items-center gap-2 rounded-lg border border-[#378ADD] px-4 py-2 text-sm font-medium text-[#378ADD] transition hover:bg-blue-50 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {validando ? (
              <><Loader2 size={16} className="animate-spin" /> Validando...</>
            ) : (
              <><ShieldCheck size={16} /> {refepsValidado ? "Re-validar REFEPS" : "Validar REFEPS"}</>
            )}
          </button>
          {!m.dni && (
            <p className="mt-1 text-xs text-gray-400">El médico no tiene DNI cargado</p>
          )}
        </div>
      </div>

      {/* Cobros: ¿la cuenta de Mercado Pago sirve para cobrarle a un paciente
          argentino? Tres estados posibles, sin ambigüedad — argentina, de otro
          país, o todavía sin verificar (cuenta vieja que el cron aún no miró). */}
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Cobros (Mercado Pago)</p>
        <div className="mt-3">
          {m.mpVencido ? (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3">
              <div className="flex items-center gap-2 text-sm font-medium text-red-800">
                <ShieldAlert size={16} /> Permiso de cobro vencido — no puede cobrar
              </div>
              <p className="mt-1 text-xs text-red-700">
                La cuenta está conectada, pero el permiso que Mercado Pago nos dio para cobrar en su
                nombre venció
                {m.mpExpiraAt ? ` el ${new Date(m.mpExpiraAt).toLocaleDateString("es-AR")}` : ""}. Mientras
                siga así puede figurar disponible y aceptar consultas, y el pago le va a fallar al paciente
                al final del flujo. Hay que pedirle que reconecte Mercado Pago desde su perfil.
              </p>
            </div>
          ) : !m.mpConectado ? (
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
              <div className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <CreditCard size={16} /> Sin cuenta conectada
              </div>
              <p className="mt-1 text-xs text-gray-600">No puede recibir pagos hasta que conecte su cuenta.</p>
            </div>
          ) : esSiteArgentino(m.mpSiteId) ? (
            <div className="rounded-lg border border-green-200 bg-green-50 p-3">
              <div className="flex items-center gap-2 text-sm font-medium text-green-800">
                <CheckCircle size={16} /> Cuenta de Argentina
              </div>
              <p className="mt-1 text-xs text-green-700">
                Cobra en pesos, como corresponde.
                {m.mpSiteVerificadoAt
                  ? ` Verificado el ${new Date(m.mpSiteVerificadoAt).toLocaleDateString("es-AR")}.`
                  : ""}
              </p>
            </div>
          ) : m.mpSiteId ? (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3">
              <div className="flex items-center gap-2 text-sm font-medium text-red-800">
                <ShieldAlert size={16} /> Cuenta de {paisDeSite(m.mpSiteId)} — no puede cobrar
              </div>
              <p className="mt-1 text-xs text-red-700">
                La cuenta conectada es de {paisDeSite(m.mpSiteId)} (sitio {m.mpSiteId}): los pagos se generan
                en esa moneda y ningún paciente argentino puede pagarle. Hay que pedirle que conecte una
                cuenta de Mercado Pago de Argentina.
              </p>
            </div>
          ) : (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
              <div className="flex items-center gap-2 text-sm font-medium text-amber-800">
                <Clock size={16} /> País de la cuenta sin verificar
              </div>
              <p className="mt-1 text-xs text-amber-700">
                Cuenta conectada antes del chequeo automático. El control diario la va a verificar sola.
              </p>
            </div>
          )}
        </div>
      </div>

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Estado</p>
        <div className="mt-3 space-y-2 text-sm">
          <div><span className="text-gray-400">Estado:</span> <StatusBadge status={m.estado_registro} /></div>
          <Field label="Disponible" value={m.disponible ? "Sí" : "No"} />
          <Field label="Verificado por" value={m.verificado_por} />
          <Field label="Verificado el" value={m.verificado_at ? new Date(m.verificado_at).toLocaleDateString("es-AR") : null} />
          <Field label="Registro" value={new Date(m.created_at).toLocaleDateString("es-AR")} />
        </div>
      </div>
      {m.notas_admin && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Notas admin</p>
          <p className="mt-2 rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-600">{m.notas_admin}</p>
        </div>
      )}
      {m.foto_credencial_url && (
        <a
          href={`/api/admin/credencial?path=${encodeURIComponent(m.foto_credencial_url!)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600 transition hover:bg-gray-50"
        >
          <FileText size={16} /> Ver credencial
        </a>
      )}

      <div className="border-t border-gray-100 pt-4">
        <button
          onClick={onImpersonate}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#378ADD] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#2d75c4] active:scale-[0.97]"
        >
          <LogIn size={16} /> Ingresar como este médico
        </button>
        <p className="mt-2 text-center text-xs text-gray-400">
          Se abre en nueva pestaña. Tu sesión admin se mantiene.
        </p>
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <p>
      <span className="text-gray-400">{label}:</span>{" "}
      <span className="text-gray-700">{value || "—"}</span>
    </p>
  );
}
