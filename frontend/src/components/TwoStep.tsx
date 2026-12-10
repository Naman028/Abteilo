// Two-step sign-in: recovery codes shown once, and the account page's setup / turn-off / new-codes card.
import { FormEvent, useState } from "react";
import { api } from "../api";
import { useAction, useLoad } from "../hooks";

export function RecoveryCodeList({ codes }: { codes: string[] }) {
  return (
    <div className="notice" role="status">
      <p><strong>Save these recovery codes now.</strong> Each one signs you in once if you lose your phone. They are shown
        only this once.</p>
      <ul className="mono" style={{ columns: 2, margin: "8px 0 0", paddingLeft: 18 }}>
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
    </div>
  );
}

interface Status { enabled: boolean; recovery_codes_left: number; required: boolean }

export function TwoStepCard() {
  const status = useLoad<Status>("/api/me/mfa");
  const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const { busy, error, run } = useAction();
  const s = status.data;
  if (!s) return null;

  const done = (next?: string[]) => { setCode(""); setSetup(null); setCodes(next ?? null); status.reload(); };
  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => api.post<{ recovery_codes: string[] }>("/api/me/mfa/confirm", { code }));
    if (r) done(r.recovery_codes);
  };
  const withCode = (path: string) => async () => {
    // A 204 (turned off) resolves to undefined, like a failure: map success to null so the two stay apart.
    const r = await run(async () => (await api.post<{ recovery_codes?: string[] } | undefined>(path, { code })) ?? null);
    if (r !== undefined) done(r?.recovery_codes);
  };

  return (
    <div className="card form">
      <h2>Two-step sign-in</h2>
      <p>{s.enabled ? <>On. After your password you enter a code from your authenticator app. Recovery codes left:{" "}
        <strong>{s.recovery_codes_left}</strong>.</> : "Off. Add a code from an authenticator app (for example Microsoft or Google Authenticator) after your password, so a stolen password alone cannot sign in."}
        {s.required && " Your company requires it."}</p>
      {codes && <RecoveryCodeList codes={codes} />}
      {!s.enabled && !setup && (
        <button className="primary" disabled={busy}
                onClick={async () => { const r = await run(() => api.post<{ secret: string; otpauth_uri: string }>("/api/me/mfa/setup")); if (r) setSetup(r); }}>
          Turn on two-step sign-in
        </button>
      )}
      {setup && (
        <form className="form" onSubmit={confirm}>
          <p>In your authenticator app, add an account with this key: <code className="mono">{setup.secret.match(/.{1,4}/g)?.join(" ")}</code>
            {" "}(<a href={setup.otpauth_uri}>open in an app on this device</a>). Then enter the code it shows.</p>
          <div className="form inline">
            <label>Code<input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required minLength={6} maxLength={6} /></label>
            <button className="primary" disabled={busy}>Confirm</button>
          </div>
        </form>
      )}
      {s.enabled && (
        <div className="form inline">
          <label>Current code from your app<input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={20} /></label>
          <button disabled={busy || code.length < 6} onClick={withCode("/api/me/mfa/recovery-codes")}>New recovery codes</button>
          {!s.required && <button disabled={busy || code.length < 6} onClick={withCode("/api/me/mfa/disable")}>Turn off</button>}
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}
