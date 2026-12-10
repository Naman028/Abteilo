import { FormEvent, useEffect, useState } from "react";
import { ApiError, api } from "../api";
import { RecoveryCodeList } from "../components/TwoStep";
import type { Me } from "../types";

type Step = { mfa: "verify" | "setup"; challenge: string };
type Setup = { secret: string; otpauth_uri: string };

// Reasons the company sign-in came back without a session (codes from /api/auth/oidc/callback).
const SIGNIN_ERRORS: Record<string, string> = {
  NOT_A_MEMBER: "This account is not a member of Abteilo yet. Ask your company owner to invite your work e-mail.",
  ALREADY_LINKED: "Your Abteilo account is linked to a different company account. Ask an administrator.",
  PROVIDER_REFUSED: "The company sign-in was cancelled or refused.",
  STATE_MISMATCH: "This sign-in expired or was started in another window. Please try again.",
  EXPIRED: "This sign-in expired. Please try again.",
  BUSY: "Too many sign-ins are in progress right now. Please try again in a few minutes.",
};

export default function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<Step | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<{ me: Me; recovery_codes: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [provider, setProvider] = useState<string | null>(null);

  useEffect(() => {
    api.get<{ company_sign_in: boolean; label: string }>("/api/auth/providers")
      .then((p) => setProvider(p.company_sign_in ? p.label : null)).catch(() => setProvider(null));
    const failed = new URLSearchParams(window.location.search).get("signin_error");
    if (failed) {
      setError(SIGNIN_ERRORS[failed] ?? "The company sign-in could not be completed. Try again or use your password.");
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      // A wrong password or code is a 4xx with its own message; anything else means the server could not be reached.
      setError(err instanceof ApiError && err.status < 500 ? err.message
        : "Cannot reach the Abteilo server. Check that it is running, then try again.");
    } finally {
      setBusy(false);
    }
  };

  const signIn = (e: FormEvent) => {
    e.preventDefault();
    return attempt(async () => {
      const r = await api.post<Me | Step>("/api/auth/login", { email, password });
      if (!("mfa" in r)) return onLogin(r);
      setPassword("");
      setStep(r);
      if (r.mfa === "setup") setSetup(await api.post<Setup>("/api/auth/mfa/setup", { challenge: r.challenge }));
    });
  };

  const sendCode = (e: FormEvent) => {
    e.preventDefault();
    return attempt(async () => {
      if (step?.mfa === "verify") return onLogin(await api.post<Me>("/api/auth/mfa", { challenge: step.challenge, code }));
      setCodes(await api.post<{ me: Me; recovery_codes: string[] }>("/api/auth/mfa/setup/confirm", { challenge: step!.challenge, code }));
    });
  };

  const restart = () => { setStep(null); setSetup(null); setCode(""); setError(null); };

  return (
    <div className="login-wrap">
      <div className="login-copy">
        <div className="brand"><span className="brand-mark" aria-hidden="true">a</span>abteilo</div>
        <h1 className="display">Connected work.<br />A calmer interface.</h1>
        <p className="lede">Priorities, decisions and answers with their sources, in one place. Every answer uses only the
          company data you may open, and every decision stays with the person who holds the authority.</p>
      </div>
      {codes ? (
        <div className="card login form">
          <h2>Two-step sign-in is on</h2>
          <RecoveryCodeList codes={codes.recovery_codes} />
          <button className="primary" onClick={() => onLogin(codes.me)}>I saved them, continue</button>
        </div>
      ) : step ? (
        <form className="card login form" onSubmit={sendCode}>
          <h2>{step.mfa === "verify" ? "Enter your code" : "Set up two-step sign-in"}</h2>
          {step.mfa === "verify" ? (
            <p className="sub">Open your authenticator app and enter the 6-digit code for Abteilo. Lost your phone? Enter one
              of your recovery codes instead.</p>
          ) : (
            <>
              <p className="sub">Your company requires a code from an authenticator app (for example Microsoft or Google
                Authenticator) after your password.</p>
              {setup && (
                <p>In the app, add an account with this key: <code className="mono">{setup.secret.match(/.{1,4}/g)?.join(" ")}</code>
                  <br /><a href={setup.otpauth_uri}>Open in an authenticator app on this device</a></p>
              )}
            </>
          )}
          <label>
            {step.mfa === "verify" ? "Code" : "Code from the app"}
            <input inputMode={step.mfa === "verify" ? "text" : "numeric"} autoComplete="one-time-code" value={code}
                   onChange={(e) => setCode(e.target.value)} required minLength={6} maxLength={20} autoFocus />
          </label>
          {error && <div className="error">{error}</div>}
          <button className="primary" disabled={busy}>{busy ? "Checking…" : step.mfa === "verify" ? "Sign in" : "Turn on and sign in"}</button>
          <button type="button" onClick={restart}>Start over</button>
        </form>
      ) : (
        <form className="card login form" onSubmit={signIn}>
          <h2>Sign in</h2>
          <p className="sub">The department-aware AI workspace for your company.</p>
          {provider && (
            <>
              <a className="btn primary-link" href="/api/auth/oidc/start" style={{ justifyContent: "center" }}>Sign in with {provider}</a>
              <p className="sub" style={{ textAlign: "center", margin: 0 }}>or with your Abteilo password</p>
            </>
          )}
          <label>
            Work email
            <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <label>
            Password
            <input type="password" autoComplete="current-password" value={password}
                   onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {error && <div className="error">{error}</div>}
          <button className={provider ? undefined : "primary"} disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
          <p className="sub" style={{ fontSize: "0.8rem" }}>
            Forgot your password? Ask your company owner or an administrator to set a new one for you.
          </p>
          <p className="sub" style={{ fontSize: "0.8rem" }}>
            Only a strictly necessary session cookie is used. No tracking.
          </p>
        </form>
      )}
    </div>
  );
}
