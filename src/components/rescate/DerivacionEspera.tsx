"use client";

// Derivación de un pedido sin respuesta (D3, Diego 05/10; construida el 10/12).
// Ver src/lib/consultas/derivacion.ts.
//
// A los 4 minutos sin respuesta, la sala muestra otros profesionales de la misma
// atención que pueden atender ahora. El paciente elige y CONFIRMA (diálogo
// inline, nunca window.confirm): recién ahí se cancela su pedido sin cargo y se
// crea el nuevo con lo que ya escribió (`cambiarDeProfesional`). Si no elige,
// sigue esperando como siempre. Si no hay a quién ofrecer, el bloque no existe.

import { useEffect, useRef, useState } from "react";
import { formatNombreMedico } from "@/lib/utils/texto";
import { derivarPedido } from "@/app/clinica/actions";
import { msHastaDerivar } from "@/lib/consultas/derivacion";

type Card = {
  medicoId: string; nombre: string; titulo: string | null; especialidad: string;
  precio: number | null; duracionMin: number;
};

// Se vuelve a preguntar cada tanto: alguien puede prenderse y alguien de la
// lista puede apagarse. El pedido vence a los 10 min y ahí la sala cambia sola.
// Al confirmar, el servidor vuelve a verificar todo antes de cancelar nada.
const REPREGUNTA_MS = 90_000;

const precioAR = (v: number | null) =>
  v == null ? null : new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 }).format(v);

export default function DerivacionEspera({
  consultaId,
  createdAt,
  nombreMedico,
}: {
  consultaId: string;
  createdAt: string;
  nombreMedico: string;
}) {
  const [cards, setCards] = useState<Card[]>([]);
  const [elegida, setElegida] = useState<Card | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const elegidaRef = useRef<Card | null>(null);
  elegidaRef.current = elegida;

  useEffect(() => {
    let vivo = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const preguntar = async () => {
      try {
        const r = await fetch(`/api/rescate/alternativas?consultaId=${consultaId}`, { credentials: "include" });
        const d = r.ok ? await r.json() : null;
        const lista: Card[] = d?.derivacion ? d.alternativas?.ciAhora ?? [] : [];
        // Con una confirmación abierta no se le mueve la lista al paciente.
        if (vivo && !elegidaRef.current) setCards(lista);
      } catch {
        // Sin red: se reintenta en la próxima vuelta.
      }
      if (vivo) timer = setTimeout(preguntar, REPREGUNTA_MS);
    };
    // Unos segundos de margen sobre el reloj del navegador: decide el servidor.
    timer = setTimeout(preguntar, msHastaDerivar(createdAt, Date.now()) + 3_000);
    return () => { vivo = false; if (timer) clearTimeout(timer); };
  }, [consultaId, createdAt]);

  if (cards.length === 0) return null;

  async function confirmar(card: Card) {
    setEnviando(true);
    setError(null);
    try {
      const r = await derivarPedido(consultaId, card.medicoId);
      // Si salió bien, la acción redirige a la sala nueva y no vuelve acá.
      if (r && "error" in r && r.error) setError(r.error);
      else if (r && "encuentroPagado" in r && r.encuentroPagado) window.location.href = r.encuentroPagado.href;
      else if (r && "cambioDeProfesional" in r && r.cambioDeProfesional) window.location.href = r.cambioDeProfesional.href;
    } catch (e) {
      // El redirect de Next viaja como excepción: no es un error.
      if (e && typeof e === "object" && "digest" in e && String((e as { digest?: unknown }).digest).startsWith("NEXT_REDIRECT")) throw e;
      setError("No se pudo hacer el cambio. Probá de nuevo en un momento.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="mt-6 rounded-xl border border-[#378ADD]/30 bg-[#378ADD]/5 p-4 text-left">
      <p className="text-sm font-semibold text-gray-900">{nombreMedico} todavía no respondió</p>
      <p className="mt-1 text-[13px] text-gray-600">
        Estos profesionales pueden atenderte ahora. Si elegís uno, cancelamos tu pedido a {nombreMedico} sin cargo.
      </p>

      {cards.map((c) => {
        const nombre = formatNombreMedico(c.nombre, c.titulo);
        const abierta = elegida?.medicoId === c.medicoId;
        return (
          <div key={c.medicoId} className="mt-3 rounded-xl border border-gray-200 bg-white p-3">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="truncate text-sm font-semibold text-gray-900">{nombre}</p>
                  {/* Verde SOLO como indicador de estado (design system) */}
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: "#1D9E75" }} />
                </div>
                <p className="truncate text-[13px] text-gray-500">
                  {c.especialidad} · Disponible ahora
                  {precioAR(c.precio) ? ` · ${precioAR(c.precio)} · ${c.duracionMin} min` : ""}
                </p>
              </div>
              {!abierta && (
                <button
                  onClick={() => { setElegida(c); setError(null); }}
                  className="shrink-0 rounded-lg bg-[#378ADD] px-4 py-2 text-[13px] font-semibold text-white active:scale-[0.97] transition-all duration-100"
                >
                  Elegir
                </button>
              )}
            </div>

            {abierta && (
              <div className="mt-3 border-t border-gray-100 pt-3">
                <p className="text-sm text-gray-800">
                  ¿Cancelamos tu pedido a {nombreMedico} y le pedimos la consulta a {nombre}? No se te cobra nada hasta que {nombre} acepte y pagues.
                </p>
                <div className="mt-3 flex gap-3">
                  <button
                    onClick={() => setElegida(null)}
                    disabled={enviando}
                    className="flex-1 rounded-xl border border-gray-300 px-4 py-2.5 text-sm font-semibold text-gray-700 active:scale-[0.97] transition-all duration-100"
                  >
                    Seguir esperando
                  </button>
                  <button
                    onClick={() => confirmar(c)}
                    disabled={enviando}
                    className="flex-1 rounded-xl bg-[#378ADD] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60 active:scale-[0.97] transition-all duration-100"
                  >
                    {enviando ? "Pidiendo…" : `Sí, pedirle a ${nombre}`}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {error && <p className="mt-3 text-[13px] text-[#E24B4A]">{error}</p>}
    </div>
  );
}
