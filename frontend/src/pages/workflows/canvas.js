// @ts-nocheck
/* n8n-style workflow editor (ported from design-mockups/pages/canvas.js).
   - Workflows list, editor and executions; workflows, versions, runs and custom nodes are saved on the server,
     private to you. Unsaved changes are kept as a draft in this browser.
   - Nodes really run: each node takes a list of items (JSON objects) and passes its output on.
   - Templates to start from, and custom nodes with your own symbol, fields and code.
   Code (built-in Code node and custom nodes) runs in a separate worker with a time limit; the server sends the
   worker with a policy that blocks every network request, so code works only on the items it is given.
   Actions go through the normal API with your own permissions: Send message posts in Messages, Create Work Hub
   task adds a task. */
export function mountEditor(page, deps) {
  const cleanups = [];
  /* ---------- Icons ---------- */
  const ICONS = {
    bolt: "M13 3 5 13.5h6L10 21l8-10.5h-6z", clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 7v5l3 2",
    hook: "M9.5 8.5a3 3 0 1 1 4.6 2.5L17 16M7 13.5 4.5 18a3 3 0 1 0 5.5 1.5h6.5M16.5 19.5a3 3 0 1 0 0-6", form: "M5 3h14v18H5zM8 8h8M8 12h8M8 16h5",
    cart: "M3 4h2l2.4 10.5h10.2L20 7H6.2M9 19.5h.01M17 19.5h.01", calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4", check: "m5 12.5 4.5 4.5L19 7.5",
    branch: "M4 12h6l5-6h5M10 12l5 6h5M17 3l3 3-3 3M17 15l3 3-3 3", chat: "M4 5h16v11H9l-5 4z", mail: "M3 6h18v12H3zM3 7l9 6 9-6",
    task: "M9 12l2 2 4-4M5 4h14v16H5z", globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18",
    hourglass: "M6 3h12M6 21h12M7 3c0 6 10 4 10 9s-10 3-10 9M17 3c0 6-10 4-10 9s10 3 10 9", pencil: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
    code: "M8.5 8 4.5 12l4 4M15.5 8l4 4-4 4", db: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    user: "M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M5 20c.6-3.6 3.3-5.5 7-5.5s6.4 1.9 7 5.5", shield: "m12 3 8 3.5V12c0 4.5-3.5 8-8 9.5C7.5 20 4 16.5 4 12V6.5zM8.5 12l2.5 2.5 4.5-5",
    doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6", chart: "M5 20h14M8 16v-5M12 16V6M16 16v-8", bell: "M6 16v-5a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
    box: "M3 7.5 12 3l9 4.5v9L12 21l-9-4.5zM3 7.5l9 4.5 9-4.5M12 12v9", star: "m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z",
    cog: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1",
    money: "M3 6h18v12H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 9v.01M18 15v.01", truck: "M2 6h12v10H2zM14 10h4l3 3v3h-7M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4M17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4",
    key: "M15 9a4 4 0 1 1-3 3.9L4 21M7 18l2 2M9.5 15.5l2 2", flag: "M5 21V4M5 4h11l-2 4 2 4H5",
    users: "M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M2.5 20c.5-3.5 3.2-5.5 6.5-5.5s6 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5c2 .6 3.2 2.5 3.5 5.5",
    filter: "M3 5h18l-7 8v6l-4 2v-8z", lock: "M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11",
  };
  const UI = {
    play: "M7 4.5v15l12-7.5z", trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13", plus: "M12 5v14M5 12h14", x: "M6 6l12 12M18 6 6 18",
    edit: "M4 20h4L19 9l-4-4L4 16z", copy: "M8 8h12v12H8zM4 16V4h12",
  };
  const svg = (d, cls = "") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const uid = () => Math.random().toString(36).slice(2, 9);
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; /* storage full or blocked */ } };

  /* ---------- Expressions: {{ $json.field }}, {{ $json.a.b }}, {{ $now }}, {{ $today }} ---------- */
  const lookup = (path, item) => path.split(".").reduce((v, k) => (v == null ? undefined : v[k]), item);
  const resolve = (text, item) => String(text ?? "").replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, ex) => {
    if (ex === "$now") return new Date().toISOString();
    if (ex === "$today") return new Date().toISOString().slice(0, 10);
    if (ex.startsWith("$json")) { const v = lookup(ex.replace(/^\$json\.?/, ""), item); return v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v); }
    return "";
  });
  const json = (text, fallback = []) => { try { return JSON.parse(text); } catch { throw new Error("The JSON is not valid. Check commas and quotes."); } };
  const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]).map((x) => (x && typeof x === "object" ? x : { value: x }));

  /* ---------- Sandboxed code ---------- */
  function sandbox(code, items, params, ms = 3000) {
    return new Promise((done, fail) => {
      const w = new Worker("/workflow-worker.js");
      const timer = setTimeout(() => { w.terminate(); fail(new Error(`The code ran longer than ${ms / 1000} seconds and was stopped.`)); }, ms);
      w.onmessage = (e) => { clearTimeout(timer); w.terminate(); e.data.ok ? done(e.data) : fail(new Error(e.data.error)); };
      w.onerror = (e) => { clearTimeout(timer); w.terminate(); fail(new Error(e.message || "The code could not run.")); };
      w.postMessage({ code, items, params });
    });
  }

  /* ---------- Directory used by nodes ---------- */
  const PEOPLE = deps.people.length ? deps.people : ["(nobody yet)"];
  const CHANNELS = deps.channels.length ? deps.channels : ["(no channels)"];
  const PROJECTS = deps.projects.length ? deps.projects : ["(no projects)"];
  const ME = deps.me;
  // Templates name a channel; someone outside that team gets the first channel they can post in instead.
  const pick = (c) => (CHANNELS.includes(c) ? c : CHANNELS[0]);

  /* ---------- Built-in node types ---------- */
  const SAMPLE_PURCHASE = '[\n  { "item": "Torque calibration rig", "amount": 6400, "department": "Engineering", "requester": "Jonas Becker" }\n]';
  const T = {
    manual: { group: "Triggers", name: "When clicking Test workflow", icon: "bolt", trigger: true, desc: "Starts when you press Test workflow",
      params: [{ k: "data", l: "Test data (a JSON list of items)", t: "json", d: SAMPLE_PURCHASE }], run: (_, p) => list(json(p.data)) },
    schedule: { group: "Triggers", name: "On a schedule", icon: "clock", trigger: true, desc: "Every weekday, day, week, or every minute",
      params: [{ k: "every", l: "Runs every", t: "select", o: ["Weekday", "Day", "Week on Monday", "Minute (to try it out)"], d: "Weekday" }, { k: "at", l: "At", t: "text", d: "09:00" }],
      run: (_, p) => [{ firedAt: new Date().toISOString(), every: p.every, at: p.at }] },
    webhook: { group: "Triggers", name: "Webhook", icon: "hook", trigger: true, desc: "Another system calls a URL",
      params: [{ k: "method", l: "Method", t: "select", o: ["POST", "GET"], d: "POST" }, { k: "path", l: "Path", t: "text", d: "invoices" }, { k: "body", l: "Test body (JSON)", t: "json", d: '{ "supplier": "Kessler Tools", "total": 7200, "invoice": "INV-2291" }' }],
      run: (_, p) => list(json(p.body)) },
    form: { group: "Triggers", name: "Form submitted", icon: "form", trigger: true, desc: "Someone fills in a form",
      params: [{ k: "title", l: "Form title", t: "text", d: "New starter" }, { k: "fields", l: "Fields, one per line", t: "textarea", d: "Name\nRole\nDepartment\nStart date" }, { k: "test", l: "Test answers (JSON)", t: "json", d: '{ "Name": "Noah Klein", "Role": "Engineer", "Department": "Engineering", "Start date": "2027-01-04" }' }],
      run: (_, p) => list(json(p.test)) },
    purchase: { group: "Triggers", name: "Purchase request submitted", icon: "cart", trigger: true, desc: "An employee asks to buy something",
      params: [{ k: "test", l: "Test request (JSON)", t: "json", d: SAMPLE_PURCHASE }], run: (_, p) => list(json(p.test)) },
    leave: { group: "Triggers", name: "Leave request submitted", icon: "calendar", trigger: true, desc: "An employee asks for time off",
      params: [{ k: "test", l: "Test request (JSON)", t: "json", d: '{ "employee": "Jonas Becker", "from": "2026-12-22", "to": "2026-12-23", "days": 2, "lead": "Lena Weber" }' }], run: (_, p) => list(json(p.test)) },

    approval: { group: "Abteilo", name: "Ask for approval", icon: "shield", outputs: ["approved", "rejected"], desc: "Waits for a decision, then continues",
      params: [{ k: "who", l: "Who decides", t: "select", o: ["Finance approver", "Department lead", "Company owner", "A specific person"], d: "Finance approver" },
        { k: "person", l: "Person (if a specific person)", t: "select", o: PEOPLE, d: PEOPLE[0] },
        { k: "note", l: "Message to the person deciding", t: "textarea", d: "Please review {{ $json.item }} for {{ $json.amount }} EUR." },
        { k: "test", l: "During a test run", t: "select", o: ["Ask me", "Approve automatically", "Reject automatically"], d: "Ask me" }],
      run: async (items, p, ctx) => {
        const out = { approved: [], rejected: [] };
        for (const item of items) {
          const who = p.who === "A specific person" ? p.person : p.who;
          const yes = p.test === "Approve automatically" ? true : p.test === "Reject automatically" ? false : await ctx.ask(who, resolve(p.note, item), item);
          out[yes ? "approved" : "rejected"].push({ ...item, decision: yes ? "approved" : "rejected", decidedBy: who, decidedAt: new Date().toISOString() });
        }
        return out;
      } },
    message: { group: "Abteilo", name: "Send message", icon: "chat", desc: "Posts in Messages, to a channel or a person",
      params: [{ k: "to", l: "To", t: "select", o: [...CHANNELS, ...PEOPLE.filter((x) => x !== ME)], d: CHANNELS.includes("#finance") ? "#finance" : CHANNELS[0] }, { k: "text", l: "Message", t: "textarea", d: "{{ $json.item }} was {{ $json.decision }}." }],
      run: async (items, p) => {
        const out = [];
        for (const item of items.slice(0, 50)) { const text = resolve(p.text, item); await deps.sendMessage(p.to, text); out.push({ ...item, sentTo: p.to, message: text }); }
        return out;
      } },
    task: { group: "Abteilo", name: "Create Work Hub task", icon: "task", desc: "Adds a task to a project",
      params: [{ k: "project", l: "Project", t: "select", o: PROJECTS, d: PROJECTS[0] }, { k: "title", l: "Task title", t: "text", d: "Follow up: {{ $json.item }}" },
        { k: "who", l: "Assignee", t: "select", o: ["Unassigned", ...PEOPLE], d: "Unassigned" }, { k: "pri", l: "Priority", t: "select", o: ["Highest", "High", "Medium", "Low", "Lowest"], d: "Medium" },
        { k: "days", l: "Due in (days)", t: "number", d: "5" }],
      run: async (items, p) => {
        const out = [];
        for (const item of items.slice(0, 50)) {
          const due = new Date(Date.now() + Number(p.days || 0) * 864e5).toISOString().slice(0, 10), title = resolve(p.title, item);
          const key = await deps.createTask({ project: p.project, title, who: p.who === "Unassigned" ? "" : p.who, pri: p.pri, due });
          out.push({ ...item, task: { project: p.project, key, title, due } });
        }
        return out;
      } },
    email: { group: "Actions", name: "Send email", icon: "mail", desc: "Sends an email from the company account",
      params: [{ k: "to", l: "To", t: "text", d: "{{ $json.requester }}" }, { k: "subject", l: "Subject", t: "text", d: "Your request: {{ $json.item }}" }, { k: "body", l: "Text", t: "textarea", d: "Hello,\n\nyour request was {{ $json.decision }}.\n" }],
      run: (items, p) => items.map((item) => ({ ...item, email: { to: resolve(p.to, item), subject: resolve(p.subject, item), body: resolve(p.body, item), status: "Written, not sent: no mail server is connected to this company yet" } })) },
    http: { group: "Actions", name: "HTTP request", icon: "globe", desc: "Reads data from an Abteilo API address",
      params: [{ k: "url", l: "Address (on this site, for example /api/engineering/hub)", t: "text", d: "/api/engineering/hub" }, { k: "path", l: "Take the list from this field (optional)", t: "text", d: "projects" }],
      run: async (items, p) => {
        const url = resolve(p.url, items[0] || {}).trim();
        if (!url) throw new Error("Set an address first.");
        // Only this site's own API, read-only and with your own permissions: the browser blocks other sites anyway.
        if (!/^\/api\/[A-Za-z0-9/_.?=&%-]*$/.test(url)) throw new Error("Use an address of this site's API, starting with /api/.");
        const res = await fetch(url, { credentials: "same-origin" });
        if (!res.ok) throw new Error(`The server answered ${res.status}.`);
        let data = await res.json();
        if (p.path) data = lookup(p.path, data);
        return list(data);
      } },

    if: { group: "Flow", name: "If", icon: "branch", outputs: ["true", "false"], desc: "Sends each item one way or the other",
      params: [{ k: "field", l: "Value", t: "text", d: "{{ $json.amount }}" }, { k: "op", l: "Is", t: "select", o: ["greater or equal", "greater than", "less than", "equal to", "not equal to", "contains", "empty", "not empty"], d: "greater or equal" }, { k: "value", l: "Compare with", t: "text", d: "2000" }],
      run: (items, p) => {
        const out = { true: [], false: [] };
        for (const item of items) {
          const a = resolve(p.field, item), b = resolve(p.value, item), na = Number(a), nb = Number(b), num = a !== "" && b !== "" && !isNaN(na) && !isNaN(nb);
          const ok = { "greater or equal": num ? na >= nb : a >= b, "greater than": num ? na > nb : a > b, "less than": num ? na < nb : a < b, "equal to": a === b, "not equal to": a !== b,
            contains: a.toLowerCase().includes(b.toLowerCase()), empty: a === "", "not empty": a !== "" }[p.op];
          out[ok ? "true" : "false"].push(item);
        }
        return out;
      } },
    filter: { group: "Flow", name: "Filter", icon: "filter", desc: "Keeps only items that match",
      params: [{ k: "field", l: "Keep items where", t: "text", d: "{{ $json.status }}" }, { k: "value", l: "is", t: "text", d: "blocked" }],
      run: (items, p) => items.filter((item) => resolve(p.field, item) === resolve(p.value, item)) },
    wait: { group: "Flow", name: "Wait", icon: "hourglass", desc: "Pauses before the next step",
      params: [{ k: "s", l: "Seconds (up to 30 here)", t: "number", d: "2" }], run: async (items, p) => { await sleep(Math.min(30, Math.max(0, Number(p.s) || 0)) * 1000); return items; } },

    set: { group: "Data", name: "Edit fields", icon: "pencil", desc: "Adds or changes fields on each item",
      params: [{ k: "fields", l: "Fields, one per line: name = value", t: "textarea", d: "status = checked\ncheckedAt = {{ $now }}" }, { k: "keep", l: "Other fields", t: "select", o: ["Keep them", "Drop them"], d: "Keep them" }],
      run: (items, p) => items.map((item) => {
        const out = p.keep === "Keep them" ? { ...item } : {};
        for (const line of String(p.fields).split("\n")) {
          const at = line.indexOf("=");
          if (at < 1) continue;
          const v = resolve(line.slice(at + 1).trim(), item);
          out[line.slice(0, at).trim()] = v !== "" && !isNaN(Number(v)) ? Number(v) : v;
        }
        return out;
      }) },
    code: { group: "Data", name: "Code", icon: "code", desc: "Your own JavaScript",
      params: [{ k: "code", l: "JavaScript. items is a list of objects; return a list.", t: "code", d: "// Add 19% VAT to every item.\nreturn items.map((item) => ({ ...item, withVat: Math.round(item.amount * 1.19) }));" }],
      run: async (items, p, ctx) => { const r = await sandbox(p.code, items, {}); r.logs.forEach((l) => ctx.log(l)); return list(r.out); } },
  };
  const GROUPS = ["Triggers", "Abteilo", "Actions", "Flow", "Data", "Custom"];
  const COLOR = { Triggers: "#e8833a", Abteilo: "var(--accent)", Actions: "#3b82d8", Flow: "#2f9e6b", Data: "#9b5de5", Custom: "#d6457a" };

  /* ---------- Custom nodes ---------- */
  let custom = deps.customNodes.map((c) => ({ ...c, fields: c.fields.map((f) => ({ ...f })) }));
  function registerCustom() {
    for (const k of Object.keys(T)) if (T[k].custom) delete T[k];
    for (const c of custom) {
      T["c-" + c.id] = { group: "Custom", custom: c, name: c.name, icon: c.icon, image: c.image, color: c.color, desc: c.desc || "Custom node",
        outputs: c.outputs?.length ? c.outputs : undefined, trigger: false,
        params: (c.fields || []).map((f) => ({ k: f.key, l: f.label, t: f.type, d: f.def, o: f.type === "select" ? String(f.options || "").split(",").map((s) => s.trim()).filter(Boolean) : undefined })),
        run: async (items, p, ctx) => {
          const resolved = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === "string" ? resolve(v, items[0] || {}) : v]));
          const r = await sandbox(c.code, items, resolved);
          r.logs.forEach((l) => ctx.log(l));
          const outs = c.outputs?.length ? c.outputs : ["main"];
          if (Array.isArray(r.out)) return { [outs[0]]: list(r.out) };
          return Object.fromEntries(outs.map((o) => [o, list(r.out[o] || [])]));
        } };
    }
  }
  registerCustom();

  /* ---------- Templates ---------- */
  const N = (id, type, x, y, p = {}, name) => ({ id, type, x, y, name: name || T[type].name, p });
  const TEMPLATES = [
    { id: "purchase", name: "Purchase approval", desc: "Finance reviews every purchase; from 2,000 EUR the department lead signs too. The requester hears the result.",
      graph: { nodes: [N(1, "purchase", 0, 140), N(2, "approval", 220, 140, {}, "Finance review"), N(3, "if", 460, 60, {}, "2,000 EUR or more?"),
        N(4, "approval", 700, -20, { who: "Department lead", note: "{{ $json.item }} ({{ $json.amount }} EUR) passed finance. Please sign." }, "Lead sign-off"),
        N(5, "message", 950, 60, { to: pick("#finance"), text: "Approved: {{ $json.item }} for {{ $json.amount }} EUR ({{ $json.department }})." }, "Tell finance"),
        N(6, "email", 700, 300, { subject: "Not approved: {{ $json.item }}", body: "Hello {{ $json.requester }},\n\nyour request was not approved.\n" }, "Tell the requester")],
        edges: [[1, "main", 2], [2, "approved", 3], [2, "rejected", 6], [3, "true", 4], [3, "false", 5], [4, "approved", 5], [4, "rejected", 6]] } },
    { id: "leave", name: "Leave request", desc: "The team lead decides. Approved leave books a cover task and tells the team.",
      graph: { nodes: [N(1, "leave", 0, 120), N(2, "approval", 220, 120, { who: "Department lead", note: "{{ $json.employee }} asks for {{ $json.days }} days from {{ $json.from }}." }, "Lead decides"),
        N(3, "task", 470, 20, { project: PROJECTS[0], title: "Plan cover for {{ $json.employee }} ({{ $json.from }} to {{ $json.to }})", who: "Lena Weber", pri: "High", days: "2" }, "Plan cover"),
        N(4, "message", 700, 20, { to: pick("#engineering"), text: "{{ $json.employee }} is off from {{ $json.from }} to {{ $json.to }}." }, "Tell the team"),
        N(5, "email", 470, 240, { to: "{{ $json.employee }}", subject: "Leave not approved", body: "Hello {{ $json.employee }},\n\nyour leave was not approved this time.\n" }, "Tell the employee")],
        edges: [[1, "main", 2], [2, "approved", 3], [3, "main", 4], [2, "rejected", 5]] } },
    { id: "starter", name: "New starter access", desc: "A form for new starters creates the IT access tasks and welcomes them.",
      graph: { nodes: [N(1, "form", 0, 120), N(2, "code", 230, 120, { code: "// One task per system the role needs.\nconst systems = { Engineer: ['Laptop', 'Git', 'Test bench'], default: ['Laptop', 'Email'] };\nreturn items.flatMap((p) => (systems[p.Role] || systems.default).map((s) => ({ ...p, system: s })));" }, "List the access"),
        N(3, "task", 460, 120, { project: PROJECTS[0], title: "Give {{ $json.Name }} access to {{ $json.system }}", who: "Tim Schulz", pri: "High", days: "3" }, "IT task per system"),
        N(4, "message", 690, 120, { to: pick("#human-resources"), text: "Access requested for {{ $json.Name }}: {{ $json.system }}." }, "Tell onboarding")],
        edges: [[1, "main", 2], [2, "main", 3], [3, "main", 4]] } },
    { id: "report", name: "Weekly project report", desc: "Every Monday: read the Work Hub projects, keep the blocked ones and post them to the team.",
      graph: { nodes: [N(1, "schedule", 0, 120, { every: "Week on Monday", at: "09:00" }), N(2, "http", 220, 120, {}, "Get projects"), N(3, "filter", 440, 120, {}, "Only blocked"),
        N(4, "message", 660, 120, { to: pick("#engineering"), text: "Blocked: {{ $json.code }} {{ $json.name }}, lead {{ $json.lead_name }}." }, "Post to engineering")],
        edges: [[1, "main", 2], [2, "main", 3], [3, "main", 4]] } },
    { id: "invoice", name: "Invoice check", desc: "Invoices arrive by webhook. Large ones need the owner; small ones are marked approved.",
      graph: { nodes: [N(1, "webhook", 0, 120), N(2, "if", 220, 120, { field: "{{ $json.total }}", op: "greater than", value: "5000" }, "Over 5,000 EUR?"),
        N(3, "approval", 450, 30, { who: "Company owner", note: "Invoice {{ $json.invoice }} from {{ $json.supplier }}: {{ $json.total }} EUR." }, "Owner approves"),
        N(4, "set", 450, 240, { fields: "decision = approved\ndecidedBy = rule: under 5,000 EUR" }, "Mark approved"),
        N(5, "message", 690, 120, { to: pick("#finance"), text: "Invoice {{ $json.invoice }} ({{ $json.total }} EUR): {{ $json.decision }}." }, "Tell finance")],
        edges: [[1, "main", 2], [2, "true", 3], [2, "false", 4], [3, "approved", 5], [3, "rejected", 5], [4, "main", 5]] } },
    { id: "standup", name: "Daily stand-up reminder", desc: "Every weekday at 9:50, a reminder in the engineering channel.",
      graph: { nodes: [N(1, "schedule", 0, 100, { every: "Weekday", at: "09:50" }), N(2, "message", 240, 100, { to: pick("#engineering"), text: "Stand-up in 10 minutes." }, "Remind the team")],
        edges: [[1, "main", 2]] } },
  ];

  /* ---------- Saved workflows ---------- */
  const fromServer = (f) => ({ id: f.id, name: f.name, active: f.active, updated: Date.parse(f.updated_at), graph: f.graph, execs: null, lastRun: f.last_run });
  let flows = deps.flows.map(fromServer);
  let wf = null, g = null, dirty = false, undo = [], name = "", restored = null;
  /* Unsaved changes are kept as a draft in this browser, one per workflow ("new" for one never saved),
     so leaving the page or reloading never loses work. Saving clears the draft. */
  const DRAFTS = `wf-drafts.${deps.userId}`;
  let drafts = load(DRAFTS, {});
  const dkey = () => wf.id || "new";
  const keepDrafts = () => keep(DRAFTS, drafts);
  function stash() {
    if (!wf || !dirty) return;
    drafts[dkey()] = { name, graph: g, active: !!wf.active, at: Date.now() };
    keepDrafts();
  }
  function dropDraft(k = dkey()) { if (drafts[k]) { delete drafts[k]; keepDrafts(); } }
  function open(flow, { resume = true } = {}) {
    wf = flow; g = clone(flow.graph); name = flow.name || ""; dirty = !flow.id || !flows.includes(flow); undo = []; selected = null; run = { nodes: {}, edges: {} }; restored = null;
    const d = drafts[flow.id || "new"];
    if (resume && d && flow.id && d.at > (flow.updated || 0)) { g = clone(d.graph); name = d.name; dirty = true; restored = d.at; }
    if (!flow.id && !resume) dropDraft("new");
    try { sessionStorage.setItem("wf-open", flow.id || ""); } catch { /* storage blocked */ }
    if (flow.id && !flow.execs) deps.api.get(`/api/automations/${flow.id}/runs`).then((r) => { flow.execs = r.map(fromRun); if (wf === flow && tab === "executions") executions(); }).catch(() => undefined);
  }
  const fromRun = (r) => ({ id: r.id, at: Date.parse(r.started_at), ms: r.ms, mode: r.mode, status: r.status, nodes: r.nodes });
  const node = (id) => g.nodes.find((x) => x.id === id);
  const def = (n) => T[n.type] || { name: "Missing node", icon: "box", group: "Custom", params: [], run: () => { throw new Error("This custom node was deleted."); } };
  const outs = (n) => def(n).outputs || ["main"];
  const params = (n) => Object.fromEntries((def(n).params || []).map((p) => [p.k, n.p?.[p.k] ?? p.d ?? ""]));
  const change = () => { undo.push(JSON.stringify(g)); if (undo.length > 40) undo.shift(); dirty = true; };

  /* ---------- Layout ---------- */
  const W = 100, H = 100;
  const portY = (n, o) => { const l = outs(n), i = Math.max(0, l.indexOf(o)); return n.y + (H * (i + 1)) / (l.length + 1); };
  const from = (n, o) => [n.x + W, portY(n, o)];
  const to = (n) => [n.x, n.y + H / 2];
  const curve = ([x1, y1], [x2, y2]) => {
    if (x2 > x1 + 30) { const c = Math.max(40, (x2 - x1) / 2); return `M${x1} ${y1} C${x1 + c} ${y1} ${x2 - c} ${y2} ${x2} ${y2}`; }
    const dy = y2 > y1 ? 70 : -70, mid = (y1 + y2) / 2 + (Math.abs(y2 - y1) < 60 ? dy : 0);
    return `M${x1} ${y1} C${x1 + 70} ${y1} ${x1 + 70} ${mid} ${(x1 + x2) / 2} ${mid} S${x2 - 70} ${y2} ${x2} ${y2}`;
  };
  const view = { x: 60, y: 60, z: 1 };
  let selected = null, run = { nodes: {}, edges: {} }, running = false, tab = "editor";

  /* ---------- Shell ---------- */
  page.dataset.live = "";
  page.classList.add("wf-page");
  page.innerHTML = `<div class="wf">
    <header class="wf-top"><nav class="wf-crumbs"><button data-home class="link">Workflows</button><span>/</span><input class="wf-name" aria-label="Workflow name" maxlength="80"></nav>
      <span class="wf-saved"></span><span class="spacer"></span>
      <label class="switch" title="Active workflows run on their trigger"><input type="checkbox" data-active><span></span>Active</label>
      <button data-history title="Earlier saved versions">History</button><button data-templates>Templates</button><button class="primary" data-save title="Save (Ctrl S)">Save</button></header>
    <p class="wf-restored" role="status" hidden></p>
    <div class="tabs wf-tabs" role="tablist"><button role="tab" data-tab="editor">Editor</button><button role="tab" data-tab="executions">Executions</button></div>
    <section class="wf-editor"><div class="n8n"><div class="n8n-view"><div class="n8n-plane"></div></div>
      <div class="n8n-empty" hidden><button data-first>${svg(UI.plus)}<b>Add first step</b><small>Choose what starts this workflow</small></button></div>
      <button class="n8n-add" data-add title="Add a node (Tab)">${svg(UI.plus)}</button>
      <div class="n8n-tools"><button data-z="1.15" aria-label="Zoom in">+</button><button data-z="0.87" aria-label="Zoom out">-</button><button data-fit>Fit</button><button data-undo title="Undo (Ctrl Z)">Undo</button></div>
      <div class="n8n-runbar"><button class="primary run" data-test>${svg(UI.play)}<span>Test workflow</span></button></div>
      <div class="wf-logs" hidden><header><b>Logs</b><span class="sub" data-sum></span><span class="spacer"></span><button data-logs-x aria-label="Close the logs">${svg(UI.x)}</button></header><div class="wf-logs-body"></div></div>
    </div></section>
    <section class="wf-execs" hidden></section>
    <section class="wf-home" hidden></section>
  </div>`;
  const box = page.querySelector(".n8n"), stage = box.querySelector(".n8n-view"), plane = box.querySelector(".n8n-plane");
  const $ = (s) => page.querySelector(s);

  function toast(text, bad) {
    document.querySelector(".flow-note")?.remove();
    const n = Object.assign(document.createElement("div"), { className: "flow-note" + (bad ? " bad" : ""), textContent: text });
    n.setAttribute("role", "status");
    document.body.append(n);
    setTimeout(() => n.remove(), 3200);
  }
  function header() {
    if (document.activeElement !== $(".wf-name")) $(".wf-name").value = g ? name : "";
    const note = $(".wf-restored");
    note.hidden = !restored || tab !== "editor";
    if (restored) note.innerHTML = `Your unsaved changes from ${new Date(restored).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} are back. <button class="link" data-save>Save them</button> <button class="link" data-discard>Discard</button>`;
    $(".wf-saved").textContent = dirty ? "Unsaved changes" : `Saved ${new Date(wf.updated || Date.now()).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
    $(".wf-saved").classList.toggle("dirty", dirty);
    $("[data-active]").checked = !!wf.active;
    page.querySelectorAll("[data-tab]").forEach((b) => { b.classList.toggle("active", b.dataset.tab === tab); b.setAttribute("aria-selected", b.dataset.tab === tab); });
    $(".wf-editor").hidden = tab !== "editor"; $(".wf-execs").hidden = tab !== "executions"; $(".wf-home").hidden = tab !== "home";
    $(".wf-top").classList.toggle("home", tab === "home"); $(".wf-tabs").hidden = tab === "home";
    // The address follows the view, so a reload comes back to the same place.
    const want = tab === "editor" ? "" : "#" + tab;
    if (location.hash !== want) history.replaceState(null, "", location.pathname + location.search + want);
  }

  /* ---------- Drawing ---------- */
  const tile = (d) => (d.image ? `<img src="${esc(d.image)}" alt="">` : svg(ICONS[d.icon] || ICONS.box));
  const apply = () => { plane.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`; stage.style.backgroundPosition = `${view.x}px ${view.y}px`; stage.style.backgroundSize = `${20 * view.z}px ${20 * view.z}px`; };
  function draw() {
    header();
    stash();
    if (tab !== "editor") return;
    $(".n8n-empty").hidden = g.nodes.length > 0;
    const wires = g.edges.map(([a, o, b], i) => {
      const A = node(a), B = node(b);
      if (!A || !B) return "";
      const k = `${a}:${o}:${b}`, n = run.edges[k];
      const [x1, y1] = from(A, o), [x2, y2] = to(B);
      return `<path class="wire ${n ? "ran" : ""}" d="${curve([x1, y1], [x2, y2])}"/><path class="wire-hit" data-wire="${i}" d="${curve([x1, y1], [x2, y2])}"/>${n ? `<text class="wire-n" x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 10}">${n} item${n === 1 ? "" : "s"}</text>` : ""}`;
    }).join("");
    const nodes = g.nodes.map((n) => {
      const d = def(n), st = run.nodes[n.id], ol = outs(n);
      const color = d.custom ? d.color || COLOR.Custom : COLOR[d.group];
      const count = st?.status === "ok" ? Object.values(st.output || {}).reduce((s, l) => s + l.length, 0) : 0;
      return `<div class="nd ${d.trigger ? "trig" : ""} ${n.id === selected ? "sel" : ""} ${st ? st.status : ""}" tabindex="0" data-n="${n.id}" style="left:${n.x}px;top:${n.y}px;--c:${color}">
        <span class="nd-ic">${tile(d)}</span>
        ${d.trigger ? `<span class="trig-bolt">${svg(ICONS.bolt)}</span>` : `<span class="port in" data-in="${n.id}"></span>`}
        ${ol.map((o, i) => `<span class="port out" data-out="${n.id}:${o}" style="top:${(H * (i + 1)) / (ol.length + 1) - 7}px" title="Drag to connect"></span>${ol.length > 1 ? `<span class="port-l" style="top:${(H * (i + 1)) / (ol.length + 1) - 8}px">${esc(o)}</span>` : ""}${g.edges.some(([a, oo]) => a === n.id && oo === o) ? "" : `<button class="stub" data-stub="${n.id}:${o}" style="top:${(H * (i + 1)) / (ol.length + 1) - 11}px" aria-label="Add a node after ${esc(n.name)}">${svg(UI.plus)}</button>`}`).join("")}
        <span class="nd-acts"><button data-act="step" title="Execute this step">${svg(UI.play)}</button><button data-act="del" title="Delete">${svg(UI.trash)}</button></span>
        ${st ? `<span class="nd-st">${st.status === "ok" ? `${svg(ICONS.check)}${count}` : st.status === "err" ? "!" : ""}</span>` : ""}
        <span class="name">${esc(n.name)}<small>${esc(d.custom ? d.desc : d.trigger ? "Trigger" : d.name === n.name ? d.group : d.name)}</small></span></div>`;
    }).join("");
    const pluses = g.edges.map(([a, o, b], i) => {
      const A = node(a), B = node(b);
      if (!A || !B) return "";
      const [x1, y1] = from(A, o), [x2, y2] = to(B);
      return `<span class="mid" style="left:${(x1 + x2) / 2}px;top:${(y1 + y2) / 2}px"><button data-edge="${i}" aria-label="Insert a node here">${svg(UI.plus)}</button><button data-unwire="${i}" aria-label="Remove this connection">${svg(UI.trash)}</button></span>`;
    }).join("");
    plane.innerHTML = `<svg class="wires">${wires}<path class="wire live" d=""/></svg>${nodes}${pluses}`;
    apply();
  }
  function fit() {
    if (!g.nodes.length) { view.x = 60; view.y = 60; view.z = 1; return apply(); }
    const xs = g.nodes.map((x) => x.x), ys = g.nodes.map((x) => x.y);
    const left = Math.min(...xs) - 40, top = Math.min(...ys) - 30, w = Math.max(...xs) + W + 80 - left, h = Math.max(...ys) + H + 70 - top;
    const sw = stage.clientWidth, sh = stage.clientHeight - 70;
    view.z = Math.max(0.25, Math.min(1.1, sw / w, sh / h));
    // Too wide even when small (a phone): start at the trigger on the left instead of cutting it off.
    view.x = w * view.z > sw ? 12 - left * view.z : (sw - w * view.z) / 2 - left * view.z;
    view.y = (sh - h * view.z) / 2 - top * view.z + 10;
    apply();
  }

  /* ---------- Node panel (what happens next) ---------- */
  const closeDrawer = () => box.querySelector(".drawer-n")?.remove();
  function picker(target) {   // target: { edge } | { from: [id, out] } | { trigger: true } | {}
    closeDrawer();
    const el = document.createElement("aside");
    el.className = "drawer-n";
    const only = target.trigger ? ["Triggers"] : GROUPS.filter((x) => x !== "Triggers");
    const item = (k, d) => `<button class="pick" data-type="${k}" style="--c:${d.custom ? d.color || COLOR.Custom : COLOR[d.group]}"><span class="pick-ic">${tile(d)}</span><span><b>${esc(d.name)}</b><small>${esc(d.desc || "")}</small></span>${d.custom ? `<span class="pick-acts"><i data-edit-custom="${esc(d.custom.id)}" title="Edit">${svg(UI.edit)}</i></span>` : ""}</button>`;
    const body = (q) => only.map((grp) => {
      const items = Object.entries(T).filter(([, d]) => d.group === grp && (target.trigger ? d.trigger : !d.trigger))
        .filter(([, d]) => !q || `${d.name} ${d.desc}`.toLowerCase().includes(q));
      if (grp === "Custom") return `<h4>Custom nodes</h4><button class="pick create" data-create>${svg(UI.plus)}<span><b>Create a custom node</b><small>Your own symbol, fields and code</small></span></button>${items.map(([k, d]) => item(k, d)).join("")}`;
      return items.length ? `<h4>${grp}</h4>${items.map(([k, d]) => item(k, d)).join("")}` : "";
    }).join("");
    el.innerHTML = `<div class="row"><b class="spacer">${target.trigger ? "What starts this workflow?" : "What happens next?"}</b><button data-close aria-label="Close">${svg(UI.x)}</button></div>
      <input type="search" placeholder="Search nodes" aria-label="Search nodes"><div class="picks">${body("")}</div>`;
    box.append(el);
    // Keep the step you are adding after in view, left of the panel.
    const src = target.from ? node(target.from[0]) : null;
    if (src) {
      const room = el.getBoundingClientRect().left - stage.getBoundingClientRect().left - 90;
      const right = view.x + (src.x + W) * view.z;
      if (right > room) { view.x -= right - room; plane.style.transition = "transform 220ms ease"; apply(); setTimeout(() => { plane.style.transition = ""; }, 240); }
    }
    const input = el.querySelector("input");
    input.focus();
    input.addEventListener("input", () => { el.querySelector(".picks").innerHTML = body(input.value.trim().toLowerCase()); });
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-close]")) return closeDrawer();
      const ed = e.target.closest("[data-edit-custom]");
      if (ed) { e.stopPropagation(); return builder(custom.find((c) => c.id === ed.dataset.editCustom)); }
      if (e.target.closest("[data-create]")) return builder(null);
      const p = e.target.closest("[data-type]");
      if (p) add(p.dataset.type, target);
    });
  }
  function add(type, target) {
    change();
    const id = Math.max(0, ...g.nodes.map((x) => x.id)) + 1, d = T[type];
    const names = new Set(g.nodes.map((n) => n.name));
    let name = d.name, i = 2;
    while (names.has(name)) name = `${d.name} ${i++}`;
    let x = (stage.clientWidth / 2 - view.x) / view.z - W / 2, y = (stage.clientHeight / 2 - view.y) / view.z - H / 2;
    if (target.edge != null) {
      const [a, o, b] = g.edges[target.edge], A = node(a), B = node(b);
      x = A.x + 230; y = (A.y + B.y) / 2;
      const room = x + 230 - B.x;
      if (room > 0) g.nodes.filter((m) => m.x >= B.x).forEach((m) => { m.x += room; });
      g.edges.splice(target.edge, 1, [a, o, id]);
      if (!d.trigger) g.edges.push([id, (d.outputs || ["main"])[0], b]);
    } else if (target.from) {
      const [a, o] = target.from, A = node(a);
      x = A.x + 230; y = portY(A, o) - H / 2;
      while (g.nodes.some((m) => Math.abs(m.x - x) < 60 && Math.abs(m.y - y) < 60)) y += 130;
      g.edges.push([a, o, id]);
    }
    g.nodes.push({ id, type, x: Math.round(x), y: Math.round(y), name, p: {} });
    selected = id; closeDrawer(); draw();
    if (!target.edge && !target.from) fit();
    details(id);
  }

  /* ---------- Node details: input, parameters, output (like n8n) ---------- */
  const table = (items) => {
    if (!items?.length) return `<p class="sub empty-data">No items</p>`;
    const cols = [...new Set(items.flatMap((i) => Object.keys(i)))].slice(0, 12);
    const cell = (v) => esc(v == null ? "" : typeof v === "object" ? JSON.stringify(v) : v);
    return `<div class="data-table"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${items.slice(0, 50).map((i) => `<tr>${cols.map((c) => `<td>${cell(i[c])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  };
  const dataView = (out, mode) => {
    if (!out) return `<p class="sub empty-data">Run the workflow or this step to see data here.</p>`;
    const groups = Array.isArray(out) ? { main: out } : out;
    return Object.entries(groups).map(([o, items]) => `${Object.keys(groups).length > 1 ? `<h5>${esc(o)} <span class="sub">${items.length} item${items.length === 1 ? "" : "s"}</span></h5>` : `<h5 class="sub">${items.length} item${items.length === 1 ? "" : "s"}</h5>`}${mode === "json" ? `<pre class="json">${esc(JSON.stringify(items, null, 2))}</pre>` : table(items)}`).join("");
  };
  function field(p, v) {
    const id = `f-${p.k}`;
    if (p.t === "select") return `<label for="${id}">${esc(p.l)}<select id="${id}" data-p="${p.k}">${p.o.map((o) => `<option${o === v ? " selected" : ""}>${esc(o)}</option>`).join("")}</select></label>`;
    if (["textarea", "json", "code"].includes(p.t)) return `<label for="${id}">${esc(p.l)}<textarea id="${id}" data-p="${p.k}" class="${p.t === "textarea" ? "" : "mono"}" rows="${p.t === "code" ? 9 : 4}" spellcheck="false">${esc(v)}</textarea></label>`;
    return `<label for="${id}">${esc(p.l)}<input id="${id}" data-p="${p.k}" type="${p.t === "number" ? "number" : "text"}" value="${esc(v)}"></label>`;
  }
  function details(id) {
    document.querySelector(".ndv")?.remove();
    const n = node(id);
    if (!n) return;
    const d = def(n), st = run.nodes[id], modes = { in: "table", out: "table" };
    const el = document.createElement("div");
    el.className = "ndv";
    el.dataset.live = "";
    const paint = () => {
      const p = params(n), st2 = run.nodes[id];
      el.innerHTML = `<div class="ndv-box" role="dialog" aria-label="${esc(n.name)}"><header><span class="nd-ic small" style="--c:${d.custom ? d.color || COLOR.Custom : COLOR[d.group]}">${tile(d)}</span><input class="ndv-name" value="${esc(n.name)}" aria-label="Node name"><span class="sub">${esc(d.name)}</span><span class="spacer"></span>
          <button class="primary" data-step>${svg(UI.play)}Execute step</button><button data-ndv-x aria-label="Close">${svg(UI.x)}</button></header>
        <div class="ndv-cols ${d.trigger ? "no-in" : ""}">
          ${d.trigger ? "" : `<section><h4>Input <span class="seg">${["table", "json"].map((m) => `<button data-mode="in:${m}" aria-pressed="${modes.in === m}">${m === "json" ? "JSON" : "Table"}</button>`).join("")}</span></h4>${dataView(st2?.input ? { main: st2.input } : null, modes.in)}
            <p class="sub hint">Use a field in a parameter with <code>{{ $json.fieldName }}</code>.</p></section>`}
          <section class="ndv-params"><h4>Parameters</h4>${(d.params || []).map((pp) => field(pp, p[pp.k])).join("") || `<p class="sub">This node has no settings.</p>`}
            ${d.outputs ? `<p class="sub">Outputs: ${d.outputs.map(esc).join(", ")}.</p>` : ""}${st2?.error ? `<p class="err-box">${esc(st2.error)}</p>` : ""}${st2?.logs?.length ? `<h5>Console</h5><pre class="json">${esc(st2.logs.join("\n"))}</pre>` : ""}</section>
          <section><h4>Output <span class="seg">${["table", "json"].map((m) => `<button data-mode="out:${m}" aria-pressed="${modes.out === m}">${m === "json" ? "JSON" : "Table"}</button>`).join("")}</span></h4>${dataView(st2?.output, modes.out)}</section>
        </div></div>`;
    };
    paint();
    document.body.append(el);
    el.addEventListener("input", (e) => {
      if (e.target.matches(".ndv-name")) { change(); n.name = e.target.value || d.name; draw(); return; }
      const k = e.target.dataset.p;
      if (!k) return;
      change(); n.p = { ...n.p, [k]: e.target.value }; header();
    });
    el.addEventListener("change", () => draw());
    el.addEventListener("click", async (e) => {
      const m = e.target.closest("[data-mode]");
      if (m) { const [side, mode] = m.dataset.mode.split(":"); modes[side] = mode; return paint(); }
      if (e.target.closest("[data-ndv-x]") || e.target === el) return el.remove();
      if (e.target.closest("[data-step]")) { await step(id); paint(); }
    });
    void st;
  }

  /* ---------- Running ---------- */
  function ask(who, note, item) {
    return new Promise((done) => {
      const el = document.createElement("div");
      el.className = "ndv ask";
      el.dataset.live = "";
      el.innerHTML = `<div class="ndv-box small" role="dialog" aria-label="Approval needed"><header><span class="nd-ic small" style="--c:var(--accent)">${svg(ICONS.shield)}</span><b>Approval needed</b><span class="spacer"></span></header>
        <div class="ask-body"><p class="sub">This step waits for <b>${esc(who)}</b>. In a run from the editor, you decide in their place.</p><blockquote>${esc(note)}</blockquote>${table([item])}
        <div class="row"><button class="danger" data-no>Reject</button><span class="spacer"></span><button class="primary" data-yes>Approve</button></div></div></div>`;
      document.body.append(el);
      el.querySelector("[data-yes]").focus();
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-yes]")) { el.remove(); done(true); }
        if (e.target.closest("[data-no]")) { el.remove(); done(false); }
      });
    });
  }
  async function exec(n, items) {
    const d = def(n), rec = { status: "now", input: items, output: null, logs: [], started: performance.now() };
    run.nodes[n.id] = rec; draw();
    try {
      let out = await d.run(clone(items), params(n), { ask, log: (l) => rec.logs.push(l) });
      if (Array.isArray(out)) out = { [outs(n)[0]]: out };
      for (const o of outs(n)) out[o] = list(out[o] || []);
      Object.assign(rec, { status: "ok", output: out, ms: Math.round(performance.now() - rec.started) });
    } catch (err) {
      Object.assign(rec, { status: "err", error: err.message || String(err), ms: Math.round(performance.now() - rec.started) });
    }
    return rec;
  }
  async function test(mode = "Test") {
    if (running) return;
    const trigger = (selected && def(node(selected) || {}).trigger ? node(selected) : null) || g.nodes.find((n) => def(n).trigger);
    if (!trigger) return toast("Add a trigger first: it decides when the workflow starts.", true);
    running = true; run = { nodes: {}, edges: {} }; box.classList.add("running");
    document.querySelector(".ndv")?.remove(); closeDrawer();
    const started = Date.now(), order = [];
    const queue = [{ id: trigger.id, items: [] }];
    let failed = null, steps = 0;
    while (queue.length && steps++ < 200) {
      const { id, items } = queue.shift(), n = node(id);
      const rec = await exec(n, items);
      order.push(id);
      if (rec.status === "err") { failed = n; break; }
      for (const o of outs(n)) {
        const its = rec.output[o];
        for (const [a, oo, b] of g.edges) {
          if (a !== id || oo !== o || !its.length) continue;
          run.edges[`${a}:${o}:${b}`] = (run.edges[`${a}:${o}:${b}`] || 0) + its.length;
          queue.push({ id: b, items: its });
        }
      }
      draw();
      await sleep(180);
    }
    running = false; box.classList.remove("running");
    const ex = { id: uid(), at: started, ms: Date.now() - started, mode, status: failed ? "error" : "success",
      nodes: order.map((id) => ({ id, name: node(id)?.name, ...clone({ ...run.nodes[id], started: undefined }) })) };
    wf.execs = [ex, ...(wf.execs || [])].slice(0, 15);
    wf.lastRun = ex.status;
    if (wf.id) deps.api.post(`/api/automations/${wf.id}/runs`, { mode: mode === "Schedule" ? "Schedule" : "Test", status: ex.status,
      started_at: new Date(started).toISOString(), ms: ex.ms, nodes: ex.nodes.map(({ id, name, status, ms, error, logs, input, output }) => ({ id, name, status, ms, error, logs, input, output })) })
      .catch((err) => toast(`The run finished but could not be kept: ${err.message}`, true));
    draw(); logs(ex);
    toast(failed ? `${failed.name} failed: ${run.nodes[failed.id].error}` : `Workflow ran: ${order.length} step${order.length === 1 ? "" : "s"} in ${(ex.ms / 1000).toFixed(1)} s.`, !!failed);
    if (failed) { selected = failed.id; draw(); }
  }
  async function step(id) {   // runs one node with the input it got last time (or nothing for triggers)
    const n = node(id), d = def(n);
    if (!d.trigger && !run.nodes[id]?.input) {
      const parent = g.edges.find(([, , b]) => b === id);
      const prev = parent && run.nodes[parent[0]]?.output?.[parent[1]];
      if (!prev) { toast("Run the steps before this one first, so it has input.", true); return; }
      run.nodes[id] = { input: prev };
    }
    const rec = await exec(n, d.trigger ? [] : run.nodes[id].input);
    draw();
    if (rec.status === "err") toast(`${n.name} failed: ${rec.error}`, true);
  }
  function logs(ex) {
    const el = $(".wf-logs");
    el.hidden = false;
    el.querySelector("[data-sum]").textContent = `${ex.status === "success" ? "Succeeded" : "Failed"} in ${(ex.ms / 1000).toFixed(1)} s, ${ex.nodes.length} steps`;
    el.querySelector(".wf-logs-body").innerHTML = ex.nodes.map((r) => {
      const count = r.output ? Object.values(r.output).reduce((s, l) => s + l.length, 0) : 0;
      return `<button class="log-row ${r.status}" data-open="${r.id}"><i></i><b>${esc(r.name)}</b><span class="sub">${r.status === "err" ? esc(r.error) : `${count} item${count === 1 ? "" : "s"} out`}</span><span class="sub">${r.ms ?? 0} ms</span></button>`;
    }).join("");
  }

  /* ---------- Executions tab ---------- */
  function executions() {
    const el = $(".wf-execs"), list2 = wf.execs || [];
    el.innerHTML = `<div class="ex-wrap"><aside class="ex-list">${list2.length ? list2.map((x, i) => `<button class="ex-row ${x.status}" data-ex="${i}"><i></i><span><b>${new Date(x.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</b><small>${x.status === "success" ? "Succeeded" : "Failed"} in ${(x.ms / 1000).toFixed(1)} s, ${esc(x.mode)}</small></span></button>`).join("")
      : `<p class="sub" style="padding:14px">${wf.id ? (wf.execs ? "No executions yet. Press Test workflow in the editor." : "Loading…") : "Save the workflow first: runs are kept for saved workflows."}</p>`}</aside><div class="ex-detail"><p class="sub">Choose an execution to see what each step received and returned.</p></div></div>`;
    el.querySelector(".ex-list").addEventListener("click", (e) => {
      const b = e.target.closest("[data-ex]");
      if (!b) return;
      el.querySelectorAll(".ex-row").forEach((r) => r.classList.toggle("sel", r === b));
      const x = list2[Number(b.dataset.ex)];
      el.querySelector(".ex-detail").innerHTML = x.nodes.map((r) => `<details class="ex-node ${r.status}" ${r.status === "err" ? "open" : ""}><summary><i></i><b>${esc(r.name)}</b><span class="sub">${r.status === "err" ? esc(r.error) : `${r.ms ?? 0} ms`}</span></summary>
        <div class="ex-io"><div><h5>Input</h5>${dataView(r.input ? { main: r.input } : null, "json")}</div><div><h5>Output</h5>${dataView(r.output, "json")}</div></div></details>`).join("");
    });
    el.querySelector(".ex-row")?.click();
  }

  /* ---------- Workflows list ---------- */
  function home() {
    const el = $(".wf-home");
    const sorted = flows.slice().sort((a, b) => b.updated - a.updated);
    el.innerHTML = `<div class="page-head wf-home-head"><div><h1>Workflows</h1><p class="sub">Automate approvals, messages and tasks. ${flows.length} saved; active ones run on their trigger. <a href="/workflows/rules" data-nav>How sign-off works today</a></p></div><span class="spacer"></span><button data-templates>Start from a template</button><button class="primary" data-blank>${svg(UI.plus)}Create workflow</button></div>
      ${drafts.new && drafts.new.graph.nodes.length ? `<div class="wf-draft-new"><div><b>${esc(drafts.new.name || "My workflow")}</b><span class="sub">Never saved, ${drafts.new.graph.nodes.length} nodes, last changed ${new Date(drafts.new.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span></div><span class="spacer"></span><button data-drop-new>Discard</button><button class="primary" data-resume-new>Continue editing</button></div>` : ""}
      <div class="wf-cards">${sorted.map((f) => {
        const last = f.lastRun ? { status: f.lastRun } : null, draft = drafts[f.id] && drafts[f.id].at > f.updated;
        return `<article class="wf-card" data-open-flow="${f.id}"><div class="wf-card-ic">${[...new Set(f.graph.nodes.map((n) => n.type))].slice(0, 5).map((t) => `<span class="nd-ic small" style="--c:${T[t] ? (T[t].custom ? T[t].color || COLOR.Custom : COLOR[T[t].group]) : COLOR.Custom}">${tile(T[t] || { icon: "box" })}</span>`).join("")}</div>
          <h3>${esc(f.name)}${draft ? ` <span class="status amber" title="Open it to save or discard them">Unsaved changes</span>` : ""}</h3><p class="sub">Changed ${new Date(f.updated).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}, ${f.graph.nodes.length} nodes${last ? `, last run ${last.status === "success" ? "succeeded" : "failed"}` : ""}</p>
          <footer><label class="switch" data-noopen><input type="checkbox" data-toggle="${f.id}" ${f.active ? "checked" : ""}><span></span>${f.active ? "Active" : "Inactive"}</label><span class="spacer"></span>
          <button data-dup="${f.id}" title="Duplicate">${svg(UI.copy)}</button><button data-delflow="${f.id}" title="Delete">${svg(UI.trash)}</button></footer></article>`;
      }).join("")}</div>`;
  }

  /* ---------- Templates ---------- */
  function templates() {
    document.querySelector(".ndv")?.remove();
    const el = document.createElement("div");
    el.className = "ndv";
    el.dataset.live = "";
    el.innerHTML = `<div class="ndv-box tpl" role="dialog" aria-label="Templates"><header><b>Templates</b><span class="sub">Start from one, then change anything.</span><span class="spacer"></span><button data-ndv-x aria-label="Close">${svg(UI.x)}</button></header>
      <div class="tpl-grid">${TEMPLATES.map((t) => `<article class="tpl-card"><div class="wf-card-ic">${t.graph.nodes.map((n) => `<span class="nd-ic small" style="--c:${COLOR[T[n.type].group]}">${tile(T[n.type])}</span>`).join("")}</div>
        <h3>${esc(t.name)}</h3><p class="sub">${esc(t.desc)}</p><footer><span class="sub">${t.graph.nodes.length} nodes</span><span class="spacer"></span><button class="primary" data-use="${t.id}">Use template</button></footer></article>`).join("")}</div></div>`;
    document.body.append(el);
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-ndv-x]") || e.target === el) return el.remove();
      const u = e.target.closest("[data-use]");
      if (!u) return;
      const t = TEMPLATES.find((x) => x.id === u.dataset.use);
      open({ id: null, name: t.name, active: false, updated: Date.now(), graph: clone(t.graph), execs: [] }, { resume: false });
      tab = "editor"; el.remove(); draw(); fit();
      toast(`"${t.name}" is on the canvas. Press Save to keep it.`);
    });
  }

  /* ---------- Custom node builder ---------- */
  function builder(c) {
    document.querySelector(".ndv")?.remove();
    const draft = c ? clone(c) : { id: null, name: "", desc: "", icon: "star", image: "", color: "#d6457a", outputs: [],
      fields: [{ key: "rate", label: "Exchange rate", type: "number", def: "1.08", options: "" }],
      code: "// items: the list of input objects. params: the values of your fields.\n// Return a list of objects, or { outputName: [...] } if you named outputs.\nreturn items.map((item) => ({ ...item, amountUsd: Math.round(item.amount * Number(params.rate)) }));" };
    const SW = ["#d6457a", "#e8833a", "#d9a21b", "#2f9e6b", "#3b82d8", "#7a5af8", "#5b6475"];
    const el = document.createElement("div");
    el.className = "ndv";
    el.dataset.live = "";
    const fieldsHtml = () => draft.fields.map((f, i) => `<div class="cf-row" data-i="${i}"><input data-ff="label" value="${esc(f.label)}" placeholder="Label" aria-label="Field label"><input data-ff="key" value="${esc(f.key)}" placeholder="key" aria-label="Field key" class="mono">
      <select data-ff="type" aria-label="Field type">${["text", "number", "textarea", "select", "json"].map((t) => `<option${t === f.type ? " selected" : ""}>${t}</option>`).join("")}</select>
      <input data-ff="def" value="${esc(f.def)}" placeholder="Default value" aria-label="Default value">${f.type === "select" ? `<input data-ff="options" value="${esc(f.options)}" placeholder="Choices, comma separated" aria-label="Choices">` : ""}
      <button data-rmf="${i}" aria-label="Remove field">${svg(UI.trash)}</button></div>`).join("");
    const preview = () => `<div class="nd demo" style="--c:${draft.color}"><span class="nd-ic">${draft.image ? `<img src="${esc(draft.image)}" alt="">` : svg(ICONS[draft.icon])}</span><span class="name">${esc(draft.name || "Your node")}<small>${esc(draft.desc || "Custom node")}</small></span></div>`;
    el.innerHTML = `<div class="ndv-box builder" role="dialog" aria-label="Custom node"><header><b>${c ? "Edit custom node" : "Create a custom node"}</b><span class="spacer"></span>${c ? `<button class="danger" data-delc>Delete</button>` : ""}<button data-ndv-x aria-label="Close">${svg(UI.x)}</button></header>
      <div class="cb-cols"><section>
        <h4>1. How it looks</h4><div class="cb-look"><div class="cb-preview">${preview()}</div><div class="cb-meta">
          <label>Name<input data-d="name" value="${esc(draft.name)}" placeholder="Convert to USD" maxlength="40"></label>
          <label>Short description<input data-d="desc" value="${esc(draft.desc)}" placeholder="What it does" maxlength="60"></label></div></div>
        <p class="lbl">Symbol</p><div class="cb-icons">${Object.keys(ICONS).map((k) => `<button data-icon="${k}" aria-pressed="${!draft.image && draft.icon === k}" title="${k}">${svg(ICONS[k])}</button>`).join("")}
          <label class="cb-upload" title="Upload your own symbol (SVG or PNG, up to 100 KB)">${svg("M12 15V4M7.5 8.5 12 4l4.5 4.5M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15")}<input type="file" accept=".svg,.png,image/svg+xml,image/png" data-plain hidden>Your own</label></div>
        <p class="lbl">Colour</p><div class="cb-colors">${SW.map((s) => `<button data-color="${s}" style="--s:${s}" aria-pressed="${draft.color === s}" aria-label="Colour ${s}"></button>`).join("")}</div>
        <h4>2. Fields people fill in</h4><p class="sub">Each field becomes a parameter. Your code reads it as <code>params.key</code>. Fields can use <code>{{ $json.field }}</code>.</p><div class="cf">${fieldsHtml()}</div><button data-addf>${svg(UI.plus)}Add field</button>
        <h4>3. Outputs</h4><label>Output names, comma separated (empty for one output)<input data-d="outputs" value="${esc(draft.outputs.join(", "))}" placeholder="for example: ok, needs review"></label>
      </section><section>
        <h4>4. What it does when it runs</h4><textarea class="mono" data-d="code" rows="12" spellcheck="false">${esc(draft.code)}</textarea>
        <p class="sub">Runs in a separate worker for up to 3 seconds. It can use <code>console.log</code>, but not the page or the network.</p>
        <label>Test input (JSON list)<textarea class="mono" data-test-in rows="4" spellcheck="false">${esc(SAMPLE_PURCHASE)}</textarea></label>
        <div class="row"><button data-try>${svg(UI.play)}Try it</button><span class="sub" data-try-msg></span></div><pre class="json" data-try-out hidden></pre>
      </section></div>
      <footer class="row"><span class="sub">Saved custom nodes appear under Custom nodes in every workflow.</span><span class="spacer"></span><button data-ndv-x>Cancel</button><button class="primary" data-savec>Save node</button></footer></div>`;
    document.body.append(el);
    const repaint = () => { el.querySelector(".cb-preview").innerHTML = preview(); el.querySelectorAll("[data-icon]").forEach((b) => b.setAttribute("aria-pressed", !draft.image && draft.icon === b.dataset.icon)); el.querySelectorAll("[data-color]").forEach((b) => b.setAttribute("aria-pressed", draft.color === b.dataset.color)); };
    el.addEventListener("input", (e) => {
      const k = e.target.dataset.d, ff = e.target.dataset.ff;
      if (k === "outputs") draft.outputs = e.target.value.split(",").map((s) => s.trim()).filter(Boolean);
      else if (k) draft[k] = e.target.value;
      if (ff) { const i = Number(e.target.closest("[data-i]").dataset.i); draft.fields[i][ff] = e.target.value; if (ff === "type") el.querySelector(".cf").innerHTML = fieldsHtml(); }
      repaint();
    });
    el.addEventListener("change", (e) => {
      const file = e.target.matches("[data-plain]") && e.target.files[0];
      if (!file) return;
      if (file.size > 102400) return toast("That symbol is larger than 100 KB.", true);
      if (!/\.(svg|png)$/i.test(file.name)) return toast("Use an SVG or PNG file.", true);
      const r = new FileReader();
      r.onload = () => { draft.image = r.result; repaint(); };
      r.readAsDataURL(file);
    });
    el.addEventListener("click", async (e) => {
      if (e.target.closest("[data-ndv-x]") || e.target === el) return el.remove();
      const ic = e.target.closest("[data-icon]"), co = e.target.closest("[data-color]"), rm = e.target.closest("[data-rmf]");
      if (ic) { draft.icon = ic.dataset.icon; draft.image = ""; repaint(); }
      if (co) { draft.color = co.dataset.color; repaint(); }
      if (rm) { draft.fields.splice(Number(rm.dataset.rmf), 1); el.querySelector(".cf").innerHTML = fieldsHtml(); }
      if (e.target.closest("[data-addf]")) { draft.fields.push({ key: `field${draft.fields.length + 1}`, label: "New field", type: "text", def: "", options: "" }); el.querySelector(".cf").innerHTML = fieldsHtml(); }
      if (e.target.closest("[data-try]")) {
        const msg = el.querySelector("[data-try-msg]"), outEl = el.querySelector("[data-try-out]");
        try {
          const items = list(json(el.querySelector("[data-test-in]").value));
          const p = Object.fromEntries(draft.fields.map((f) => [f.key, f.type === "number" ? Number(f.def) : f.def]));
          const r = await sandbox(draft.code, items, p);
          msg.textContent = "It worked. Output:"; msg.className = "sub ok";
          outEl.hidden = false; outEl.textContent = JSON.stringify(r.out, null, 2) + (r.logs.length ? `\n\nConsole:\n${r.logs.join("\n")}` : "");
        } catch (err) { msg.textContent = err.message; msg.className = "sub bad"; outEl.hidden = true; }
      }
      if (e.target.closest("[data-delc]")) {
        const inUse = flows.some((f) => f.graph.nodes.some((n) => n.type === "c-" + draft.id)) || g.nodes.some((n) => n.type === "c-" + draft.id);
        if (inUse) return toast("This node is used in a workflow. Remove it there first.", true);
        try { await deps.api.post(`/api/automations/custom-nodes/${draft.id}/delete`); } catch (err) { return toast(err.message, true); }
        custom = custom.filter((x) => x.id !== draft.id); registerCustom(); el.remove(); closeDrawer(); draw();
        return toast("Custom node deleted.");
      }
      if (e.target.closest("[data-savec]")) {
        if (!draft.name.trim()) return toast("Give the node a name.", true);
        const keys = draft.fields.map((f) => f.key.trim());
        if (keys.some((k) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k))) return toast("Field keys must be single words: letters, numbers and _.", true);
        if (new Set(keys).size !== keys.length) return toast("Two fields have the same key.", true);
        const body = { name: draft.name.trim(), desc: draft.desc, icon: draft.icon, image: draft.image || "", color: draft.color, outputs: draft.outputs,
          fields: draft.fields.map((f) => ({ key: f.key.trim(), label: f.label, type: f.type, def: String(f.def ?? ""), options: f.options || "" })), code: draft.code };
        let saved;
        try { saved = draft.id ? await deps.api.put(`/api/automations/custom-nodes/${draft.id}`, body) : await deps.api.post("/api/automations/custom-nodes", body); }
        catch (err) { return toast(err.message, true); }
        custom = custom.filter((x) => x.id !== saved.id).concat(saved);
        registerCustom(); el.remove(); draw();
        if (box.querySelector(".drawer-n")) picker({});
        toast(`"${draft.name}" saved. Find it under Custom nodes.`);
      }
    });
  }

  /* ---------- Saving ---------- */
  let saving = false;
  async function save() {
    if (saving) return;
    const wasNew = !wf.id;
    name = name.trim() || "My workflow";
    const body = { name, active: !!wf.active, graph: { nodes: g.nodes.map(({ id, type, x, y, name: nn, p }) => ({ id, type, x: Math.round(x), y: Math.round(y), name: nn || "Step", p: Object.fromEntries(Object.entries(p || {}).map(([k, v]) => [k, String(v ?? "")])) })), edges: g.edges } };
    saving = true;
    let saved;
    try { saved = wasNew ? await deps.api.post("/api/automations", body) : await deps.api.put(`/api/automations/${wf.id}`, body); }
    catch (err) { return toast(`Could not save: ${err.message}`, true); }
    finally { saving = false; }
    Object.assign(wf, { id: saved.id, name: saved.name, active: saved.active, updated: Date.parse(saved.updated_at), graph: clone(saved.graph), execs: wf.execs || [] });
    if (!flows.includes(wf)) flows.push(wf);
    dropDraft(wasNew ? "new" : wf.id); dirty = false; restored = null; header();
    try { sessionStorage.setItem("wf-open", wf.id); } catch { /* storage blocked */ }
    toast("Workflow saved.");
  }

  /* ---------- Version history ---------- */
  async function versions() {
    document.querySelector(".ndv")?.remove();
    let list = [];
    if (wf.id) { try { list = (await deps.api.get(`/api/automations/${wf.id}/versions`)).map((v) => ({ at: Date.parse(v.saved_at), name: v.name, graph: v.graph })); } catch (err) { return toast(err.message, true); } }
    const when = (t) => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    const el = document.createElement("div");
    el.className = "ndv";
    el.dataset.live = "";
    el.innerHTML = `<div class="ndv-box wf-hist" role="dialog" aria-label="Version history"><header><b>Version history</b><span class="sub">${esc(name || "This workflow")}</span><span class="spacer"></span><button data-ndv-x aria-label="Close">${svg(UI.x)}</button></header>
      <div class="wf-hist-list">${list.length ? list.map((v, i) => `<div class="wf-hist-row"><div><b>${when(v.at)}</b><span class="sub">${esc(v.name)}, ${v.graph.nodes.length} nodes${i === 0 ? ", current saved version" : ""}</span></div>
        ${i === 0 && !dirty ? `<span class="status green">Current</span>` : `<button data-restore="${i}">Restore</button>`}</div>`).join("")
        : `<p class="sub">No versions yet. Each time you save, a version is kept here.</p>`}</div>
      <footer class="row"><span class="sub">Restoring puts that version on the canvas. Save to keep it; the newer versions stay in this list.</span></footer></div>`;
    document.body.append(el);
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-ndv-x]") || e.target === el) return el.remove();
      const r = e.target.closest("[data-restore]");
      if (!r) return;
      const v = list[Number(r.dataset.restore)];
      change(); g = clone(v.graph); name = v.name; $(".wf-name").value = name; selected = null; run = { nodes: {}, edges: {} };
      el.remove(); draw(); fit();
      toast(`Version from ${when(v.at)} is on the canvas. Save to keep it.`);
    });
  }

  /* ---------- Canvas pointer handling: pan, drag nodes, connect ports ---------- */
  const point = (e) => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left - view.x) / view.z, (e.clientY - r.top - view.y) / view.z]; };
  stage.addEventListener("pointerdown", (e) => {
    if (e.button || e.target.closest("button")) return;
    const out = e.target.closest("[data-out]"), el = e.target.closest("[data-n]"), n = el && node(Number(el.dataset.n));
    const sx = e.clientX, sy = e.clientY, ox = n ? n.x : view.x, oy = n ? n.y : view.y;
    let moved = false, snapshot = JSON.stringify(g);
    stage.setPointerCapture(e.pointerId);
    stage.classList.add(out ? "linking" : n ? "moving" : "panning");
    stage.onpointermove = (m) => {
      const dx = m.clientX - sx, dy = m.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      if (out) {
        const [a, o] = out.dataset.out.split(":");
        plane.querySelector(".wire.live").setAttribute("d", curve(from(node(Number(a)), o), point(m)));
        stage.querySelectorAll(".nd.target").forEach((x) => x.classList.remove("target"));
        document.elementFromPoint(m.clientX, m.clientY)?.closest("[data-n]")?.classList.add("target");
      } else if (n) {
        n.x = Math.round((ox + dx / view.z) / 10) * 10; n.y = Math.round((oy + dy / view.z) / 10) * 10;
        el.style.left = `${n.x}px`; el.style.top = `${n.y}px`;
        later(draw);
      } else { view.x = ox + dx; view.y = oy + dy; apply(); }
    };
    stage.onpointerup = (u) => {
      stage.onpointermove = stage.onpointerup = null;
      stage.classList.remove("linking", "moving", "panning");
      if (out) {
        const target = document.elementFromPoint(u.clientX, u.clientY)?.closest("[data-n]");
        const [a, o] = out.dataset.out.split(":"), A = Number(a), B = target && Number(target.dataset.n);
        if (B && B !== A && !def(node(B)).trigger && !g.edges.some(([p, q, r]) => p === A && q === o && r === B)) {
          change(); g.edges.push([A, o, B]); run.edges = {};
        } else if (moved && !target) picker({ from: [A, o] });
        draw();
      } else if (n && !moved) { selected = n.id; draw(); }
      else if (n) { undo.push(snapshot); dirty = true; draw(); }
      else if (!moved) { selected = null; closeDrawer(); draw(); }
    };
  });
  stage.addEventListener("dblclick", (e) => { const el = e.target.closest("[data-n]"); if (el) details(Number(el.dataset.n)); });
  let queued = false;
  const later = (fn) => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; fn(); }); };
  function zoom(by, cx, cy) {
    const r = stage.getBoundingClientRect(), px = (cx ?? r.left + r.width / 2) - r.left, py = (cy ?? r.top + r.height / 2) - r.top;
    const z = Math.min(1.8, Math.max(0.3, view.z * by)), k = z / view.z;
    view.x = px - (px - view.x) * k; view.y = py - (py - view.y) * k; view.z = z; apply();
  }
  // Like n8n: the wheel moves the canvas, Ctrl + wheel (or a pinch) zooms.
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoom(e.deltaY < 0 ? 1.08 : 0.92, e.clientX, e.clientY);
    else { view.x -= e.shiftKey ? e.deltaY : e.deltaX; view.y -= e.shiftKey ? 0 : e.deltaY; apply(); }
  }, { passive: false });

  /* ---------- Clicks ---------- */
  page.addEventListener("click", async (e) => {
    const c = (s) => e.target.closest(s);
    if (c("[data-nav]")) { e.preventDefault(); return deps.navigate(c("[data-nav]").getAttribute("href")); }
    if (c("[data-tab]")) { tab = c("[data-tab]").dataset.tab; if (tab === "executions") executions(); draw(); if (tab === "editor") fit(); return; }
    if (c("[data-home]")) { stash(); if (dirty && g.nodes.length) toast("Your changes are kept as a draft. Open the workflow again to save them."); tab = "home"; home(); return draw(); }
    if (c("[data-history]")) return versions();
    if (c("[data-discard]")) {
      if (!confirm("Discard your unsaved changes? The workflow goes back to its last saved version.")) return;
      dropDraft(); open(wf, { resume: false }); draw(); return fit();
    }
    if (c("[data-templates]")) return templates();
    if (c("[data-blank]")) { open({ id: null, name: "My workflow", active: false, updated: Date.now(), graph: { nodes: [], edges: [] }, execs: [] }, { resume: false }); tab = "editor"; draw(); fit(); return picker({ trigger: true }); }
    if (c("[data-open-flow]") && !c("button, label, input")) { open(flows.find((f) => f.id === c("[data-open-flow]").dataset.openFlow)); tab = "editor"; draw(); return fit(); }
    if (c("[data-dup]")) {
      const f = flows.find((x) => x.id === c("[data-dup]").dataset.dup);
      try { flows.push(fromServer(await deps.api.post("/api/automations", { name: `${f.name} (copy)`.slice(0, 80), active: false, graph: f.graph }))); } catch (err) { return toast(err.message, true); }
      return home();
    }
    if (c("[data-resume-new]")) { const d = drafts.new; open({ id: null, name: d.name, active: d.active, updated: d.at, graph: clone(d.graph), execs: [] }); dirty = true; restored = d.at; tab = "editor"; draw(); return fit(); }
    if (c("[data-drop-new]")) { if (!confirm("Discard this unsaved workflow?")) return; dropDraft("new"); return home(); }
    if (c("[data-delflow]")) {
      const f = flows.find((x) => x.id === c("[data-delflow]").dataset.delflow);
      if (!confirm(`Delete "${f.name}"? It leaves your list; its versions and runs are kept as history.`)) return;
      try { await deps.api.post(`/api/automations/${f.id}/delete`); } catch (err) { return toast(err.message, true); }
      flows = flows.filter((x) => x !== f); dropDraft(f.id); if (wf === f) open({ id: null, name: "My workflow", active: false, updated: Date.now(), graph: { nodes: [], edges: [] }, execs: [] });
      return home();
    }
    if (c("[data-save]")) return save();
    if (c("[data-test]")) return test();
    if (c("[data-first]")) return picker({ trigger: true });
    if (c("[data-add]")) return picker(g.nodes.some((n) => def(n).trigger) ? {} : { trigger: true });
    if (c("[data-edge]")) return picker({ edge: Number(c("[data-edge]").dataset.edge) });
    if (c("[data-stub]")) { const [a, o] = c("[data-stub]").dataset.stub.split(":"); return picker({ from: [Number(a), o] }); }
    if (c("[data-unwire]")) { change(); g.edges.splice(Number(c("[data-unwire]").dataset.unwire), 1); run.edges = {}; return draw(); }
    if (c("[data-z]")) return zoom(Number(c("[data-z]").dataset.z));
    if (c("[data-fit]")) return fit();
    if (c("[data-undo]")) return back();
    if (c("[data-logs-x]")) { $(".wf-logs").hidden = true; return; }
    if (c("[data-open]")) { selected = Number(c("[data-open]").dataset.open); draw(); return details(selected); }
    const act = c("[data-act]");
    if (act) {
      const id = Number(act.closest("[data-n]").dataset.n);
      if (act.dataset.act === "del") return remove(id);
      if (act.dataset.act === "step") return step(id);
    }
  });
  page.addEventListener("change", (e) => {
    const t = e.target.closest("[data-toggle]");
    if (t) {
      const f = flows.find((x) => x.id === t.dataset.toggle);
      deps.api.post(`/api/automations/${f.id}/active`, { active: t.checked }).then((r) => { f.active = r.active; if (f === wf) { header(); schedule(); } home(); })
        .catch((err) => { toast(err.message, true); home(); });
      return;
    }
    if (e.target.matches("[data-active]")) {
      wf.active = e.target.checked;
      if (flows.includes(wf)) deps.api.post(`/api/automations/${wf.id}/active`, { active: wf.active }).catch((err) => toast(err.message, true)); else dirty = true;
      header(); schedule();
      toast(wf.active ? "Active. A schedule set to every minute now runs while this page is open; other triggers run when you test them." : "Inactive. It only runs when you test it.");
    }
  });
  page.querySelector(".wf-name").addEventListener("input", (e) => { name = e.target.value; dirty = true; header(); stash(); });
  function remove(id) {
    change();
    g.nodes = g.nodes.filter((n) => n.id !== id);
    g.edges = g.edges.filter(([a, , b]) => a !== id && b !== id);
    if (selected === id) selected = null;
    delete run.nodes[id];
    draw();
  }
  function back() {
    const last = undo.pop();
    if (!last) return toast("Nothing to undo.");
    g = JSON.parse(last); dirty = true; draw();
  }
  const onKey = (e) => {
    if (!page.isConnected || tab !== "editor") return;
    const typing = e.target.closest("input, textarea, select, [contenteditable]");
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); return save(); }
    if (typing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); return back(); }
    if ((e.key === "Delete" || e.key === "Backspace") && selected && !document.querySelector(".ndv")) { e.preventDefault(); return remove(selected); }
    if (e.key === "Enter" && selected && !document.querySelector(".ndv")) return details(selected);
    if (e.key === "Tab" && !document.querySelector(".ndv") && !e.shiftKey && document.activeElement === document.body) { e.preventDefault(); return picker({}); }
    if (e.key === "Escape") { document.querySelector(".ndv:not(.ask)")?.remove(); closeDrawer(); }
  };
  document.addEventListener("keydown", onKey);
  cleanups.push(() => document.removeEventListener("keydown", onKey));

  /* ---------- Active schedule (only "every minute", only while the page is open) ---------- */
  let timer = null;
  function schedule() {
    clearInterval(timer);
    const s = g.nodes.find((n) => n.type === "schedule");
    if (wf.active && s && params(s).every === "Minute (to try it out)") timer = setInterval(() => { if (!running && !document.hidden) test("Schedule"); }, 60000);
  }

  /* ---------- Start ---------- */
  let openId = "";
  try { openId = sessionStorage.getItem("wf-open") || ""; } catch { /* storage blocked */ }
  if (!openId && drafts.new && drafts.new.graph.nodes.length) { const d = drafts.new; open({ id: null, name: d.name, active: d.active, updated: d.at, graph: clone(d.graph), execs: [] }); restored = d.at; }
  else if (flows.length) open(flows.find((f) => f.id === openId) || flows[0]);
  else { open({ id: null, name: TEMPLATES[0].name, active: false, updated: Date.now(), graph: clone(TEMPLATES[0].graph), execs: [] }, { resume: false }); dirty = true; }
  const hash = location.hash.slice(1);
  tab = hash === "executions" ? "executions" : hash === "home" ? "home" : "editor";
  if (tab === "executions") executions();
  if (tab === "home") home();
  draw(); fit(); schedule();
  if (hash === "templates") templates();
  const onResize = () => { if (tab === "editor") fit(); };
  addEventListener("resize", onResize);
  cleanups.push(() => removeEventListener("resize", onResize));
  // Links such as workflows.html#templates also work while this page is already open.
  const onHash = () => {
    const h = location.hash.slice(1);
    if (h === "templates") return templates();
    tab = h === "executions" ? "executions" : h === "home" ? "home" : "editor";
    if (tab === "executions") executions();
    if (tab === "home") home();
    draw();
    if (tab === "editor") fit();
  };
  addEventListener("hashchange", onHash);
  cleanups.push(() => removeEventListener("hashchange", onHash));
  return () => {
    clearInterval(timer);
    cleanups.forEach((fn) => fn());
    document.querySelectorAll(".ndv, .flow-note").forEach((el) => el.remove());
  };
}
