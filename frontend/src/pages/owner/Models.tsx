import { FormEvent, useCallback, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, api, when } from "../../api";
import { Drawer } from "../../components/ui";
import { hasCompany, useAction, useLoad, useMe } from "../../hooks";

/* No model name is built into this page. The models a provider offers come from the provider (the server asks it),
   and an admin can type any name the provider accepts. Routing, departments and the Assistant point at a profile's
   code, which never changes, so moving a profile to a newer model is one edit. API keys are write-only. */

type ProviderKey = "ollama" | "vllm" | "anthropic" | "openai_compatible";
interface Profile {
  code: string; display_name: string; provider: ProviderKey; model_name: string; purpose: string; max_output_tokens: number;
  temperature: string; enabled: boolean; external: boolean; fallback_code: string | null;
  model_listed: boolean | null; models_checked_at: string | null; removable: boolean;
}
interface Route { department_id: string | null; department_name: string | null; task_class: "general" | "heavy"; profile_code: string }
interface ProviderStatus {
  provider: ProviderKey; local: boolean; configured: boolean; reachable: boolean | null;
  key_source: "saved" | "environment" | null; key: { last4: string; base_url: string | null; set_by: string; set_at: string } | null;
  models: string[]; checked_at: string | null;
}
interface Discovered { provider: ProviderKey; models: string[]; checked_at: string | null; error_code: string | null }

const P: Record<ProviderKey, { name: string; by: string; ic: string; url?: boolean; hint?: string; format?: RegExp }> = {
  ollama: { name: "Ollama", by: "Local, on your own server", ic: "OL" },
  vllm: { name: "vLLM", by: "Local, a vLLM server in your network", ic: "VL" },
  anthropic: { name: "Claude", by: "Anthropic", ic: "AI", hint: "Starts with sk-ant-. Create one in the Anthropic Console under API keys.",
               format: /^sk-ant-[A-Za-z0-9_-]{30,300}$/ },
  openai_compatible: { name: "GPT and compatible", by: "OpenAI, or any service with an OpenAI-style API", ic: "GP", url: true,
                       hint: "Starts with sk- for OpenAI. For another service, its own key and base URL.", format: /^[A-Za-z0-9_.:+/=-]{20,400}$/ },
};
const ORDER: ProviderKey[] = ["ollama", "vllm", "anthropic", "openai_compatible"];
const PURPOSES = ["General work", "Engineering work", "Heavy work", "Summaries and short answers"];
const MODEL_NAME = /^[A-Za-z0-9._:/@-]{1,120}$/;

const PROBLEM: Record<string, string> = {
  EXTERNAL_AI_DISABLED: "External AI is off for the company, so nothing was sent.",
  PROVIDER_NOT_CONFIGURED: "This provider is not set up.",
  PROVIDER_AUTH_FAILED: "The provider did not accept the API key.",
  PROVIDER_KEY_UNREADABLE: "The saved key cannot be read any more (the server's secrets key changed). Replace the key.",
  PROVIDER_TIMEOUT: "The provider did not answer in time.",
  PROVIDER_UNAVAILABLE: "The provider could not be reached.",
  MODEL_RATE_LIMITED: "The provider is limiting requests. Try again in a moment.",
  DISCOVERY_INVALID_RESPONSE: "The provider's answer could not be read.",
  DISCOVERY_RESPONSE_TOO_LARGE: "The provider's answer was too large.",
  MODEL_NOT_FOUND: "The provider does not offer this model.",
  MODEL_NOT_INSTALLED: "This model is not installed on the server.",
  MODEL_TIMEOUT: "The model did not answer in time.",
  MODEL_INVALID_OUTPUT: "The model answered, but not in the expected format.",
};
const problem = (code: string) => PROBLEM[code] ?? `Failed (${code}).`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The code the server will make from a name (it also skips codes of removed profiles). */
function codeFor(label: string, taken: string[]) {
  let base = label.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "").slice(0, 36).replace(/_+$/, "");
  if (/^\d/.test(base)) base = `m_${base}`;
  if (base.length < 2) base = "profile";
  let code = base;
  for (let n = 2; taken.includes(code); n++) code = `${base}_${n}`;
  return code;
}

export default function Models() {
  const { me } = useMe();
  const profiles = useLoad<Profile[]>("/api/admin/models");
  const routes = useLoad<Route[]>("/api/admin/model-routes");
  const providers = useLoad<ProviderStatus[]>("/api/admin/model-providers");
  const settings = useLoad<{ external_ai_enabled: boolean }>(hasCompany(me, "company.settings.manage") ? "/api/admin/settings" : null);
  const { busy, error, run } = useAction();
  const [note, setNote] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState<ProviderKey | null>(null);
  const [keyFor, setKeyFor] = useState<ProviderKey | null>(null);
  const [dialog, setDialog] = useState<{ code?: string; provider?: ProviderKey } | null>(null);

  const status = (k: ProviderKey) => providers.data?.find((p) => p.provider === k);
  const usable = (k: ProviderKey) => !!status(k)?.configured;
  const externalOn = settings.data?.external_ai_enabled;
  const all = profiles.data ?? [];
  const byCode = (code: string) => all.find((p) => p.code === code);

  const reloadProviders = providers.reload, reloadProfiles = profiles.reload;
  /** Asks the provider (through the server) which models it offers now. */
  const discover = useCallback(async (k: ProviderKey): Promise<Discovered | null> => {
    setChecking(k);
    try {
      return await api.get<Discovered>(`/api/admin/model-providers/${k}/models`);
    } catch (e) {
      setNote(e instanceof ApiError ? e.message : "The check failed.");
      return null;
    } finally {
      setChecking(null);
      reloadProviders();
      reloadProfiles();
    }
  }, [reloadProviders, reloadProfiles]);

  const recheck = async (k: ProviderKey) => {
    const before = status(k)?.models ?? [];
    const found = await discover(k);
    if (!found) return;
    if (found.error_code) return setNote(`${P[k].name}: ${problem(found.error_code)}`);
    const added = found.models.filter((m) => !before.includes(m));
    const gone = before.filter((m) => !found.models.includes(m));
    setNote(`${P[k].name}: ${plural(found.models.length, "model")} offered.${added.length ? ` New: ${added.join(", ")}.` : ""}`
      + `${gone.length ? ` No longer offered: ${gone.join(", ")}.` : ""}${!added.length && !gone.length ? " No change." : ""}`);
  };

  const toggle = async (p: Profile) => {
    if (await run(() => api.patch(`/api/admin/models/${p.code}`, { enabled: !p.enabled }))) profiles.reload();
  };
  const setFallback = async (p: Profile, code: string) => {
    if (await run(() => api.put(`/api/admin/models/${p.code}/fallback`, { fallback_code: code || null }))) profiles.reload();
  };
  const test = async (p: Profile) => {
    setTests((t) => ({ ...t, [p.code]: "Testing…" }));
    const r = await run(() => api.post<{ ok: boolean; error_code: string | null; latency_ms: number | null }>(`/api/admin/models/${p.code}/test`));
    setTests((t) => ({ ...t, [p.code]: !r ? "Failed." : r.ok ? `Answered in ${r.latency_ms} ms.` : problem(r.error_code ?? "") }));
  };
  const remove = async (p: Profile) => {
    if (!window.confirm(`Remove the profile ${p.display_name}? Work routed to it goes to the company default.`)) return;
    if (await run(() => api.del(`/api/admin/models/${p.code}`))) {
      profiles.reload(); routes.reload(); setNote(`${p.display_name} removed.`);
    }
  };
  const removeKey = async (k: ProviderKey) => {
    const s = status(k);
    if (!s?.key || !window.confirm(`Remove the ${P[k].name} key ending ${s.key.last4}? Profiles using it stop answering and use their fallback.`)) return;
    if (await run(() => api.del(`/api/admin/model-providers/${k}/key`))) {
      providers.reload(); profiles.reload();
      setNote(`${P[k].name} key removed.`);
    }
  };
  const setRoute = async (department_id: string | null, task_class: string, profile_code: string) => {
    if (await run(() => api.put("/api/admin/model-routes", { department_id, task_class, profile_code }))) routes.reload();
  };
  const routeFor = (dept: string | null, cls: string) =>
    routes.data?.find((r) => r.department_id === dept && r.task_class === cls)?.profile_code ?? "";

  const state = (p: Profile): [string, string] => !p.enabled ? ["", "disabled"]
    : p.external && !usable(p.provider) ? ["warn", "no key"]
    : p.external && externalOn === false ? ["warn", "external AI off"]
    : p.model_listed === false ? ["warn", "model not offered"] : ["ok", "enabled"];

  const closeKey = useCallback(() => setKeyFor(null), []);
  const closeProfile = useCallback(() => setDialog(null), []);
  const keySaved = useCallback(async (k: ProviderKey, last4: string) => {
    const found = await discover(k);              // the dialog stays open ("Saving and checking…") meanwhile
    setKeyFor(null);
    const offered = !found ? "" : found.error_code ? ` Models not checked: ${problem(found.error_code)}` : ` ${plural(found.models.length, "model")} offered.`;
    setNote(`${P[k].name} key ending ${last4} saved.${offered}`);
    if (!(profiles.data ?? []).some((p) => p.provider === k)) setDialog({ provider: k });
  }, [discover, profiles.data]);
  const profileSaved = useCallback((text: string) => { setDialog(null); reloadProfiles(); setNote(text); }, [reloadProfiles]);

  const enabled = all.filter((p) => p.enabled);
  const routeOptions = (current: string) => {
    const cur = byCode(current);
    return [...enabled, ...(cur && !cur.enabled ? [cur] : [])]
      .map((p) => <option key={p.code} value={p.code}>{p.display_name}{p.enabled ? "" : " (disabled)"}</option>);
  };

  return (
    <div className="stack">
      <section className="card mp">
        <div className="mp-head"><div>
          <h2>Providers and API keys</h2>
          <p className="sub">Local models run on your own server. To also use Claude or GPT, add the provider's API key. The models each provider
            offers are read from the provider itself, so new ones appear here without an update.</p>
        </div></div>
        {externalOn !== undefined && (
          <p className={`mp-ext${externalOn ? " on" : ""}`}>
            {externalOn ? "External AI is allowed. Profiles using Claude or GPT can answer; their requests leave the company."
              : <>External AI is off for the company, so Claude and GPT profiles are not used even with a key.{" "}
                  <Link to="/owner/settings">Turn it on in Company settings</Link>.</>}
          </p>
        )}
        {providers.error && <div className="error">{providers.error}</div>}
        <ul className="mp-list">
          {ORDER.map((k) => {
            const s = status(k);
            if (!s) return null;
            const n = s.models.length;
            const list = s.checked_at && (s.local ? s.reachable : s.configured)
              ? `${plural(n, "model")} offered, checked ${when(s.checked_at)}${n ? `: ${s.models.join(", ")}` : ""}` : "";
            const badge = s.local
              ? (!s.configured ? <span className="badge">not set up</span> : s.reachable ? <span className="badge ok">running</span> : <span className="badge warn">not reachable</span>)
              : s.key_source === "saved" ? <span className="badge ok">key saved</span>
              : s.key_source === "environment" ? <span className="badge ok">server key</span> : <span className="badge warn">not connected</span>;
            const who = s.key ? `Key ending ${s.key.last4}, added by ${s.key.set_by} on ${when(s.key.set_at)}${s.key.base_url ? `, ${s.key.base_url}` : ""}.`
              : s.key_source === "environment" ? "Uses the key from the server configuration. A key added here takes its place." : "";
            const check = <button disabled={checking !== null} onClick={() => recheck(k)}>{checking === k ? "Checking…" : "Check models"}</button>;
            return (
              <li key={k}>
                <span className={`mp-ic ${k}`} aria-hidden="true">{P[k].ic}</span>
                <div><b>{P[k].name}</b><small>{P[k].by}. {who}</small>{list && <small className="mp-found">{list}</small>}</div>
                {badge}
                <span className="mp-acts">
                  {s.local ? (s.configured ? check : <span className="sub mp-src">Set up in server configuration</span>)
                    : s.key ? <>{check}<button onClick={() => setKeyFor(k)}>Replace key</button>
                                 <button className="danger-link" disabled={busy} onClick={() => removeKey(k)}>Remove</button></>
                    : <>{s.configured && check}<button className="primary" onClick={() => setKeyFor(k)}>Add API key</button></>}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="sub mp-note">Keys are write-only: after saving, nobody can read one back, only replace or remove it. Every change is written to
          the audit log. The server checks each provider's models daily and marks profiles whose model is no longer offered.</p>
      </section>

      {note && <div className="notice ok" role="status">{note}</div>}

      <div className="card table-wrap">
        <div className="mp-head">
          <div><h2>Model profiles</h2>
            <p className="sub">A profile is a name you choose for one provider's model. Routing, departments and the Assistant use the profile, so
              changing its model later changes it everywhere.</p></div>
          <button className="primary" onClick={() => setDialog({})}>Add model profile</button>
        </div>
        {error && <div className="error">{error}</div>}
        {profiles.error && <div className="error">{profiles.error}</div>}
        <table>
          <thead><tr><th>Profile</th><th>Provider / model</th><th>Purpose</th><th>If unavailable, use</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {all.map((p) => {
              const [tone, text] = state(p);
              return (
                <tr key={p.code}>
                  <td><strong>{p.display_name}</strong><div className="mono">{p.code}</div></td>
                  <td>
                    <span className={`badge ${p.external ? "warn" : "ok"}`}>{p.external ? "external" : "local"}</span>{" "}
                    <span className="mono">{p.provider}: {p.model_name}</span>
                    {p.model_listed === false && (
                      <div className="field-error mp-stale">{P[p.provider]?.name ?? p.provider} does not list this model any more. Use Test to check it,
                        or Edit to pick another.</div>
                    )}
                  </td>
                  <td>{p.purpose}</td>
                  <td>
                    <select aria-label={`Fallback for ${p.display_name}`} value={p.fallback_code ?? ""} disabled={busy}
                            onChange={(e) => setFallback(p, e.target.value)}>
                      <option value="">No fallback</option>
                      {all.filter((o) => o.code !== p.code).map((o) => (
                        <option key={o.code} value={o.code}>{o.display_name}{o.external ? " (external)" : ""}</option>
                      ))}
                    </select>
                  </td>
                  <td><span className={`badge ${tone}`}>{text}</span></td>
                  <td>
                    <div className="row">
                      <button className="small" disabled={busy} onClick={() => toggle(p)}>{p.enabled ? "Disable" : "Enable"}</button>
                      <button className="small" disabled={busy} onClick={() => test(p)}>Test</button>
                      <button className="small" onClick={() => setDialog({ code: p.code })}>Edit</button>
                      {p.removable && <button className="small" disabled={busy} onClick={() => remove(p)}>Remove</button>}
                    </div>
                    {tests[p.code] && <div className="sub mp-test" role="status">{tests[p.code]}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="card table-wrap">
        <h2>Routing</h2>
        <p className="sub">Each workspace sends general and heavy work to a model profile. Departments without their own route use the company default.</p>
        <table>
          <thead><tr><th>Workspace</th><th>General work</th><th>Heavy work</th></tr></thead>
          <tbody>
            {[{ id: null as string | null, name: "Company default" }, ...me.departments].map((d) => (
              <tr key={d.id ?? "default"}>
                <td>{d.name}</td>
                {(["general", "heavy"] as const).map((cls) => (
                  <td key={cls}>
                    <div className="row" style={{ flexWrap: "nowrap" }}>
                      <select aria-label={`${cls === "general" ? "General" : "Heavy"} work for ${d.name}`} value={routeFor(d.id, cls)}
                              disabled={busy} onChange={(e) => setRoute(d.id, cls, e.target.value)}>
                        {d.id !== null && <option value="" disabled>Company default ({byCode(routeFor(null, cls))?.display_name ?? "none"})</option>}
                        {routeOptions(routeFor(d.id, cls))}
                      </select>
                      {d.id !== null && routeFor(d.id, cls) && (
                        <button className="small" title="Use the company default again" disabled={busy}
                                onClick={() => run(() => api.del(`/api/admin/model-routes?department_id=${d.id}&task_class=${cls}`)).then(routes.reload)}>
                          Reset
                        </button>
                      )}
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {keyFor && <KeyDialog provider={keyFor} replacing={!!status(keyFor)?.key} baseUrl={status(keyFor)?.key?.base_url ?? null}
                            onClose={closeKey} onSaved={keySaved} />}
      {dialog && <ProfileDialog current={dialog.code ? byCode(dialog.code) : undefined} provider={dialog.provider}
                                profiles={all} providers={providers.data ?? []} checking={checking} discover={discover}
                                onClose={closeProfile} onSaved={profileSaved} />}
    </div>
  );
}

/** Add or replace an API key. The key lives only in the password field: it is read once on submit, cleared at
 * once, and sent only to the set-key endpoint. It is never put in React state, logged or shown again. */
function KeyDialog({ provider, replacing, baseUrl, onClose, onSaved }: {
  provider: ProviderKey; replacing: boolean; baseUrl: string | null; onClose: () => void; onSaved: (k: ProviderKey, last4: string) => void;
}) {
  const p = P[provider];
  const keyRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState(baseUrl ?? "https://api.openai.com/v1");
  const [fail, setFail] = useState<{ field: "key" | "url"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const close = useCallback(() => { if (keyRef.current) keyRef.current.value = ""; onClose(); }, [onClose]);
  const who = p.by.split(",")[0];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFail(null);
    const input = keyRef.current!;
    const key = input.value.trim();
    if (!key) { input.focus(); return setFail({ field: "key", text: "Paste the API key." }); }
    if (!p.format!.test(key)) { input.focus(); return setFail({ field: "key", text: `This does not look like a ${p.name} key. ${p.hint}` }); }
    let base: string | undefined;
    if (p.url) {
      base = url.trim().replace(/\/+$/, "");
      let u: URL | null = null;
      try { u = new URL(base); } catch { /* not a URL */ }
      if (!u || u.username || u.password || u.search || u.hash
          || !(u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))) {
        return setFail({ field: "url", text: "Use an https:// address without a user name or password in it (http:// only for localhost)." });
      }
    }
    input.value = "";                                   // forget it at once; only the request below carries it
    setSaving(true);
    try {
      const saved = await api.put<{ key: { last4: string } | null }>(`/api/admin/model-providers/${provider}/key`,
                                                                       base ? { api_key: key, base_url: base } : { api_key: key });
      onSaved(provider, saved.key?.last4 ?? "");
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "";
      setFail({ field: code === "PROVIDER_URL_INVALID" ? "url" : "key",
                text: `${err instanceof ApiError ? err.message : "Saving failed."} Paste the key again to retry.` });
      setSaving(false);
    }
  };

  return (
    <Drawer centered title={`${replacing ? "Replace" : "Add"} ${p.name} API key`} sub={p.by} onClose={close}
            footer={<><button type="button" onClick={close}>Cancel</button>
                      <button className="primary" type="submit" form="mp-key" disabled={saving}>{saving ? "Saving and checking…" : "Save key"}</button></>}>
      <form id="mp-key" onSubmit={submit} noValidate autoComplete="off" style={{ display: "contents" }}>
        <label className="wide"><span>API key</span>
          <input ref={keyRef} data-autofocus name="key" type="password" autoComplete="new-password" spellCheck={false} required
                 aria-invalid={fail?.field === "key" || undefined} />
          <small className="sub">{p.hint}</small>
          {fail?.field === "key" && <small className="field-error">{fail.text}</small>}
        </label>
        {p.url && (
          <label className="wide"><span>Base URL</span>
            <input value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} aria-invalid={fail?.field === "url" || undefined} />
            <small className="sub">Leave as is for OpenAI. For another OpenAI-style service, its address ending in /v1.</small>
            {fail?.field === "url" && <small className="field-error">{fail.text}</small>}
          </label>
        )}
        <div className="wide mp-warn"><b>What happens next</b><ul>
          <li>The key is sent once to the server, stored encrypted and never shown again. Only its last 4 characters stay visible.</li>
          <li>The server then asks {who} which models this key can use, and you choose one for a profile.</li>
          <li>Questions and the company data they cite go to {who} when a profile using this key answers. This data leaves the company.</li>
        </ul></div>
      </form>
    </Drawer>
  );
}

function ProfileDialog({ current, provider, profiles, providers, checking, discover, onClose, onSaved }: {
  current?: Profile; provider?: ProviderKey; profiles: Profile[]; providers: ProviderStatus[]; checking: ProviderKey | null;
  discover: (k: ProviderKey) => Promise<Discovered | null>; onClose: () => void; onSaved: (text: string) => void;
}) {
  const usable = (k: ProviderKey) => !!providers.find((s) => s.provider === k)?.configured;
  const [f, setF] = useState({
    label: current?.display_name ?? "",
    provider: current?.provider ?? provider ?? ORDER.find(usable) ?? "ollama",
    purpose: current?.purpose || "General work",
    model: current?.model_name ?? "",
    max: current?.max_output_tokens ?? 1500,
  });
  const [fail, setFail] = useState<{ field: string; text: string } | null>(null);
  const { busy, run, error } = useAction();
  const s = providers.find((x) => x.provider === f.provider);
  const typed = f.model.trim();
  const listed = !!s?.models.includes(typed);
  const purposes = PURPOSES.includes(f.purpose) ? PURPOSES : [...PURPOSES, f.purpose];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFail(null);
    const label = f.label.trim();
    if (label.length < 2) return setFail({ field: "label", text: "Give the profile a name of at least 2 characters." });
    if (profiles.some((x) => x.code !== current?.code && x.display_name.toLowerCase() === label.toLowerCase())) {
      return setFail({ field: "label", text: `There is already a profile called "${label}".` });
    }
    if (!typed) return setFail({ field: "model", text: "Pick a model from the list or type its name." });
    if (!MODEL_NAME.test(typed)) return setFail({ field: "model", text: "Model names use letters, digits and . : / @ - _ only (up to 120)." });
    if (!(f.max >= 64 && f.max <= 32000)) return setFail({ field: "max", text: "Use a number from 64 to 32000." });
    const body = { display_name: label, model_name: typed, purpose: f.purpose, max_output_tokens: f.max };
    const saved = await run(() => current ? api.patch<Profile>(`/api/admin/models/${current.code}`, body)
                                          : api.post<Profile>("/api/admin/models", { ...body, provider: f.provider }));
    if (saved) {
      onSaved(current ? `${label} now uses ${typed}. Everything routed to it uses the new model.`
                      : `${label} added with the code ${saved.code}. Route work to it under Routing.`);
    }
  };
  const err = (field: string) => fail?.field === field ? <small className="field-error">{fail.text}</small> : null;

  return (
    <Drawer centered title={current ? `Edit ${current.display_name}` : "Add model profile"}
            sub={current ? <>Code <span className="mono">{current.code}</span> stays the same, so routing keeps working.</>
                         : "Name it after what it is for, not after the model."}
            onClose={onClose}
            footer={<><button type="button" onClick={onClose}>Cancel</button>
                      <button className="primary" type="submit" form="mp-profile" disabled={busy}>{current ? "Save profile" : "Add profile"}</button></>}>
      <form id="mp-profile" onSubmit={submit} noValidate style={{ display: "contents" }}>
        <label className="wide"><span>Profile name</span>
          <input data-autofocus={!current || undefined} value={f.label} maxLength={80} required aria-invalid={fail?.field === "label" || undefined}
                 placeholder="For example: Fast answers, Long documents, Legal review" onChange={(e) => setF({ ...f, label: e.target.value })} />
          {!current && <small className="sub">{f.label.trim()
            ? <>Code: <span className="mono">{codeFor(f.label, profiles.map((x) => x.code))}</span>. It never changes, even if you rename the profile or switch the model.</>
            : "A code is made from the name. It never changes."}</small>}
          {err("label")}
        </label>
        <label><span>Provider</span>
          <select value={f.provider} disabled={!!current} onChange={(e) => setF({ ...f, provider: e.target.value as ProviderKey, model: "" })}>
            {ORDER.map((k) => {
              const ok = usable(k) || k === current?.provider;
              const local = providers.find((x) => x.provider === k)?.local;
              return <option key={k} value={k} disabled={!ok}>{P[k].name}{usable(k) ? "" : local ? " (not set up)" : " (no key yet)"}</option>;
            })}
          </select>
          {current && <small className="sub">The provider stays; add a new profile for another one.</small>}
        </label>
        <label><span>Purpose</span>
          <select value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })}>
            {purposes.map((x) => <option key={x}>{x}</option>)}
          </select>
        </label>
        <label className="wide"><span>Model</span>
          <input data-autofocus={current ? true : undefined} list="mp-models" value={f.model} spellCheck={false} autoComplete="off" required
                 placeholder="Pick from the list or type the name" aria-invalid={fail?.field === "model" || undefined}
                 onChange={(e) => setF({ ...f, model: e.target.value })} />
          <datalist id="mp-models">{(s?.models ?? []).map((m) => <option key={m} value={m} />)}</datalist>
          <small className="sub mp-avail">
            {s?.checked_at ? `${s.models.length} offered by ${P[f.provider].name}, checked ${when(s.checked_at)}.` : "Not checked yet."}{" "}
            <button type="button" className="linkish" disabled={checking !== null} onClick={() => discover(f.provider)}>
              {checking === f.provider ? "Checking…" : "Check again"}
            </button>
            {typed && !!s?.models.length && !listed && <><br /><b>{typed}</b> is not in {P[f.provider].name}'s list. You can still save it; use Test to
              see if the provider accepts it.</>}
          </small>
          {err("model")}
        </label>
        <label><span>Longest answer, in tokens</span>
          <input type="number" min={64} max={32000} value={f.max} aria-invalid={fail?.field === "max" || undefined}
                 onChange={(e) => setF({ ...f, max: Number(e.target.value) })} />
          {err("max")}
        </label>
        {error && <div className="error wide">{error}</div>}
      </form>
    </Drawer>
  );
}
