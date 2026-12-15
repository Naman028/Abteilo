// Company settings > Sign-in and security (design-mockups/pages/admin-settings--sign-in.html, accounts.js).
// - Company mail: the domains people sign in with, each proved with a DNS TXT record.
// - Accounts: an administrator adds a person with their work email; the server makes a temporary password that is shown
//   once. At the first sign-in the person sets their own password and two-step verification.
import { FormEvent, ReactNode, useState } from "react";
import { api } from "../../api";
import { useLoad, useMe } from "../../hooks";
import { Confirm } from "../assistant/Dialogs";

type Provider = "Microsoft 365" | "Google Workspace" | "Another mail server";
interface Domain { id: string; domain: string; provider: Provider; status: "pending" | "verified"; verify_token: string; people: number }
interface Account {
  user_id: string; display_name: string; email: string; department: string | null;
  state: "active" | "waiting" | "expired" | "used" | "setup" | "disabled"; two_step: boolean; temporary_until: string | null;
}
interface SignInSettings {
  domains: Domain[]; accounts: Account[]; departments: { id: string; name: string }[];
  rules: { temporary_hours: number; max_failures: number; window_minutes: number };
}
interface Temporary { account: Account; temporary_password: string; expires_at: string }

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function status(a: Account): [string, string] {
  switch (a.state) {
    case "active": return [a.two_step ? "Active, two-step on" : "Active", "green"];
    case "waiting": return [`Waiting for first sign-in, expires ${when(a.temporary_until!)}`, "amber"];
    case "expired": return ["Temporary password expired", "red"];
    case "used": return ["Temporary password used, setup not finished", "amber"];
    case "setup": return ["Password set, two-step not finished", "amber"];
    default: return ["Disabled", ""];
  }
}

export function SignInSecurity() {
  const data = useLoad<SignInSettings>("/api/admin/sign-in");
  const [note, setNote] = useState<ReactNode>(null);
  const [shown, setShown] = useState<Temporary | null>(null);
  const [reset, setReset] = useState<Account | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const { me } = useMe();
  const s = data.data;
  if (data.error) return <p className="error" role="alert">{data.error}</p>;
  if (!s) return <p className="sub">Loading sign-in settings...</p>;

  const bad = (text: string) => setNote(<span className="bad">{text}</span>);
  const act = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setNote(null);
    try { return await fn(); } catch (e) { bad(e instanceof Error ? e.message : "Something went wrong."); return undefined; }
  };
  const verified = s.domains.filter((d) => d.status === "verified").map((d) => d.domain);

  const addDomain = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = e.currentTarget, domain = (f.elements.namedItem("domain") as HTMLInputElement).value.trim().toLowerCase();
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return bad("That is not a domain, for example bina.example.");
    const r = await act(() => api.post<Domain>("/api/admin/mail-domains",
      { domain, provider: (f.elements.namedItem("provider") as HTMLSelectElement).value }));
    if (r) { f.reset(); setShown(null); data.reload(); }
  };
  const check = async (d: Domain) => {
    setChecking(d.id);
    const r = await act(() => api.post<Domain>(`/api/admin/mail-domains/${d.id}/check`));
    setChecking(null);
    if (r) { setNote(`Found the TXT record on ${d.domain}. People can now sign in with it.`); data.reload(); }
  };
  const remove = async (d: Domain) => {
    if (d.people) return bad(`People still sign in with ${d.domain}. Move them first.`);
    if (await act(() => api.post(`/api/admin/mail-domains/${d.id}/remove`)) !== undefined) data.reload();
  };
  const addPerson = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = e.currentTarget, get = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
    const email = get("email").toLowerCase(), name = get("name");
    if (name.length < 2) return bad("Enter the person's full name.");
    if (!/^\S+@\S+\.\S+$/.test(email)) return bad("Enter a work email address.");
    if (!verified.includes(email.split("@")[1])) return bad(`${email} is not on a verified company domain (${verified.join(", ") || "none yet"}).`);
    const r = await act(() => api.post<Temporary>("/api/admin/accounts", { display_name: name, email, department_id: get("dept") }));
    if (r) { f.reset(); setShown(r); data.reload(); }
  };
  const newTemporary = async (a: Account) => {
    const r = await act(() => api.post<Temporary>(`/api/admin/members/${a.user_id}/temporary-password`));
    setReset(null);
    if (r) { setShown(r); data.reload(); }
  };
  const copyTemp = async (e: React.MouseEvent<HTMLButtonElement>) => {
    const b = e.currentTarget;
    try { await navigator.clipboard.writeText(shown!.temporary_password); b.textContent = "Copied"; } catch { b.textContent = "Select and copy it"; }
  };

  return (
    <div className="acc">
      <section className="card form">
        <h2>Company mail</h2>
        <p className="sub">People sign in with an email address on one of these domains. Add the domains your company uses
          with Microsoft 365, Google Workspace or another mail server, then prove you own each one with a DNS record.</p>
        <table className="acc-table">
          <thead><tr><th>Domain</th><th>Mail provider</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {s.domains.length === 0 && <tr><td colSpan={4} className="sub">No domains yet. Add the first one below.</td></tr>}
            {s.domains.map((d) => (
              <tr key={d.id}>
                <td><b>{d.domain}</b></td><td>{d.provider}</td>
                <td>{d.status === "verified" ? <span className="status green"><span className="dot" />Verified</span> : (
                  <><span className="status amber"><span className="dot" />Waiting for DNS</span>
                    <div className="txt">Add a TXT record to {d.domain}: <code>{d.verify_token}</code></div></>
                )}</td>
                <td className="acc-acts">
                  {d.status !== "verified" && (
                    <button className="small" disabled={checking === d.id} onClick={() => check(d)}>{checking === d.id ? "Checking..." : "Check DNS"}</button>
                  )}
                  <button className="small" onClick={() => remove(d)}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <form className="acc-row" onSubmit={addDomain}>
          <label>Domain<input name="domain" placeholder="example.com" required /></label>
          <label>Mail provider<select name="provider"><option>Microsoft 365</option><option>Google Workspace</option><option>Another mail server</option></select></label>
          <button className="primary">Add domain</button>
        </form>
      </section>

      <section className="card form">
        <h2>Sign-in rules</h2>
        <p className="sub">These apply to everyone and cannot be turned off.</p>
        <ul className="acc-rules">
          <li><b>Temporary password</b> for every new account: made by Abteilo, works once, expires after {s.rules.temporary_hours} hours.</li>
          <li><b>Own password at first sign-in</b>: at least 12 characters with uppercase, lowercase, a number and a symbol;
            not the name, the email, a common password or the temporary one.</li>
          <li><b>Two-step verification</b> with an authenticator app (Microsoft Authenticator, Google Authenticator or any app
            with time-based codes), set up at the first sign-in, plus 10 one-time recovery codes.</li>
          <li><b>Lockout</b>: {s.rules.max_failures} wrong attempts from one place pause sign-in for that email there
            for {s.rules.window_minutes} minutes.</li>
        </ul>
      </section>

      <section className="card form">
        <h2>People and accounts</h2>
        <form className="acc-row" onSubmit={addPerson}>
          <label>Full name<input name="name" required minLength={2} placeholder="Full name" /></label>
          <label>Work email<input name="email" type="email" required placeholder={`name@${verified[0] ?? "example.com"}`} /></label>
          <label>Department<select name="dept">{s.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
          <button className="primary">Add person</button>
        </form>
        <p className="acc-note" role="status">{note}</p>
        {shown && (
          <div className="temp-box">
            <p><b>Temporary password for {shown.account.display_name}</b></p>
            <p className="temp"><code>{shown.temporary_password}</code><button type="button" onClick={copyTemp}>Copy</button></p>
            <p className="sub">Shown only now. Give it to {shown.account.display_name.split(" ")[0]} in person or by phone, not by
              email. It works once, until {when(shown.expires_at)}. At the first sign-in with {shown.account.email} they set
              their own password and two-step verification.</p>
          </div>
        )}
        <table className="acc-table">
          <thead><tr><th>Person</th><th>Department</th><th>Account</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {s.accounts.map((a) => {
              const [text, color] = status(a);
              return (
                <tr key={a.user_id}>
                  <td><b>{a.display_name}</b><span className="secondary">{a.email}</span></td>
                  <td>{a.department ?? "Company"}</td>
                  <td><span className={`status ${color}`}><span className="dot" />{text}</span></td>
                  <td className="acc-acts">{a.state !== "disabled" && a.user_id !== me.user_id && (
                    <button className="small" onClick={() => setReset(a)}>New temporary password</button>
                  )}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      {reset && (
        <Confirm title="New temporary password" verb="Make new password" onClose={() => setReset(null)} onYes={() => newTemporary(reset)}
                 text={`Make a new temporary password for ${reset.display_name}? Their current password and two-step setup stop working, they are signed out everywhere, and they set both up again.`} />
      )}
    </div>
  );
}
