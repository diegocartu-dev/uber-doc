"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Stethoscope, ShieldCheck, Check, RefreshCw, Clock } from "lucide-react";
import PasosDidit from "@/components/identidad/PasosDidit";
import ConsentimientoIdentidad from "@/components/identidad/ConsentimientoIdentidad";
import CtaSticky from "@/components/identidad/CtaSticky";
import { pasoIdentidad } from "@/lib/medicos/estado-identidad";

// ─── Design system ─────────────────────────────────────────────────────────
const AZUL = "#378ADD";
const NARANJA = "#D85A30";
const VERDE = "#1D9E75";

type Fase = "intro" | "completo" | "rechazada";

// REGLA DE ORO (spec 14/07): ninguna pantalla del registro espera a un proveedor
// externo. Volver del escaneo = registro completo, AL INSTANTE, sin spinner. El
// resultado fino de Didit viaja por atrás al panel del admin.
function faseInicial(diditStatus: string | null, yaHabilitado: boolean, recienVolvio: boolean, revisionDeDocto: boolean, documentoNoCoincide: boolean): Fase {
  if (yaHabilitado) return "completo";
  if (recienVolvio) return "completo"; // acaba de volver del escaneo → completo
  // Lo que Didit no aprobó solo (rechazo, revisión, duda) se hace de nuevo
  // (16/11/2026, lib/medicos/estado-identidad.ts): antes el "In Review" real de
  // Didit mostraba «registro completo» y no había cómo repetirla.
  const paso = pasoIdentidad({ habilitada: false, diditStatus, revisionDeDocto, documentoNoCoincide });
  if (paso === "repetir") return "rechazada";
  if (paso === "procesando" || paso === "cruce_en_revision") return "completo";
  const s = diditStatus ?? "Not Started";
  if (s === "In Progress") return "completo";
  if (s === "Expired" || s === "Abandoned") return "rechazada";
  return "intro";
}

interface Props {
  diditStatus: string | null;
  yaHabilitado: boolean;
  recienVolvio: boolean;
  /** El "In Review" lo puso Docto (identidad aprobada, cruce sin cerrar), no Didit. */
  revisionDeDocto: boolean;
  /** La hizo con un documento que no es el DNI de su ficha: la repite con su DNI (30/11). */
  documentoNoCoincide?: boolean;
}

// Respec Sofía 20/07: la pantalla anterior ponía la burocracia antes que la
// acción (pared legal de 200px, checkbox perdido, CTA al 60% de opacidad abajo
// del fold) — las 2 primeras médicas reales que llegaron acá abandonaron sin
// crear sesión. Ahora: acción visible desde el primer paint (CTA sólido sticky),
// legal compacto expandible, y preparación explícita para los 2 pasos de Didit.
// Criterio de aceptación: en un iPhone SE se ve título + pasos + consentimiento
// con su casilla + CTA sin scrollear.
export default function RegistroIdentidad({ diditStatus, yaHabilitado, recienVolvio, revisionDeDocto, documentoNoCoincide = false }: Props) {
  const [fase, setFase] = useState<Fase>(() => faseInicial(diditStatus, yaHabilitado, recienVolvio, revisionDeDocto, documentoNoCoincide));
  const [aceptado, setAceptado] = useState(false);
  const [guardActiva, setGuardActiva] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const consentRef = useRef<HTMLDivElement>(null);

  // Reintentos (rechazada) van DIRECTO sin re-consentir, amparados en la
  // aceptación registrada (dictamen Carolina 20/07 — el consentimiento cubre la
  // finalidad, no cada intento). Si el servidor no encuentra aceptación previa
  // (consentimiento_requerido, caso borde), se cae al flujo con checkbox.
  async function iniciarVerificacion(conConsentimiento: boolean) {
    setCargando(true);
    setError(null);
    try {
      const resp = await fetch("/api/didit/crear-sesion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          conConsentimiento
            ? { consentimiento: true, origin: "registro" }
            : { origin: "registro" }
        ),
      });
      const data = await resp.json();
      if (data?.yaValidado) {
        setFase("completo");
        return;
      }
      if (resp.status === 400 && data?.error === "consentimiento_requerido") {
        setFase("intro");
        setCargando(false);
        return;
      }
      if (!resp.ok && typeof data?.mensaje === "string") {
        // Mensaje honesto del server (ej. Didit sin créditos): mostrarlo tal
        // cual en vez del genérico "probá de nuevo" que no ayuda.
        setError(data.mensaje);
        setCargando(false);
        return;
      }
      if (!resp.ok || !data?.url) throw new Error(data?.error ?? "error");
      window.location.href = data.url; // redirect full a Didit (dominio externo)
    } catch {
      setError("No pudimos iniciar la verificación. Probá de nuevo en un momento.");
      setCargando(false);
    }
  }

  // Guard del CTA: el botón NUNCA parece muerto — si falta la casilla, lleva al
  // médico hasta ella (scroll + resaltado) en el momento exacto de intención.
  function onCtaClick() {
    if (!aceptado) {
      setGuardActiva(true);
      consentRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    iniciarVerificacion(true);
  }

  let contenido: React.ReactNode;

  if (fase === "completo") {
    contenido = (
      <div className="text-center">
        <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full" style={{ background: "rgba(29,158,117,0.12)" }}>
          <Check size={30} style={{ color: VERDE }} strokeWidth={2.5} />
        </span>
        <h2 className="text-xl font-semibold text-gray-900">¡Tu registro está completo!</h2>
        <p className="mt-2 text-sm leading-relaxed text-gray-600">
          Recibimos tus datos, tu credencial, tu firma y tu verificación de identidad.
        </p>
        <div className="mt-5 rounded-xl border p-3 text-left" style={{ borderColor: "#e5e7eb" }}>
          {["Datos profesionales", "Credencial recibida", "Firma registrada", "Identidad verificada"].map((t) => (
            <div key={t} className="flex items-center gap-2 py-1">
              <Check size={16} style={{ color: VERDE }} />
              <span className="text-sm text-gray-800">{t}</span>
            </div>
          ))}
        </div>
        {/* Estado PENDIENTE (revisión) = amarillo #BA7517, no naranja (alerta).
            Consistente con PantallaIdentidad. Gate Sofía #269. */}
        <div className="mt-4 rounded-xl px-4 py-3 text-left" style={{ background: "rgba(186,117,23,0.08)" }}>
          <p className="text-sm leading-relaxed" style={{ color: "#BA7517" }}>
            <Clock size={15} className="mr-1 inline align-[-2px]" />
            Ahora Docto revisa tu cuenta. Te avisamos por email cuando esté aprobada.
          </p>
        </div>
        {/* MP opcional en el momento perfecto (Diego 21/07): el registro YA
            está enviado — no hay nada que perder — y el médico sigue en modo
            trámite. 13/20 aprobados nunca conectaron MP en el "segundo viaje"
            post-aprobación; esto captura el momentum sin arriesgar el registro.
            El OAuth de MP no exige estar aprobado (verificado). */}
        <div className="mt-5 rounded-xl p-4 text-left" style={{ border: "1.5px solid #378ADD", background: "rgba(55,138,221,0.05)" }}>
          <p className="text-sm font-semibold text-gray-900">
            ¿Querés dejar todo listo para cobrar?
          </p>
          <p className="mt-1 text-sm leading-relaxed text-gray-600">
            Mientras revisamos tu cuenta, podés conectar tu Mercado Pago: los
            pacientes te pagan ahí directo. Apenas te aprobemos, quedás listo
            para atender.
          </p>
          <a
            href="/api/mp/oauth/start"
            className="mt-3 inline-flex w-full items-center justify-center rounded-lg py-3 text-sm font-semibold text-white transition active:scale-[0.98]"
            style={{ background: AZUL }}
          >
            Conectar Mercado Pago →
          </a>
        </div>
        <Link
          href="/dashboard"
          className="mt-3 inline-flex w-full items-center justify-center rounded-lg py-3 text-sm font-medium"
          style={{ color: "#888780" }}
        >
          Lo hago después — ir a mi panel
        </Link>
      </div>
    );
  } else if (fase === "rechazada") {
    contenido = (
      <div className="text-center">
        <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full" style={{ background: "rgba(216,90,48,0.12)" }}>
          <RefreshCw size={26} style={{ color: NARANJA }} />
        </span>
        <h2 className="text-xl font-semibold text-gray-900">Tenemos que repetir tu verificación</h2>
        <p className="mt-2 text-sm leading-relaxed text-gray-600">
          {documentoNoCoincide
            ? "La verificación que hiciste no corresponde al DNI con el que te registraste. Tiene que hacerse con tu DNI argentino, el mismo número que figura en el registro nacional de profesionales."
            : "La foto del DNI o la selfie no salieron bien. Suele resolverse con buena luz y el documento sin reflejos."}
        </p>
        <button
          onClick={() => iniciarVerificacion(false)}
          disabled={cargando}
          className="mt-6 inline-flex w-full items-center justify-center rounded-lg py-3.5 text-sm font-semibold text-white disabled:opacity-60"
          style={{ background: AZUL }}
        >
          {cargando ? "Conectando con Didit…" : "Repetir verificación"}
        </button>
        {error && <p className="mt-2 text-center text-xs" style={{ color: "#E24B4A" }}>{error}</p>}
      </div>
    );
  } else {
    contenido = (
      <div>
        <span className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full" style={{ background: "rgba(55,138,221,0.1)" }}>
          <ShieldCheck size={22} strokeWidth={1.75} style={{ color: AZUL }} />
        </span>
        <h2 className="text-center text-xl font-semibold text-gray-900">Verificá tu identidad</h2>
        <p className="mt-2 text-center text-sm leading-relaxed text-gray-500">
          Último paso: confirmamos que quien atiende sos realmente vos.
        </p>

        <PasosDidit />

        <ConsentimientoIdentidad
          ref={consentRef}
          aceptado={aceptado}
          onAceptadoChange={(v) => { setAceptado(v); if (v) setGuardActiva(false); }}
          guardActiva={guardActiva}
        />

        <CtaSticky
          label="Verificar mi identidad"
          onClick={onCtaClick}
          cargando={cargando}
          error={error}
          aviso="Al continuar, seguís en Didit, nuestro proveedor de verificación."
          loadingLabel="Conectando con Didit…"
        />
      </div>
    );
  }

  return (
    <div className="min-h-full bg-[#f8f9fa]">
      <nav className="bg-white" style={{ borderBottom: "0.5px solid #e5e7eb" }}>
        <div className="mx-auto flex h-14 max-w-lg items-center gap-2 px-4">
          <Stethoscope size={22} strokeWidth={2} color={AZUL} />
          <span className="text-lg font-bold lowercase text-gray-900">docto</span>
        </div>
      </nav>
      <div className="mx-auto max-w-md px-6 pb-10 pt-6">{contenido}</div>
    </div>
  );
}
