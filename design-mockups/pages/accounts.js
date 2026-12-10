/* Company settings > Sign-in and security.
   - Company mail: the domains people sign in with, from Microsoft 365, Google Workspace or another
     mail server, each proved with a DNS record.
   - Accounts: an administrator adds a person with their work email; Abteilo makes a one-time
     temporary password. At the first sign-in the person sets their own strong password and
     two-step verification.
   Kept in this browser in the static copy. */
(() => {
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } };
  const rand = (n) => [...crypto.getRandomValues(new Uint8Array(n))];
  const token = () => rand(12).map((b) => b.toString(16).padStart(2, "0")).join("");
  let domains = load("mail-domains2", [
    { domain: "bina.example", provider: "Microsoft 365", status: "verified", txt: "abteilo-verify=" + token() },
    { domain: "bina-labs.example", provider: "Google Workspace", status: "pending", txt: "abteilo-verify=" + token() },
  ]);
  let accounts = load("accounts2", [
    ["Olivia Bina", "owner@bina.example", "Company owner"], ["Jonas Becker", "jonas.becker@bina.example", "Engineering"], ["Lena Weber", "lena.weber@bina.example", "Engineering"],
    ["Sara Koch", "sara.koch@bina.example", "Finance"], ["Mila Hoffmann", "mila.hoffmann@bina.example", "Human Resources"],
    ["Tim Schulz", "tim.schulz@bina.example", "IT and Security"], ["Eva Richter", "eva.richter@bina.example", "IT and Security"],
  ].map(([name, email, dept]) => ({ name, email, dept, status: "active", twoStepApp: "Microsoft Authenticator", created: Date.now() - 90 * 864e5 })));
  const save = () => { keep("mail-domains2", domains); keep("accounts2", accounts); };
  save();

  // Temporary password: 16 characters with every kind of character, no look-alikes (0/O, 1/l/I).
  function temporary() {
    const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!#%&*?+="];
    const all = sets.join(""), r = rand(32);
    const chars = sets.map((s, i) => s[r[i] % s.length]);
    for (let i = 4; i < 16; i++) chars.push(all[r[i] % all.length]);
    for (let i = chars.length - 1; i > 0; i--) { const j = r[16 + (i % 16)] % (i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
    return chars.join("");
  }
  const status = (a) => {
    if (a.status === "active") return [`Active, two-step on${a.twoStepApp ? ` (${a.twoStepApp})` : ""}`, "green"];
    if (a.expires < Date.now()) return ["Temporary password expired", "red"];
    return [`Waiting for first sign-in, expires ${new Date(a.expires).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`, "amber"];
  };

  const root = document.querySelector("#owner-panel");
  root.dataset.live = "";
  function draw(note = "") {
    const ok = domains.filter((d) => d.status === "verified").map((d) => d.domain);
    root.innerHTML = `<div class="acc">
      <section class="card form"><h2>Company mail</h2><p class="sub">People sign in with an email address on one of these domains. Add the domains your company uses with Microsoft 365, Google Workspace or another mail server, then prove you own each one with a DNS record.</p>
        <table class="acc-table"><thead><tr><th>Domain</th><th>Mail provider</th><th>Status</th><th></th></tr></thead><tbody>${domains.map((d, i) => `<tr><td><b>${esc(d.domain)}</b></td><td>${esc(d.provider)}</td>
          <td>${d.status === "verified" ? `<span class="status green"><span class="dot"></span>Verified</span>` : `<span class="status amber"><span class="dot"></span>Waiting for DNS</span><div class="txt">Add a TXT record to ${esc(d.domain)}: <code>${esc(d.txt)}</code></div>`}</td>
          <td class="acc-acts">${d.status === "verified" ? "" : `<button class="small" data-verify="${i}">Check DNS</button>`}<button class="small" data-rmdomain="${i}">Remove</button></td></tr>`).join("")}</tbody></table>
        <form class="acc-row" data-adddomain><label>Domain<input name="domain" placeholder="example.com" required pattern="[a-z0-9.-]+\\.[a-z]{2,}"></label>
          <label>Mail provider<select name="provider"><option>Microsoft 365</option><option>Google Workspace</option><option>Another mail server</option></select></label><button class="primary">Add domain</button></form></section>

      <section class="card form"><h2>Sign-in rules</h2><p class="sub">These apply to everyone and cannot be turned off.</p>
        <ul class="acc-rules"><li><b>Temporary password</b> for every new account: made by Abteilo, works once, expires after 72 hours.</li>
          <li><b>Own password at first sign-in</b>: at least 12 characters with uppercase, lowercase, a number and a symbol; not the name, the email, a common password or the temporary one.</li>
          <li><b>Two-step verification</b> with an authenticator app (Microsoft Authenticator, Google Authenticator or any app with time-based codes), set up at the first sign-in, plus 10 one-time recovery codes.</li>
          <li><b>Lockout</b>: 10 wrong attempts lock the account for 15 minutes and the company owner is told.</li></ul></section>

      <section class="card form"><h2>People and accounts</h2>
        <form class="acc-row" data-addperson><label>Full name<input name="name" required minlength="2" placeholder="Noah Klein"></label><label>Work email<input name="email" type="email" required placeholder="name@${esc(ok[0] || "example.com")}"></label>
          <label>Department<select name="dept"><option>Engineering</option><option>Finance</option><option>Human Resources</option><option>IT and Security</option></select></label><button class="primary">Add person</button></form>
        <p class="acc-note" role="status">${note}</p>
        <table class="acc-table"><thead><tr><th>Person</th><th>Department</th><th>Account</th><th></th></tr></thead><tbody>${accounts.map((a, i) => { const [s, c] = status(a); return `<tr><td><b>${esc(a.name)}</b><span class="secondary">${esc(a.email)}</span></td><td>${esc(a.dept)}</td>
          <td><span class="status ${c}"><span class="dot"></span>${esc(s)}</span></td><td class="acc-acts"><button class="small" data-reset="${i}">New temporary password</button></td></tr>`; }).join("")}</tbody></table></section></div>`;
  }
  function shown(a) {
    return `<div class="temp-box"><p><b>Temporary password for ${esc(a.name)}</b></p><p class="temp"><code>${esc(a.temp)}</code><button type="button" data-copytemp>Copy</button></p>
      <p class="sub">Shown only now. Give it to ${esc(a.name.split(" ")[0])} in person or by phone, not by email. It works once, until ${new Date(a.expires).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.
      At the first sign-in with ${esc(a.email)} they set their own password and two-step verification. <a href="login.html">Try it on the sign-in page</a>.</p></div>`;
  }
  root.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.matches("[data-adddomain]")) {
      const domain = f.domain.value.trim().toLowerCase();
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return draw(`<span class="bad">That is not a domain, for example bina.example.</span>`);
      if (domains.some((d) => d.domain === domain)) return draw(`<span class="bad">${esc(domain)} is already on the list.</span>`);
      domains.push({ domain, provider: f.provider.value, status: "pending", txt: "abteilo-verify=" + token() }); save(); return draw();
    }
    if (f.matches("[data-addperson]")) {
      const email = f.email.value.trim().toLowerCase(), name = f.name.value.trim(), dom = email.split("@")[1];
      const verified = domains.filter((d) => d.status === "verified").map((d) => d.domain);
      if (name.length < 2) return draw(`<span class="bad">Enter the person's full name.</span>`);
      if (!/^\S+@\S+\.\S+$/.test(email)) return draw(`<span class="bad">Enter a work email address.</span>`);
      if (!verified.includes(dom)) return draw(`<span class="bad">${esc(email)} is not on a verified company domain (${esc(verified.join(", ") || "none yet")}).</span>`);
      if (accounts.some((a) => a.email === email)) return draw(`<span class="bad">There is already an account for ${esc(email)}.</span>`);
      const a = { name, email, dept: f.dept.value, status: "temporary", temp: temporary(), created: Date.now(), expires: Date.now() + 72 * 3600e3 };
      accounts.push(a); save(); draw(shown(a));
    }
  });
  root.addEventListener("click", async (e) => {
    const v = e.target.closest("[data-verify]"), rm = e.target.closest("[data-rmdomain]"), reset = e.target.closest("[data-reset]");
    if (v) { const d = domains[Number(v.dataset.verify)]; v.textContent = "Checking..."; setTimeout(() => { d.status = "verified"; save(); draw(`Found the TXT record on ${esc(d.domain)}. (Static copy: the check always succeeds.)`); }, 900); }
    if (rm) { const d = domains[Number(rm.dataset.rmdomain)]; if (accounts.some((a) => a.email.endsWith("@" + d.domain))) return draw(`<span class="bad">People still sign in with ${esc(d.domain)}. Move them first.</span>`); domains.splice(Number(rm.dataset.rmdomain), 1); save(); draw(); }
    if (reset) {
      const a = accounts[Number(reset.dataset.reset)];
      if (!confirm(`Make a new temporary password for ${a.name}? Their current password and two-step setup stop working, and they set both up again.`)) return;
      Object.assign(a, { status: "temporary", temp: temporary(), expires: Date.now() + 72 * 3600e3 }); delete a.passwordHash; delete a.totp;
      save(); draw(shown(a));
    }
    if (e.target.closest("[data-copytemp]")) { const t = root.querySelector(".temp code").textContent; try { await navigator.clipboard.writeText(t); e.target.textContent = "Copied"; } catch { e.target.textContent = "Select and copy it"; } }
  });
  draw();
})();
