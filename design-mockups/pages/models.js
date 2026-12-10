/* AI models: providers, API keys and model profiles.

   No model name is built into the page. The models a provider offers are fetched from the provider
   (in the app: the server asks Ollama /api/tags, vLLM and OpenAI-style /v1/models, Anthropic /v1/models),
   and an admin can also type any model name the provider accepts. Everything else in the app (routing,
   departments, the Assistant) points at a profile: a name the admin chooses, with a code that never
   changes. Moving a profile to a newer model is one edit; nothing that uses it has to change.

   API keys are write-only: in the app one is sent once to the server, stored encrypted and never shown
   again, only its last 4 characters. This design page never stores a key: it checks the format and
   forgets it. No request goes to any provider from here; `discover` below stands in for the server. */
(() => {
  const stats = document.querySelector("main .grid.stats");
  if (!stats) return;
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } };
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const when = (t) => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const slug = (s) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "m_$1").slice(0, 40);
  const ME = "Olivia Bina";
  const PURPOSES = ["General work", "Engineering work", "Heavy work", "Summaries and short answers"];

  const P = {
    ollama: { name: "Ollama", by: "Local, on your own server", local: true, ic: "OL" },
    vllm: { name: "vLLM", by: "Local, a vLLM server in your network", local: true, ic: "VL" },
    anthropic: { name: "Claude", by: "Anthropic", ic: "AI", hint: "Starts with sk-ant-. Create one in the Anthropic Console under API keys.", ok: (k) => /^sk-ant-[A-Za-z0-9_-]{30,}$/.test(k) },
    openai_compatible: { name: "GPT and compatible", by: "OpenAI, or any service with an OpenAI-style API", ic: "GP", url: true, hint: "Starts with sk- for OpenAI. For another service, its own key and base URL.", ok: (k) => /^[A-Za-z0-9_.:-]{20,}$/.test(k) },
  };

  // What the page started with, read from its own markup so nothing is typed twice.
  const seedFound = { ollama: { at: Date.now(), models: (stats.querySelector(".mono")?.textContent || "").split(",").map((s) => s.trim()).filter(Boolean) } };
  const table = document.querySelector("main table tbody");
  const seedProfiles = [...(table?.rows || [])].map((r) => {
    const [prov, model] = r.cells[1].querySelector(".mono").textContent.split(/:\s(.+)/);
    return { code: r.cells[0].querySelector(".mono").textContent.trim(), label: r.cells[0].querySelector("strong").textContent.trim(), provider: prov.trim(), model: model.trim(), purpose: r.cells[2].textContent.trim(), fallback: r.cells[3].querySelector("select").value, enabled: true, maxTokens: 1500 };
  });

  // Saved in this browser: connections (never a key), what each provider offers, and the profiles.
  let conn = load("ai-providers", {});
  let found = load("ai-provider-models", seedFound);
  let profiles = load("ai-profiles", seedProfiles);
  const external = () => load("external-ai", false);
  const save = () => { keep("ai-providers", conn); keep("ai-provider-models", found); keep("ai-profiles", profiles); };

  // Stand-in for GET /admin/providers/{provider}/models. A real provider answers with its current list;
  // these sample answers exist only so the design has something to show.
  const SAMPLE_ANSWER = {
    ollama: () => seedFound.ollama.models,
    vllm: () => [],
    anthropic: () => ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    openai_compatible: () => ["gpt-5", "gpt-5-mini", "text-embedding-3-large"],
  };
  const usable = (k) => (P[k].local ? !!found[k]?.models.length : !!conn[k]);
  async function discover(k) {
    if (!usable(k) && !P[k].local) return null;
    await new Promise((r) => setTimeout(r, 350));
    found[k] = { at: Date.now(), models: SAMPLE_ANSWER[k]() };
    save();
    return found[k];
  }
  const stale = (p) => found[p.provider]?.models.length && !found[p.provider].models.includes(p.model);
  const state = (p) => !p.enabled ? ["", "disabled"] : !P[p.provider]?.local && !conn[p.provider] ? ["warn", "no key"] : !P[p.provider]?.local && !external() ? ["warn", "external AI off"] : stale(p) ? ["warn", "model not offered"] : ["ok", "enabled"];

  const card = document.createElement("section");
  card.className = "card mp";
  card.dataset.live = "";
  stats.replaceWith(card);
  table.closest(".card").dataset.live = "";
  table.closest(".card").querySelector("h2").outerHTML = `<div class="mp-head"><div><h2>Model profiles</h2><p class="sub">A profile is a name you choose for one provider's model. Routing, departments and the Assistant use the profile, so changing its model later changes it everywhere.</p></div><button class="primary" data-prof-new>Add model profile</button></div>`;
  const oldForm = [...document.querySelectorAll("main form.card")].find((f) => /Add a dedicated model/.test(f.textContent));
  oldForm?.remove();

  function draw() {
    const on = external();
    card.innerHTML = `<div class="mp-head"><div><h2>Providers and API keys</h2><p class="sub">Local models run on your own server. To also use Claude or GPT, add the provider's API key. The models each provider offers are read from the provider itself, so new ones appear here without an update.</p></div></div>
      <p class="mp-ext ${on ? "on" : ""}">${on ? "External AI is allowed. Profiles using Claude or GPT can answer; their requests leave the company." : `External AI is off for the company, so Claude and GPT profiles are not used even with a key. <a href="admin-settings.html">Turn it on in Company settings</a>.`}</p>
      <ul class="mp-list">${Object.entries(P).map(([k, p]) => {
        const c = conn[k], f = found[k], n = f?.models.length || 0;
        const list = f && (p.local ? n : c) ? `${n} model${n === 1 ? "" : "s"} offered, checked ${when(f.at)}` : "";
        const badge = p.local ? (n ? `<span class="badge ok">running</span>` : `<span class="badge">not set up</span>`) : c ? `<span class="badge ok">key saved</span>` : `<span class="badge warn">not connected</span>`;
        const acts = p.local ? (n ? `<button data-refresh="${k}">Check models</button>` : `<span class="sub mp-src">Set up in server configuration</span>`)
          : c ? `<button data-refresh="${k}">Check models</button><button data-add="${k}">Replace key</button><button data-rm="${k}" class="danger-link">Remove</button>` : `<button class="primary" data-add="${k}">Add API key</button>`;
        const who = c ? `Key ending ${esc(c.last4)}, added by ${esc(c.by)} on ${when(c.at)}${c.url ? `, ${esc(c.url)}` : ""}.` : "";
        return `<li><span class="mp-ic ${k}">${p.ic}</span><div><b>${p.name}</b><small>${p.by}. ${who}</small>${list ? `<small class="mp-found">${list}${n ? `: ${f.models.map(esc).join(", ")}` : ""}</small>` : ""}</div>${badge}<span class="mp-acts">${acts}</span></li>`;
      }).join("")}</ul>
      <p class="sub mp-note">Keys are write-only: after saving, nobody can read one back, only replace or remove it. Every change is written to the audit log. The server checks each provider's models daily and marks profiles whose model is no longer offered.</p>`;
    drawProfiles();
  }

  function drawProfiles() {
    table.innerHTML = profiles.map((p) => {
      const [tone, text] = state(p), local = P[p.provider]?.local;
      return `<tr><td><strong>${esc(p.label)}</strong><div class="mono">${esc(p.code)}</div></td>
        <td><span class="badge ${local ? "ok" : "warn"}">${local ? "local" : "external"}</span> <span class="mono">${esc(p.provider)}: ${esc(p.model)}</span>${stale(p) ? `<div class="field-error mp-stale">${P[p.provider].name} does not list this model${found[p.provider].at > (p.checked || 0) && p.wasListed ? " any more" : ""}. Use Test to check it, or Edit to pick another.</div>` : ""}</td>
        <td>${esc(p.purpose)}</td>
        <td><select aria-label="Fallback for ${esc(p.label)}" data-fb="${esc(p.code)}"><option value="">No fallback</option>${profiles.filter((x) => x.code !== p.code).map((x) => `<option value="${esc(x.code)}"${x.code === p.fallback ? " selected" : ""}>${esc(x.label)}</option>`).join("")}</select></td>
        <td><span class="badge ${tone}">${text}</span></td>
        <td><div class="row"><button class="small" data-toggle="${esc(p.code)}">${p.enabled ? "Disable" : "Enable"}</button><button class="small" data-test="${esc(p.code)}">Test</button><button class="small" data-prof-edit="${esc(p.code)}">Edit</button>${seedProfiles.some((s) => s.code === p.code) ? "" : `<button class="small" data-prof-rm="${esc(p.code)}">Remove</button>`}</div></td></tr>`;
    }).join("");
    // Routing lists every enabled profile.
    const routing = [...document.querySelectorAll("main table")][1];
    routing?.querySelectorAll("select").forEach((s) => {
      const v = s.value;
      s.querySelectorAll("option:not([disabled])").forEach((o) => o.remove());
      profiles.filter((p) => p.enabled).forEach((p) => s.insertAdjacentHTML("beforeend", `<option value="${esc(p.code)}">${esc(p.label)}</option>`));
      s.value = profiles.some((p) => p.code === v && p.enabled) ? v : s.querySelector("[disabled]") ? "" : profiles.find((p) => p.enabled)?.code || "";
    });
  }

  function modal(html) {
    document.querySelector(".hm")?.remove();
    const el = document.createElement("div");
    el.className = "hm"; el.dataset.live = "";
    el.innerHTML = html;
    document.body.append(el);
    el.addEventListener("click", (e) => { if (e.target === el || e.target.closest("[data-hm-x]")) { el.querySelectorAll("input[type=password]").forEach((i) => { i.value = ""; }); el.remove(); } });
    return el.querySelector("form");
  }
  const failer = (form) => (name, msg) => {
    const i = form.elements[name], b = i.closest("label").querySelector(".field-error");
    i.setAttribute("aria-invalid", "true"); b.hidden = false; b.textContent = msg; i.focus();
  };
  const clear = (form) => { form.querySelectorAll(".field-error").forEach((x) => { x.hidden = true; }); form.querySelectorAll("[aria-invalid]").forEach((x) => x.removeAttribute("aria-invalid")); };

  function keyDialog(k) {
    const p = P[k], c = conn[k];
    const form = modal(`<form class="hm-box" role="dialog" aria-modal="true" aria-label="${c ? "Replace" : "Add"} ${p.name} API key" novalidate autocomplete="off">
      <header><div><h2>${c ? "Replace" : "Add"} ${p.name} API key</h2><p class="sub">${p.by}</p></div><button type="button" class="icon-btn" data-hm-x aria-label="Close">&#x2715;</button></header>
      <div class="hm-body">
        <label class="hm-f wide"><span>API key</span><input name="key" type="password" autocomplete="new-password" spellcheck="false" required><small class="sub">${p.hint}</small><small class="field-error" hidden></small></label>
        ${p.url ? `<label class="hm-f wide"><span>Base URL</span><input name="url" value="${esc(c?.url || "https://api.openai.com/v1")}" spellcheck="false"><small class="sub">Leave as is for OpenAI. For another OpenAI-style service, its address ending in /v1.</small><small class="field-error" hidden></small></label>` : ""}
        <div class="wide mp-warn"><b>What happens next</b><ul>
          <li>The key is sent once to the server, stored encrypted and never shown again. Only its last 4 characters stay visible.</li>
          <li>The server then asks ${p.by.split(",")[0]} which models this key can use, and you choose one for a profile.</li>
          <li>Questions and the company data they cite go to ${p.by.split(",")[0]} when a profile using this key answers.</li></ul></div>
      </div>
      <footer><span class="spacer"></span><button type="button" data-hm-x>Cancel</button><button class="primary">Save key</button></footer></form>`);
    form.elements.key.focus();
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); clear(form);
      const fail = failer(form), key = form.elements.key.value.trim();
      if (!key) return fail("key", "Paste the API key.");
      if (!p.ok(key)) return fail("key", `This does not look like a ${p.name} key. ${p.hint}`);
      let url = "";
      if (p.url) {
        url = form.elements.url.value.trim().replace(/\/+$/, "");
        let u = null; try { u = new URL(url); } catch { /* not a URL */ }
        if (!u || u.username || u.password || !(u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)))) return fail("url", "Use an https:// address without a user name or password in it (http:// only for localhost).");
      }
      conn[k] = { last4: key.slice(-4), by: ME, at: Date.now(), url };
      form.elements.key.value = "";   // forget it at once
      save();
      const btn = form.querySelector("button.primary"); btn.disabled = true; btn.textContent = "Checking models...";
      const f = await discover(k);
      form.closest(".hm").remove(); draw();
      toast(`${p.name} key ending ${conn[k].last4} saved. ${f.models.length} models offered.`);
      if (!profiles.some((x) => x.provider === k)) profileDialog(null, k);
    });
  }

  function profileDialog(code, provider) {
    const cur = profiles.find((x) => x.code === code);
    const pv = cur?.provider || provider || "ollama";
    const form = modal(`<form class="hm-box" role="dialog" aria-modal="true" aria-label="${cur ? "Edit" : "Add"} model profile" novalidate>
      <header><div><h2>${cur ? `Edit ${esc(cur.label)}` : "Add model profile"}</h2><p class="sub">${cur ? `Code <span class="mono">${esc(cur.code)}</span> stays the same, so routing keeps working.` : "Name it after what it is for, not after the model."}</p></div><button type="button" class="icon-btn" data-hm-x aria-label="Close">&#x2715;</button></header>
      <div class="hm-body">
        <label class="hm-f wide"><span>Profile name</span><input name="label" maxlength="40" value="${esc(cur?.label || "")}" placeholder="For example: Fast answers, Long documents, Legal review" required><small class="sub" data-code>${cur ? "" : "Code: "}</small><small class="field-error" hidden></small></label>
        <label class="hm-f"><span>Provider</span><select name="provider">${Object.entries(P).map(([k, p]) => `<option value="${k}"${k === pv ? " selected" : ""}${usable(k) || k === cur?.provider ? "" : " disabled"}>${p.name}${usable(k) ? "" : p.local ? " (not set up)" : " (no key yet)"}</option>`).join("")}</select></label>
        <label class="hm-f"><span>Purpose</span><select name="purpose">${PURPOSES.map((x) => `<option${x === (cur?.purpose || "General work") ? " selected" : ""}>${x}</option>`).join("")}</select></label>
        <label class="hm-f wide"><span>Model</span><input name="model" list="mp-models" value="${esc(cur?.model || "")}" spellcheck="false" autocomplete="off" placeholder="Pick from the list or type the name" required><datalist id="mp-models"></datalist>
          <small class="sub mp-avail"></small><small class="field-error" hidden></small></label>
        <label class="hm-f"><span>Longest answer, in tokens</span><input name="max" type="number" min="64" max="32000" value="${cur?.maxTokens || 1500}"><small class="field-error" hidden></small></label>
      </div>
      <footer><span class="spacer"></span><button type="button" data-hm-x>Cancel</button><button class="primary">${cur ? "Save profile" : "Add profile"}</button></footer></form>`);
    const E = form.elements;
    const codeFor = (label) => { let c = slug(label) || "profile", n = 2; const base = c; while (profiles.some((x) => x.code === c && x !== cur)) c = `${base}_${n++}`; return c; };
    const avail = () => {
      const k = E.provider.value, f = found[k], box = form.querySelector(".mp-avail");
      form.querySelector("#mp-models").innerHTML = (f?.models || []).map((m) => `<option value="${esc(m)}">`).join("");
      const typed = E.model.value.trim(), listed = f?.models.includes(typed);
      box.innerHTML = `${f ? `${f.models.length} offered by ${P[k].name}, checked ${when(f.at)}.` : `Not checked yet.`} <button type="button" class="linkish" data-recheck>Check again</button>${typed && f?.models.length && !listed ? `<br><b>${esc(typed)}</b> is not in ${P[k].name}'s list. You can still save it; use Test to see if the provider accepts it.` : ""}`;
    };
    const showCode = () => { if (!cur) form.querySelector("[data-code]").innerHTML = E.label.value.trim() ? `Code: <span class="mono">${codeFor(E.label.value)}</span>. It never changes, even if you rename the profile or switch the model.` : "A code is made from the name. It never changes."; };
    E.provider.addEventListener("change", () => { E.model.value = ""; avail(); });
    E.model.addEventListener("input", avail);
    E.label.addEventListener("input", showCode);
    form.addEventListener("click", async (e) => {
      if (!e.target.closest("[data-recheck]")) return;
      e.target.textContent = "Checking...";
      await discover(E.provider.value); avail(); draw();
    });
    avail(); showCode(); (cur ? E.model : E.label).focus();
    form.addEventListener("submit", (e) => {
      e.preventDefault(); clear(form);
      const fail = failer(form), label = E.label.value.trim(), model = E.model.value.trim(), max = Number(E.max.value);
      if (label.length < 2) return fail("label", "Give the profile a name of at least 2 characters.");
      if (profiles.some((x) => x !== cur && x.label.toLowerCase() === label.toLowerCase())) return fail("label", `There is already a profile called "${label}".`);
      if (!model) return fail("model", "Pick a model from the list or type its name.");
      if (!/^[\w.:/@-]{1,120}$/.test(model)) return fail("model", "Model names use letters, digits and . : / @ - _ only.");
      if (!(max >= 64 && max <= 32000)) return fail("max", "Use a number from 64 to 32000.");
      const data = { label, provider: E.provider.value, model, purpose: E.purpose.value, maxTokens: max, wasListed: !!found[E.provider.value]?.models.includes(model), checked: Date.now() };
      if (cur) Object.assign(cur, data);
      else profiles.push({ code: codeFor(label), fallback: "", enabled: true, ...data });
      save(); form.closest(".hm").remove(); drawProfiles();
      toast(cur ? `${label} now uses ${model}. Everything routed to it uses the new model.` : `${label} added. Route work to it under Routing.`);
    });
  }

  function toast(text) {
    document.querySelector(".flow-note")?.remove();
    const n = Object.assign(document.createElement("div"), { className: "flow-note", textContent: text });
    n.setAttribute("role", "status"); document.body.append(n); setTimeout(() => n.remove(), 4000);
  }

  document.addEventListener("click", async (e) => {
    const c = (s) => e.target.closest(s);
    if (c(".hm")) return;
    if (c("[data-add]")) return keyDialog(c("[data-add]").dataset.add);
    if (c("[data-prof-new]")) return profileDialog();
    if (c("[data-prof-edit]")) return profileDialog(c("[data-prof-edit]").dataset.profEdit);
    if (c("[data-refresh]")) {
      const k = c("[data-refresh]").dataset.refresh, before = found[k]?.models || [];
      c("[data-refresh]").textContent = "Checking...";
      const f = await discover(k); draw();
      const added = f.models.filter((m) => !before.includes(m)), gone = before.filter((m) => !f.models.includes(m));
      return toast(`${P[k].name}: ${f.models.length} models offered.${added.length ? ` New: ${added.join(", ")}.` : ""}${gone.length ? ` No longer offered: ${gone.join(", ")}.` : ""}${!added.length && !gone.length ? " No change." : ""}`);
    }
    if (c("[data-toggle]")) { const p = profiles.find((x) => x.code === c("[data-toggle]").dataset.toggle); p.enabled = !p.enabled; save(); return drawProfiles(); }
    if (c("[data-test]")) {
      const p = profiles.find((x) => x.code === c("[data-test]").dataset.test), [, text] = state(p);
      return toast(text !== "enabled" && text !== "model not offered" ? `Not sent: ${text}.` : `In the app the server sends a short test prompt to ${p.provider}: ${p.model} and shows the time taken, or a safe error code if the provider refuses the model. This design sends nothing.`);
    }
    if (c("[data-prof-rm]")) {
      const p = profiles.find((x) => x.code === c("[data-prof-rm]").dataset.profRm);
      if (!confirm(`Remove the profile ${p.label}? Work routed to it goes to the company default.`)) return;
      profiles = profiles.filter((x) => x !== p); profiles.forEach((x) => { if (x.fallback === p.code) x.fallback = ""; });
      save(); return drawProfiles();
    }
    if (c("[data-rm]")) {
      const k = c("[data-rm]").dataset.rm;
      if (!confirm(`Remove the ${P[k].name} key ending ${conn[k].last4}? Profiles using it stop answering and use their fallback.`)) return;
      delete conn[k]; delete found[k]; save(); draw(); return toast(`${P[k].name} key removed.`);
    }
  });
  table.addEventListener("change", (e) => { const s = e.target.closest("[data-fb]"); if (s) { profiles.find((x) => x.code === s.dataset.fb).fallback = s.value; save(); } });
  addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelector(".hm [data-hm-x]")?.click(); });
  draw();
})();
