/* First sign-in: the account was made by an administrator with a temporary password.
   1. Set a strong password of your own (every rule must pass).
   2. Turn on two-step verification with an authenticator app (Microsoft Authenticator, Google
      Authenticator or any app that supports time-based codes): scan the QR code or type the key,
      then enter a code. The code is checked for real (TOTP, RFC 6238).
   3. Save recovery codes.
   Static copy: the account lives in this browser's storage; a real server keeps only a slow hash
   of the password and an encrypted copy of the two-step key. */
(() => {
  const card = document.querySelector(".setup-card");
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let email = "";
  try { email = sessionStorage.getItem("first-sign-in") || ""; } catch { /* storage blocked */ }
  let accounts = [];
  try { accounts = JSON.parse(localStorage.getItem("accounts2") || "[]"); } catch { /* storage blocked */ }
  const account = accounts.find((a) => a.email === email);
  const saveAccounts = () => { try { localStorage.setItem("accounts2", JSON.stringify(accounts)); } catch { /* storage blocked */ } };
  const EYE = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M4 4l16 16"/></svg>`;
  const step = (n) => document.querySelectorAll("[data-step]").forEach((li) => { li.classList.toggle("on", Number(li.dataset.step) === n); li.classList.toggle("done", Number(li.dataset.step) < n); });

  if (!account || account.status !== "temporary") {
    step(0);
    card.innerHTML = `<h1>Sign in first</h1><p class="sub">This page is for your first sign-in. Sign in with your work email and the temporary password from your administrator, and you will be brought here.</p>
      <p class="sub">Static copy: an administrator creates the account under Company settings, Sign-in and security.</p>
      <div class="row"><a class="btn" href="admin-settings--sign-in.html">Company settings</a><span class="spacer"></span><a class="btn primary-link" href="login.html">Go to sign in</a></div>`;
    return;
  }
  document.querySelector(".setup-who").textContent = email;

  /* ---------- 1. Password ---------- */
  const COMMON = ["password", "passwort", "123456", "qwerty", "letmein", "welcome", "abteilo", "admin", "iloveyou", "monkey", "dragon", "sunshine", "football", "summer", "winter", "company"];
  const local = email.split("@")[0].toLowerCase(), nameParts = account.name.toLowerCase().split(" ").filter((p) => p.length > 2);
  const RULES = [
    ["At least 12 characters", (p) => p.length >= 12],
    ["An uppercase letter (A to Z)", (p) => /[A-Z]/.test(p)],
    ["A lowercase letter (a to z)", (p) => /[a-z]/.test(p)],
    ["A number (0 to 9)", (p) => /[0-9]/.test(p)],
    ["A symbol, for example ! ? # % & *", (p) => /[^A-Za-z0-9\s]/.test(p)],
    ["Not your name or email", (p) => p && !nameParts.some((n) => p.toLowerCase().includes(n)) && !p.toLowerCase().includes(local)],
    ["Not a common password or a word like 'password'", (p) => p && !COMMON.some((c) => p.toLowerCase().replace(/[^a-z0-9]/g, "").includes(c))],
    ["No character repeated 3 times in a row", (p) => p && !/(.)\1\1/.test(p)],
    ["Not the temporary password", (p) => p && p !== account.temp],
  ];
  function passwordStep() {
    step(1);
    card.innerHTML = `<h1>Create your password</h1><p class="sub">Your temporary password worked once. Now choose your own. It must meet every rule below.</p>
      <form class="setup-form" novalidate>
        <label class="float"><input name="pw" type="password" autocomplete="new-password" placeholder=" " required><span>New password</span><button type="button" data-hold aria-label="Hold to show password" aria-pressed="false">${EYE}</button></label>
        <div class="meter" aria-hidden="true"><i></i></div><p class="sub meter-l">Strength: none yet</p>
        <ul class="rules">${RULES.map(([t]) => `<li>${esc(t)}</li>`).join("")}</ul>
        <label class="float"><input name="again" type="password" autocomplete="new-password" placeholder=" " required><span>Type it again</span><button type="button" data-hold aria-label="Hold to show password" aria-pressed="false">${EYE}</button></label>
        <p class="sub match" role="status"></p>
        <button class="primary go" disabled>Continue</button>
      </form>`;
    const f = card.querySelector("form"), pw = f.pw, again = f.again;
    const check = () => {
      const p = pw.value, ok = RULES.map(([, test]) => test(p));
      card.querySelectorAll(".rules li").forEach((li, i) => li.classList.toggle("ok", ok[i]));
      const passed = ok.filter(Boolean).length, extra = Math.min(3, Math.floor(Math.max(0, p.length - 12) / 4));
      const score = p ? Math.round(((passed + extra) / (RULES.length + 3)) * 100) : 0;
      f.querySelector(".meter i").style.width = `${score}%`;
      f.querySelector(".meter").dataset.level = score < 50 ? "weak" : score < 80 ? "fair" : score < 95 ? "good" : "strong";
      f.querySelector(".meter-l").textContent = `Strength: ${p ? f.querySelector(".meter").dataset.level : "none yet"}`;
      const match = again.value && again.value === p;
      f.querySelector(".match").textContent = again.value ? (match ? "The passwords match." : "The passwords do not match yet.") : "";
      f.querySelector(".match").className = `sub match ${again.value ? (match ? "ok" : "bad") : ""}`;
      f.querySelector(".go").disabled = !(ok.every(Boolean) && match);
    };
    f.addEventListener("input", check);
    holdToShow(f);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (f.querySelector(".go").disabled) return;
      account.passwordHash = await hash(pw.value, email);       // the static copy stores a hash, never the password
      delete account.temp;
      saveAccounts();
      twoStep();
    });
    pw.focus();
  }
  async function hash(p, salt) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(p), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 210000, hash: "SHA-256" }, base, 256);
    return btoa(String.fromCharCode(...new Uint8Array(bits)));
  }
  function holdToShow(root) {
    root.querySelectorAll("[data-hold]").forEach((eye) => {
      const input = eye.parentElement.querySelector("input");
      const reveal = (on) => { input.type = on ? "text" : "password"; eye.setAttribute("aria-pressed", String(on)); };
      eye.addEventListener("pointerdown", (e) => { if (e.button) return; e.preventDefault(); eye.setPointerCapture(e.pointerId); reveal(true); });
      for (const end of ["pointerup", "pointercancel", "lostpointercapture", "blur", "keyup"]) eye.addEventListener(end, () => reveal(false));
      eye.addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); reveal(true); } });
    });
  }

  /* ---------- 2. Two-step verification (TOTP) ---------- */
  const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const base32 = (bytes) => { let bits = "", out = ""; bytes.forEach((b) => { bits += b.toString(2).padStart(8, "0"); }); for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)]; return out; };
  const unbase32 = (s) => { let bits = ""; for (const c of s.replace(/=+$/, "")) bits += B32.indexOf(c).toString(2).padStart(5, "0"); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return new Uint8Array(out); };
  async function totp(secret, step) {
    const key = await crypto.subtle.importKey("raw", unbase32(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
    const msg = new ArrayBuffer(8), view = new DataView(msg);
    view.setUint32(0, Math.floor(step / 2 ** 32)); view.setUint32(4, step >>> 0);
    const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg)), o = h[19] & 15;
    const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
    return String(n % 1e6).padStart(6, "0");
  }
  const APPS = [
    ["Microsoft Authenticator", "Open the app, tap + then Work or school account (or Other account), then Scan a QR code."],
    ["Google Authenticator", "Open the app, tap + then Scan a QR code."],
    ["Another app", "Any app with time-based codes works: 1Password, Bitwarden, Authy, a hardware key app. Add an account and scan the code."],
  ];
  function twoStep() {
    step(2);
    const secret = base32(crypto.getRandomValues(new Uint8Array(20)));
    const label = encodeURIComponent(`Abteilo:${email}`), uri = `otpauth://totp/${label}?secret=${secret}&issuer=Abteilo&algorithm=SHA1&digits=6&period=30`;
    let app = 0;
    const paint = () => {
      card.innerHTML = `<h1>Turn on two-step verification</h1><p class="sub">Every sign-in will ask for a 6-digit code from an authenticator app on your phone, as well as your password. Your company requires it.</p>
        <div class="apps" role="radiogroup" aria-label="Authenticator app">${APPS.map(([n], i) => `<button type="button" role="radio" aria-checked="${i === app}" data-app="${i}">${esc(n)}</button>`).join("")}</div>
        <div class="tfa"><div class="qr">${window.qrSvg(uri)}</div><div class="tfa-steps">
          <ol><li>${esc(APPS[app][1])}</li><li>Point your phone at the code on the left.</li><li>Type the 6-digit code the app shows.</li></ol>
          <details><summary>Cannot scan? Type the key instead</summary><p class="sub">Account: <b>${esc(email)}</b>. Type of key: time based.</p><p class="key"><code>${secret.match(/.{1,4}/g).join(" ")}</code><button type="button" data-copy>Copy</button></p></details>
        </div></div>
        <form class="setup-form code-form" novalidate><label for="code">Code from the app</label><div class="code"><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" pattern="[0-9]{6}"></div>
          <p class="bad" role="alert"></p><button class="primary go">Verify and turn on</button></form>`;
      card.querySelector("#code").focus();
    };
    paint();
    card.onclick = async (e) => {
      const a = e.target.closest("[data-app]");
      if (a) { app = Number(a.dataset.app); paint(); }
      if (e.target.closest("[data-copy]")) { try { await navigator.clipboard.writeText(secret); e.target.textContent = "Copied"; } catch { e.target.textContent = "Select and copy the key"; } }
    };
    card.oninput = (e) => { if (e.target.id === "code") e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6); };
    card.onsubmit = async (e) => {
      e.preventDefault();
      const code = card.querySelector("#code").value, err = card.querySelector(".code-form .bad");
      if (code.length !== 6) { err.textContent = "Enter all 6 digits."; return; }
      const now = Math.floor(Date.now() / 30000);
      const ok = (await Promise.all([now - 1, now, now + 1].map((s) => totp(secret, s)))).includes(code);
      if (!ok) { err.textContent = "That code is not right. Check that your phone's time is set automatically, then try the newest code."; card.querySelector("#code").select(); return; }
      account.totp = secret; account.twoStepApp = APPS[app][0]; saveAccounts();
      card.onclick = card.oninput = card.onsubmit = null;
      recovery();
    };
  }

  /* ---------- 3. Recovery codes ---------- */
  function recovery() {
    step(3);
    const chars = "abcdefghjkmnpqrstuvwxyz23456789";
    const codes = Array.from({ length: 10 }, () => { const r = crypto.getRandomValues(new Uint8Array(8)); return [...r].map((b) => chars[b % chars.length]).join("").replace(/(.{4})/, "$1-"); });
    card.innerHTML = `<h1>Save your recovery codes</h1><p class="sub">If you lose your phone, each code lets you sign in once. Keep them somewhere safe, like a password manager. They are shown only now.</p>
      <ol class="codes">${codes.map((c) => `<li><code>${c}</code></li>`).join("")}</ol>
      <div class="row"><button data-dl>Download as a text file</button><button data-cp>Copy</button></div>
      <label class="check"><input type="checkbox" data-saved>I have saved my recovery codes</label>
      <button class="primary go" data-finish disabled>Finish and open Abteilo</button>`;
    const text = `Abteilo recovery codes for ${email}\nEach code works once.\n\n${codes.join("\n")}\n`;
    card.querySelector("[data-saved]").addEventListener("change", (e) => { card.querySelector("[data-finish]").disabled = !e.target.checked; });
    card.querySelector("[data-dl]").addEventListener("click", () => {
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain" })), a = Object.assign(document.createElement("a"), { href: url, download: "abteilo-recovery-codes.txt" });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    });
    card.querySelector("[data-cp]").addEventListener("click", async (e) => { try { await navigator.clipboard.writeText(text); e.target.textContent = "Copied"; } catch { e.target.textContent = "Copy did not work"; } });
    card.querySelector("[data-finish]").addEventListener("click", async () => {
      account.status = "active"; account.recovery = await Promise.all(codes.map((c) => hash(c, email))); account.activated = Date.now();
      saveAccounts();
      try { sessionStorage.removeItem("first-sign-in"); } catch { /* storage blocked */ }
      card.innerHTML = `<div class="done-state"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg><h1>You are all set</h1><p class="sub">Next time, sign in with your email, your new password and a code from ${esc(account.twoStepApp)}.</p></div>`;
      setTimeout(() => { location.href = "today.html"; }, 1600);
    });
  }

  passwordStep();
})();
