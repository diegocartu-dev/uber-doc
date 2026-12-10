"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { esErrorCuentaBloqueada, MENSAJE_CUENTA_BLOQUEADA } from "@/lib/pacientes/dni-de-profesional";
import { Stethoscope } from "lucide-react";

/**
 * A dónde volver después del login (06/10/2026): el middleware deja `?volver=`
 * con la página que pidió quien llegó sin sesión (por ejemplo, la sala de espera
 * desde el link del WhatsApp). Solo rutas internas: nada de otro dominio.
 */
function volverSeguro(): string | null {
  if (typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get("volver");
  return v && v.startsWith("/") && !v.startsWith("//") && !v.includes("://") && !v.includes("\\") ? v : null;
}
function destinoDespuesDelLogin(): string {
  return volverSeguro() ?? "/dashboard";
}
import LoadingButton from "@/components/ui/LoadingButton";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingGoogle, setLoadingGoogle] = useState(false);
  const [emailNoConfirmado, setEmailNoConfirmado] = useState(false);
  const [reenviando, setReenviando] = useState(false);
  const [reenviado, setReenviado] = useState(false);

  // Una cuenta bloqueada que intentó entrar con Google vuelve acá con
  // ?motivo=bloqueada (lo pone /auth/callback).
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("motivo") === "bloqueada") setError(MENSAJE_CUENTA_BLOQUEADA);
  }, []);

  async function handleGoogle() {
    setLoadingGoogle(true);
    setError(null);
    const supabase = createClient();
    const origin = window.location.origin;
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${origin}/auth/callback${volverSeguro() ? `?next=${encodeURIComponent(volverSeguro()!)}` : ""}` },
    });
    if (error) {
      setError(esErrorCuentaBloqueada(error) ? MENSAJE_CUENTA_BLOQUEADA : error.message);
      setLoadingGoogle(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setEmailNoConfirmado(false);
    setReenviado(false);

    const supabase = createClient();
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      // Errores de GoTrue en castellano claro (observación Roberto 15/07). El
      // "Email not confirmed" además ofrece reenviar la confirmación — antes era
      // un dead-end en inglés para el que nunca tocó el link del mail.
      if (/email not confirmed/i.test(error.message)) {
        setEmailNoConfirmado(true);
        setError("Tu cuenta todavía no está confirmada. Buscá el mail de Docto en tu bandeja (incluí Spam) y tocá el link, o pedí uno nuevo.");
      } else if (esErrorCuentaBloqueada(error)) {
        setError(MENSAJE_CUENTA_BLOQUEADA);
      } else if (/invalid login credentials/i.test(error.message)) {
        setError("Email o contraseña incorrectos. Revisalos e intentá de nuevo.");
      } else {
        setError(esErrorCuentaBloqueada(error) ? MENSAJE_CUENTA_BLOQUEADA : error.message);
      }
      setLoading(false);
      return;
    }

    window.location.href = destinoDespuesDelLogin();
  }

  async function handleReenviarConfirmacion() {
    setReenviando(true);
    try {
      const supabase = createClient();
      // El cliente de Supabase NO lanza excepciones: devuelve { error }. Sin este
      // chequeo, un 429 del rate limit mostraba "te lo reenviamos" sin enviar
      // nada — éxito falso (gate Roberto #276).
      const { error: resendError } = await supabase.auth.resend({
        type: "signup",
        email: email.trim().toLowerCase(),
      });
      if (resendError) {
        setError(
          /after \d+ seconds|security purposes|rate limit/i.test(resendError.message)
            ? "Ya te enviamos un mail hace instantes. Esperá un minuto antes de pedir otro."
            : "No pudimos reenviar el mail. Intentá de nuevo en unos minutos."
        );
        return; // emailNoConfirmado queda true → el botón sigue disponible
      }
      setReenviado(true);
      setEmailNoConfirmado(false);
      setError(null);
    } finally {
      setReenviando(false);
    }
  }

  const inputClass =
    "mt-1 block w-full rounded-[var(--radius-md)] border px-3 text-[15px] shadow-sm focus:outline-none"
  const inputStyle: React.CSSProperties = {
    height: 44,
    borderColor: "var(--color-border-strong)",
    color: "var(--color-text-primary)",
  };

  return (
    <div className="flex min-h-full flex-1 flex-col items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <Link href="/" className="mb-8 flex items-center justify-center gap-2">
          <Stethoscope size={28} strokeWidth={2} color="var(--color-brand)" />
          <span className="text-2xl font-bold" style={{ color: "var(--color-text-primary)" }}>docto</span>
        </Link>

        <h2 className="text-center text-xl font-semibold" style={{ color: "var(--color-text-primary)" }}>
          Ingresá a tu cuenta
        </h2>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-[var(--radius-md)] p-3 text-sm"
            style={{ backgroundColor: "var(--color-danger-soft)", color: "var(--color-danger)" }}
          >
            {error}
            {emailNoConfirmado && (
              <button
                type="button"
                onClick={handleReenviarConfirmacion}
                disabled={reenviando}
                className="mt-2 block font-medium underline disabled:opacity-50"
                style={{ color: "var(--color-danger)" }}
              >
                {reenviando ? "Reenviando…" : "Reenviar mail de confirmación"}
              </button>
            )}
          </div>
        )}
        {reenviado && (
          <div
            role="alert"
            className="mt-4 rounded-[var(--radius-md)] p-3 text-sm"
            style={{ backgroundColor: "var(--color-success-soft)", color: "var(--color-success)" }}
          >
            Te reenviamos el mail de confirmación a <strong>{email}</strong>. Revisá tu bandeja
            (incluí Spam) y tocá el link para entrar.
          </div>
        )}

        {/* Google OAuth */}
        <div className="mt-8">
          <LoadingButton
            type="button"
            isLoading={loadingGoogle}
            onClick={handleGoogle}
            className="flex w-full items-center justify-center gap-2.5 rounded-[var(--radius-md)] border text-sm font-medium shadow-sm active:scale-[0.97] transition-all duration-100 disabled:opacity-50"
            style={{ height: 44, backgroundColor: "#fff", borderColor: "#d1d5db", color: "var(--color-text-primary)" }}
          >
            <svg width="18" height="18" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M47.532 24.552c0-1.636-.132-3.196-.378-4.688H24.48v9.02h12.992c-.572 2.996-2.26 5.536-4.8 7.236v5.996h7.764c4.548-4.196 7.096-10.376 7.096-17.564z" fill="#4285F4"/>
              <path d="M24.48 48c6.48 0 11.924-2.148 15.9-5.82l-7.764-5.996c-2.148 1.436-4.896 2.284-8.136 2.284-6.256 0-11.552-4.228-13.44-9.908H2.964v6.192C6.924 42.98 15.132 48 24.48 48z" fill="#34A853"/>
              <path d="M11.04 28.56A14.45 14.45 0 0 1 10.2 24c0-1.588.272-3.128.84-4.56v-6.192H2.964A23.964 23.964 0 0 0 .48 24c0 3.876.924 7.548 2.484 10.752l8.076-6.192z" fill="#FBBC05"/>
              <path d="M24.48 9.532c3.528 0 6.692 1.212 9.18 3.588l6.876-6.876C36.396 2.388 30.956 0 24.48 0 15.132 0 6.924 5.02 2.964 13.248l8.076 6.192c1.888-5.68 7.184-9.908 13.44-9.908z" fill="#EA4335"/>
            </svg>
            Continuar con Google
          </LoadingButton>
        </div>

        {/* Separador */}
        <div className="relative my-6 flex items-center">
          <div className="flex-1 border-t" style={{ borderColor: "var(--color-border-default)" }} />
          <span className="mx-3 text-xs" style={{ color: "var(--color-text-tertiary)" }}>o</span>
          <div className="flex-1 border-t" style={{ borderColor: "var(--color-border-default)" }} />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="email" className="block text-[13px] font-medium" style={{ color: "var(--color-text-secondary)" }}>
              Email
            </label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={inputClass}
              style={inputStyle}
              placeholder="tu@email.com"
              onFocus={(e) => { e.currentTarget.style.borderColor = "var(--color-primary)"; e.currentTarget.style.boxShadow = "var(--shadow-focus)"; }}
              onBlur={(e) => { e.currentTarget.style.borderColor = "var(--color-border-strong)"; e.currentTarget.style.boxShadow = "none"; }}
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-[13px] font-medium" style={{ color: "var(--color-text-secondary)" }}>
              Contraseña
            </label>
            <input
              id="password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
              style={inputStyle}
              onFocus={(e) => { e.currentTarget.style.borderColor = "var(--color-primary)"; e.currentTarget.style.boxShadow = "var(--shadow-focus)"; }}
              onBlur={(e) => { e.currentTarget.style.borderColor = "var(--color-border-strong)"; e.currentTarget.style.boxShadow = "none"; }}
            />
            <div className="mt-0.5 text-right">
              <Link href="/auth/recuperar" className="inline-block py-2 text-[13px] font-medium" style={{ color: "var(--color-text-link)" }}>
                ¿Olvidaste tu contraseña?
              </Link>
            </div>
          </div>

          <LoadingButton
            type="submit"
            isLoading={loading}
            className="w-full rounded-[var(--radius-md)] text-sm font-semibold text-white shadow-sm disabled:opacity-50 active:scale-[0.97] transition-all duration-100"
            style={{ height: 44, backgroundColor: "var(--color-primary)" }}
          >
            Ingresar
          </LoadingButton>
        </form>

        <p className="mt-6 text-center text-sm" style={{ color: "var(--color-text-tertiary)" }}>
          ¿No tenés cuenta?{" "}
          <Link href="/auth/register" className="font-medium" style={{ color: "var(--color-text-link)" }}>
            Creá una acá
          </Link>
        </p>
        {/* Email soporte removido durante beta cerrada — ver REVERTIR_PRE_LAUNCH.md */}
      </div>
    </div>
  );
}
