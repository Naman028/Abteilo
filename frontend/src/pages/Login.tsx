// Sign-in (design-mockups/pages/login.html, signin.js). Left: department names drift past as giant outlined type, lit
// by a spotlight under the cursor; the A fills in as you sign in. Right: the form. A temporary password leads to the
// first sign-in (FirstSignIn.tsx); an account with two-step verification gets the code step in the same form.
import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api";
import { useHold } from "../components/Hold";
import { Mark } from "../components/Mark";
import type { Me } from "../types";
import FirstSignIn, { type FirstStart } from "./FirstSignIn";

type Step = { mfa: "verify" | "setup" | "first"; challenge: string };

// Reasons the company sign-in came back without a session (codes from /api/auth/oidc/callback).
const SIGNIN_ERRORS: Record<string, string> = {
  NOT_A_MEMBER: "This account is not a member of Abteilo yet. Ask your company owner to invite your work e-mail.",
  ALREADY_LINKED: "Your Abteilo account is linked to a different company account. Ask an administrator.",
  PROVIDER_REFUSED: "The company sign-in was cancelled or refused.",
  STATE_MISMATCH: "This sign-in expired or was started in another window. Please try again.",
  EXPIRED: "This sign-in expired. Please try again.",
  BUSY: "Too many sign-ins are in progress right now. Please try again in a few minutes.",
};

// Decoration only: generic department words, the same for every company. Nothing about the company shows before
// sign-in.
const TEAMS = ["Engineering", "Finance", "People", "IT and security"];
const ROWS = Array.from({ length: 5 }, (_, r) => {
  const order = TEAMS.map((_, i) => TEAMS[(i + r * 3) % TEAMS.length]);
  const copies = Math.max(2, Math.ceil(8 / order.length)) * 2;      // even, so -50% loops seamlessly
  return { back: r % 2 === 1, speed: `${70 + r * 12}s`, words: Array.from({ length: copies }, () => order).flat() };
});
const EMAIL = /^\S+@\S+\.\S+$/;
export default function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [verify, setVerify] = useState<string | null>(null);              // the challenge, once the code is asked for
  const [first, setFirst] = useState<FirstStart | null>(null);
  const [error, setError] = useState<{ field: "email" | "password" | "code" | null; text: string } | null>(null);
  const [caps, setCaps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [veil, setVeil] = useState<{ x: number; y: number; open: boolean } | null>(null);
  const [provider, setProvider] = useState<string | null>(null);
  const hold = useHold();
  const stage = useRef<HTMLElement>(null);
  const lit = useRef<HTMLDivElement>(null);
  const point = useRef<SVGCircleElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const fields = { email: useRef<HTMLInputElement>(null), password: useRef<HTMLInputElement>(null), code: useRef<HTMLInputElement>(null) };

  useEffect(() => {
    api.get<{ company_sign_in: boolean; label: string }>("/api/auth/providers")
      .then((p) => setProvider(p.company_sign_in ? p.label : null)).catch(() => setProvider(null));
    const failed = new URLSearchParams(window.location.search).get("signin_error");
    if (failed) {
      setError({ field: null, text: SIGNIN_ERRORS[failed] ?? "The company sign-in could not be completed. Try again or use your password." });
      window.history.replaceState(null, "", window.location.pathname);
    }
    // A password manager's autofill does not always fire an input event: read the fields once it has run.
    const t = window.setTimeout(() => {
      if (fields.email.current?.value) setEmail(fields.email.current.value);
      if (fields.password.current?.value) setPassword(fields.password.current.value);
    }, 400);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Spotlight: only CSS variables change, once per frame at most. With no cursor on the stage it wanders by itself.
  useEffect(() => {
    const el = stage.current, layer = lit.current;
    if (!el || !layer) return;
    for (const name of ["--mx", "--my"]) {
      try { CSS.registerProperty({ name, syntax: "<length-percentage>", inherits: true, initialValue: "50%" }); } catch { /* already registered */ }
    }
    const wander = layer.animate(
      [{ "--mx": "20%", "--my": "30%" }, { "--mx": "75%", "--my": "45%" }, { "--mx": "40%", "--my": "75%" }, { "--mx": "20%", "--my": "30%" }],
      { duration: 16000, iterations: Infinity });
    let queued = false, mx = 0, my = 0;
    const move = (e: globalThis.PointerEvent) => {
      const r = el.getBoundingClientRect();
      mx = e.clientX - r.left; my = e.clientY - r.top;
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; el.style.setProperty("--mx", `${mx}px`); el.style.setProperty("--my", `${my}px`); });
    };
    const enter = () => wander.cancel(), leave = () => wander.play();
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    return () => { wander.cancel(); el.removeEventListener("pointermove", move); el.removeEventListener("pointerenter", enter); el.removeEventListener("pointerleave", leave); };
  }, []);

  useEffect(() => { if (verify) fields.code.current?.focus(); }, [verify]);   // eslint-disable-line react-hooks/exhaustive-deps

  if (first) return <FirstSignIn start={first} onDone={onLogin} />;

  // The A shows how far signing in has got.
  const e = leaving || EMAIL.test(email) ? 1 : Math.min(0.8, email.length / 16);
  const p = leaving ? 1 : Math.min(1, password.length / 8);
  const ready = leaving || (e === 1 && p > 0);
  const stroke = (amount: number) => ({ strokeDashoffset: String(100 - amount * 100), opacity: amount ? 1 : 0 });

  // Errors: say what is wrong under the fields, mark the field, give the form a small shake.
  const fail = (field: "email" | "password" | "code" | null, text: string) => {
    setError({ field, text });
    const f = form.current;
    if (f) { f.classList.remove("shake"); void f.offsetWidth; f.classList.add("shake"); }
    if (field) fields[field].current?.focus();
  };
  const unreachable = (err: unknown) => !(err instanceof ApiError && err.status < 500);

  const go = (me: Me) => {
    setLeaving(true);
    const r = point.current?.getBoundingClientRect();
    const at = r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    setVeil({ ...at, open: false });
    window.setTimeout(() => setVeil({ ...at, open: true }), 550);
    window.setTimeout(() => onLogin(me), 1250);
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (leaving || busy) return;
    if (verify) {
      if (!code.trim()) return fail("code", "Enter the code from your authenticator app.");
      setBusy(true);
      try {
        go(await api.post<Me>("/api/auth/mfa", { challenge: verify, code: code.replace(/\s/g, "") }));
      } catch (err) {
        fail("code", unreachable(err) ? "Cannot reach the Abteilo server. Check that it is running, then try again."
          : (err as ApiError).message);
      } finally {
        setBusy(false);
      }
      return;
    }
    // Same checks the server makes before anything is sent.
    if (!email.trim()) return fail("email", "Enter your work email.");
    if (!EMAIL.test(email)) return fail("email", "That does not look like an email address.");
    if (!password) return fail("password", "Enter your password.");
    setError(null);
    setBusy(true);
    try {
      const r = await api.post<Me | Step>("/api/auth/login", { email: email.trim(), password });
      if (!("mfa" in r)) return go(r);
      if (r.mfa === "verify") {
        setVerify(r.challenge);
      } else {
        setFirst({ challenge: r.challenge, email: email.trim().toLowerCase(), step: r.mfa === "first" ? "password" : "two-step",
                   temporary: r.mfa === "first" ? password : null });
      }
    } catch (err) {
      fail("password", unreachable(err) ? "Cannot reach the Abteilo server. Check that it is running, then try again."
        : (err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const restart = () => { setVerify(null); setCode(""); setError(null); };
  const invalid = (f: "email" | "password" | "code") => (error?.field === f ? " invalid" : "");
  const capsCheck = (ev: KeyboardEvent<HTMLInputElement>) => setCaps(ev.getModifierState?.("CapsLock") ?? false);
  const typing = (f: "email" | "password" | "code") => { if (error?.field === f) setError(null); };

  return (
    <>
      <main className="gate">
        <section className="stage" aria-hidden="true" ref={stage}>
          {["base", "lit"].map((layer) => (
            <div key={layer} className={`type ${layer}`} ref={layer === "lit" ? lit : undefined}>
              {ROWS.map((row, r) => (
                <div key={r} className={row.back ? "row back" : "row"} style={{ ["--speed" as string]: row.speed }}>
                  {row.words.map((w, i) => <span key={i}>{w}<i /></span>)}
                </div>
              ))}
            </div>
          ))}
          <div className="hero">
            <svg className={`key${ready ? " ready" : ""}`} viewBox="0 0 64 64">
              <defs>
                <linearGradient id="ink" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" style={{ stopColor: "var(--accent)" }} />
                  <stop offset="1" style={{ stopColor: "var(--accent)", stopOpacity: 0.55 }} />
                </linearGradient>
              </defs>
              <path className="track" d="M13 53 32 11" /><path className="track" d="M32 11 51 53" />
              <path className="fill left" pathLength={100} d="M13 53 32 11" style={stroke(e)} />
              <path className="fill right" pathLength={100} d="M32 11 51 53" style={stroke(p)} />
              <circle className="point" cx="32" cy="48" r="6" ref={point} />
            </svg>
          </div>
          <div className="grain" />
        </section>

        <section className="entry">
          <form ref={form} noValidate onSubmit={submit}>
            <div className="brand"><span className="brand-mark" aria-hidden="true"><Mark /></span>Abteilo</div>
            <h1>{verify ? "Two-step verification" : "Sign in"}</h1>
            <label className={`float${invalid("email")}`} hidden={!!verify}>
              <input ref={fields.email} name="email" autoComplete="username" type="email" placeholder=" " required value={email}
                     aria-invalid={error?.field === "email" || undefined} aria-describedby="sign-error"
                     onChange={(ev) => { setEmail(ev.target.value); typing("email"); }} />
              <span>Work email</span>
            </label>
            <label className={`float${invalid("password")}`} hidden={!!verify}>
              <input ref={fields.password} name="password" autoComplete="current-password" type={hold.shown ? "text" : "password"}
                     placeholder=" " required value={password} aria-invalid={error?.field === "password" || undefined}
                     aria-describedby="caps sign-error" onChange={(ev) => { setPassword(ev.target.value); typing("password"); }}
                     onKeyDown={capsCheck} onKeyUp={capsCheck} onBlur={() => setCaps(false)} />
              <span>Password</span>
              <button {...hold.props} data-show>{hold.eye}</button>
            </label>
            {verify && (
              <div className="code-step">
                <p className="sub">Enter the 6-digit code from your authenticator app. Lost your phone? Use a recovery code instead.</p>
                <label className={`float${invalid("code")}`}>
                  <input ref={fields.code} name="code" inputMode="numeric" autoComplete="one-time-code" placeholder=" " maxLength={20}
                         value={code} aria-invalid={error?.field === "code" || undefined} aria-describedby="sign-error"
                         onChange={(ev) => { setCode(ev.target.value); typing("code"); }} />
                  <span>Code</span>
                </label>
              </div>
            )}
            <p className="hint" id="caps" hidden={!caps}>Caps Lock is on</p>
            <p className="error" id="sign-error" role="alert" hidden={!error}>{error?.text}</p>
            <button className="primary go" disabled={leaving || busy}>
              <span>{leaving ? "Opening your workspace..." : busy ? "Checking..." : verify ? "Verify" : "Sign in"}</span>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
                   strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </button>
            {verify ? (
              <button type="button" className="link" onClick={restart}>Use a different account</button>
            ) : provider && (
              <a className="btn" href="/api/auth/oidc/start" style={{ justifyContent: "center" }}>Sign in with {provider}</a>
            )}
            <p className="sub fine first">First time here? Sign in with your work email and the temporary password your
              administrator gave you. You will then set your own password and two-step verification.</p>
            <p className="sub fine">Forgot your password? Ask your company owner or an administrator to set a new one for you.</p>
            <p className="sub fine">Only a strictly necessary session cookie is used. No tracking.</p>
          </form>
        </section>
      </main>
      <div className={`veil${veil?.open ? " open" : ""}`} aria-hidden="true"
           style={veil ? { ["--cx" as string]: `${veil.x}px`, ["--cy" as string]: `${veil.y}px` } : undefined} />
    </>
  );
}
