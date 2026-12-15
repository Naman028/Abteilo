// First sign-in (design-mockups/pages/first-sign-in.html, setup.js). The account was made by an administrator with a
// temporary password:
//   1. choose your own password (every rule must pass; the server checks the same rules),
//   2. turn on two-step verification with an authenticator app (scan the QR code or type the key, then a code),
//   3. save the recovery codes.
// Someone who stopped after step 1 comes back straight to step 2.
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../api";
import { useHold } from "../components/Hold";
import { Mark } from "../components/Mark";
import { qrSvg } from "../components/qr";
import type { Me } from "../types";

export interface FirstStart {
  challenge: string;
  email: string;
  step: "password" | "two-step";
  temporary: string | null;          // the temporary password just typed, for the "not the temporary password" rule
}

interface Setup { secret: string; otpauth_uri: string }

const COMMON = ["password", "passwort", "123456", "qwerty", "letmein", "welcome", "abteilo", "admin", "iloveyou", "monkey",
  "dragon", "sunshine", "football", "summer", "winter", "company"];
const APPS: [string, string][] = [
  ["Microsoft Authenticator", "Open the app, tap + then Work or school account (or Other account), then Scan a QR code."],
  ["Google Authenticator", "Open the app, tap + then Scan a QR code."],
  ["Another app", "Any app with time-based codes works: 1Password, Bitwarden, Authy, a hardware key app. Add an account and scan the code."],
];

function rules(email: string, temporary: string | null): [string, (p: string) => boolean][] {
  const local = email.split("@")[0].toLowerCase();
  const names = local.split(/[._-]+/).filter((n) => n.length > 2);
  const list: [string, (p: string) => boolean][] = [
    ["At least 12 characters", (p) => p.length >= 12],
    ["An uppercase letter (A to Z)", (p) => /[A-Z]/.test(p)],
    ["A lowercase letter (a to z)", (p) => /[a-z]/.test(p)],
    ["A number (0 to 9)", (p) => /[0-9]/.test(p)],
    ["A symbol, for example ! ? # % & *", (p) => /[^A-Za-z0-9\s]/.test(p)],
    ["Not your name or email", (p) => !!p && !names.some((n) => p.toLowerCase().includes(n)) && !p.toLowerCase().includes(local)],
    ["Not a common password or a word like 'password'", (p) => !!p && !COMMON.some((c) => p.toLowerCase().replace(/[^a-z0-9]/g, "").includes(c))],
    ["No character repeated 3 times in a row", (p) => !!p && !/(.)\1\1/.test(p)],
  ];
  if (temporary) list.push(["Not the temporary password", (p) => !!p && p !== temporary]);
  return list;
}

export default function FirstSignIn({ start, onDone }: { start: FirstStart; onDone: (me: Me) => void }) {
  const [step, setStep] = useState<1 | 2 | 3>(start.step === "password" ? 1 : 2);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [signedIn, setSignedIn] = useState<{ me: Me; codes: string[]; app: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Someone who already chose a password starts at the authenticator: fetch its key.
  useEffect(() => {
    if (start.step !== "two-step") return;
    api.post<Setup>("/api/auth/mfa/setup", { challenge: start.challenge })
      .then(setSetup).catch((e) => setError(e instanceof ApiError ? e.message : "Cannot reach the Abteilo server."));
  }, [start]);

  return (
    <main className="setup">
      <header className="setup-top">
        <div className="brand"><span className="brand-mark" aria-hidden="true"><Mark /></span>Abteilo</div>
        <span className="sub setup-who">{start.email}</span>
      </header>
      <ol className="steps-bar" aria-label="Steps">
        {["Your password", "Two-step verification", "Recovery codes"].map((label, i) => (
          <li key={label} data-step={i + 1} className={step === i + 1 ? "on" : step > i + 1 ? "done" : undefined}
              aria-current={step === i + 1 ? "step" : undefined}><i>{i + 1}</i>{label}</li>
        ))}
      </ol>
      <section className="setup-card" key={step}>
        {step === 1 && <PasswordStep start={start} onSet={(s) => { setSetup(s); setStep(2); }} />}
        {step === 2 && (setup ? <TwoStepStep start={start} setup={setup} onOn={(r) => { setSignedIn(r); setStep(3); }} />
          : error ? <><h1>Turn on two-step verification</h1><p className="error" role="alert">{error}</p>
                      <div className="row"><span className="spacer" /><a className="btn primary-link" href="/">Go to sign in</a></div></>
          : <p className="sub">Preparing your authenticator key...</p>)}
        {step === 3 && signedIn && <RecoveryStep email={start.email} {...signedIn} onDone={onDone} />}
      </section>
    </main>
  );
}

function PasswordStep({ start, onSet }: { start: FirstStart; onSet: (s: Setup) => void }) {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useHold(), second = useHold();
  const list = useMemo(() => rules(start.email, start.temporary), [start]);
  const ok = list.map(([, test]) => test(pw));
  const passed = ok.filter(Boolean).length, extra = Math.min(3, Math.floor(Math.max(0, pw.length - 12) / 4));
  const score = pw ? Math.round(((passed + extra) / (list.length + 3)) * 100) : 0;
  const level = score < 50 ? "weak" : score < 80 ? "fair" : score < 95 ? "good" : "strong";
  const match = !!again && again === pw;
  const ready = ok.every(Boolean) && match;
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSet(await api.post<Setup>("/api/auth/first/password", { challenge: start.challenge, new_password: pw }));
    } catch (err) {
      setError(err instanceof ApiError && err.status < 500 ? err.message : "Cannot reach the Abteilo server. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1>Create your password</h1>
      <p className="sub">Your temporary password worked once. Now choose your own. It must meet every rule below.</p>
      <form className="setup-form" noValidate onSubmit={submit}>
        <label className="float">
          <input ref={input} name="pw" type={first.shown ? "text" : "password"} autoComplete="new-password" placeholder=" " required
                 value={pw} onChange={(e) => setPw(e.target.value)} />
          <span>New password</span><button {...first.props} data-hold>{first.eye}</button>
        </label>
        <div className="meter" aria-hidden="true" data-level={pw ? level : undefined}><i style={{ width: `${score}%` }} /></div>
        <p className="sub meter-l">Strength: {pw ? level : "none yet"}</p>
        <ul className="rules">{list.map(([t], i) => <li key={t} className={ok[i] ? "ok" : undefined}>{t}</li>)}</ul>
        <label className="float">
          <input name="again" type={second.shown ? "text" : "password"} autoComplete="new-password" placeholder=" " required
                 value={again} onChange={(e) => setAgain(e.target.value)} />
          <span>Type it again</span><button {...second.props} data-hold>{second.eye}</button>
        </label>
        <p className={`sub match ${again ? (match ? "ok" : "bad") : ""}`} role="status">
          {again ? (match ? "The passwords match." : "The passwords do not match yet.") : ""}</p>
        {error && <p className="sub match bad" role="alert">{error}</p>}
        <button className="primary go" disabled={!ready || busy}>{busy ? "Saving..." : "Continue"}</button>
      </form>
    </>
  );
}

function TwoStepStep({ start, setup, onOn }: {
  start: FirstStart; setup: Setup; onOn: (r: { me: Me; codes: string[]; app: string }) => void;
}) {
  const [app, setApp] = useState(0);
  const [code, setCode] = useState("");
  const [bad, setBad] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const qr = useMemo(() => qrSvg(setup.otpauth_uri), [setup]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), [app]);

  const copy = async () => {
    try { await navigator.clipboard.writeText(setup.secret); setCopied("Copied"); } catch { setCopied("Select and copy the key"); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (code.length !== 6) { setBad("Enter all 6 digits."); return; }
    setBusy(true);
    try {
      const r = await api.post<{ me: Me; recovery_codes: string[] }>("/api/auth/mfa/setup/confirm", { challenge: start.challenge, code });
      onOn({ me: r.me, codes: r.recovery_codes, app: APPS[app][0] === "Another app" ? "your authenticator app" : APPS[app][0] });
    } catch (err) {
      setBad(err instanceof ApiError && err.status < 500
        ? "That code is not right. Check that your phone's time is set automatically, then try the newest code. After 5 tries, sign in again."
        : "Cannot reach the Abteilo server. Try again.");
      input.current?.select();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1>Turn on two-step verification</h1>
      <p className="sub">Every sign-in will ask for a 6-digit code from an authenticator app on your phone, as well as your
        password. Your company requires it.</p>
      <div className="apps" role="radiogroup" aria-label="Authenticator app">
        {APPS.map(([n], i) => <button key={n} type="button" role="radio" aria-checked={i === app} onClick={() => setApp(i)}>{n}</button>)}
      </div>
      <div className="tfa">
        {/* The SVG is built from the authenticator link by the local QR encoder: path data only, no user markup. */}
        <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />
        <div className="tfa-steps">
          <ol><li>{APPS[app][1]}</li><li>Point your phone at the code on the left.</li><li>Type the 6-digit code the app shows.</li></ol>
          <details>
            <summary>Cannot scan? Type the key instead</summary>
            <p className="sub">Account: <b>{start.email}</b>. Type of key: time based.</p>
            <p className="key"><code>{setup.secret.match(/.{1,4}/g)?.join(" ")}</code>
              <button type="button" onClick={copy}>{copied ?? "Copy"}</button></p>
          </details>
        </div>
      </div>
      <form className="setup-form code-form" noValidate onSubmit={submit}>
        <label htmlFor="code">Code from the app</label>
        <div className="code">
          <input ref={input} id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000"
                 pattern="[0-9]{6}" value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setBad(""); }} />
        </div>
        <p className="bad" role="alert">{bad}</p>
        <button className="primary go" disabled={busy}>{busy ? "Checking..." : "Verify and turn on"}</button>
      </form>
    </>
  );
}

function RecoveryStep({ email, me, codes, app, onDone }: { email: string; me: Me; codes: string[]; app: string; onDone: (me: Me) => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState("Copy");
  const [done, setDone] = useState(false);
  const text = `Abteilo recovery codes for ${email}\nEach code works once.\n\n${codes.join("\n")}\n`;

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "abteilo-recovery-codes.txt" });
    document.body.append(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied("Copied"); } catch { setCopied("Copy did not work"); }
  };
  const finish = () => { setDone(true); window.setTimeout(() => onDone(me), 1600); };

  if (done) {
    return (
      <div className="done-state">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
        <h1>You are all set</h1>
        <p className="sub">Next time, sign in with your email, your new password and a code from {app}.</p>
      </div>
    );
  }
  return (
    <>
      <h1>Save your recovery codes</h1>
      <p className="sub">If you lose your phone, each code lets you sign in once. Keep them somewhere safe, like a password
        manager. They are shown only now.</p>
      <ol className="codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ol>
      <div className="row"><button type="button" onClick={download}>Download as a text file</button>
        <button type="button" onClick={copy}>{copied}</button></div>
      <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I have saved my recovery codes</label>
      <button className="primary go" disabled={!saved} onClick={finish}>Finish and open Abteilo</button>
    </>
  );
}
