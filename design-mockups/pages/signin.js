/* Left: department names drift past as giant outlined type, lit by a spotlight under the cursor,
   with notes of recent work. Right: the A fills in as you sign in. */
(() => {
  const stage = document.querySelector(".stage"), form = document.querySelector(".entry form"), key = document.querySelector(".key");
  const left = key.querySelector(".fill.left"), right = key.querySelector(".fill.right"), point = key.querySelector(".point");
  const { email, password } = form.elements;

  // Examples only: add or remove names. Try login.html?teams=14 to see a bigger company.
  const TEAMS = ["Engineering", "Finance", "People", "IT and security"];
  const MORE = ["Sales", "Marketing", "Legal", "Operations", "Procurement", "Support", "Quality", "Logistics", "Research", "Design"];
  const wanted = Math.min(14, Number(new URLSearchParams(location.search).get("teams")) || TEAMS.length);
  while (TEAMS.length < wanted) TEAMS.push(MORE[(TEAMS.length - 4) % MORE.length]);

  // Five rows, each a different order, alternating direction. Base and lit layers are identical,
  // so the lit copy stays exactly over the outline.
  for (const layer of stage.querySelectorAll(".type")) {
    for (let r = 0; r < 5; r++) {
      const order = TEAMS.map((_, i) => TEAMS[(i + r * 3) % TEAMS.length]);
      const row = document.createElement("div");
      row.className = r % 2 ? "row back" : "row";
      row.style.setProperty("--speed", `${70 + r * 12}s`);
      const copies = Math.max(2, Math.ceil(8 / order.length)) * 2;      // even, so -50% loops seamlessly
      for (let c = 0; c < copies; c++) {
        for (const name of order) {
          const span = document.createElement("span");
          span.append(name, document.createElement("i"));
          row.append(span);
        }
      }
      layer.append(row);
    }
  }

  // Spotlight: only a CSS variable changes, once per frame at most.
  let queued = false, mx = 0, my = 0;
  stage.addEventListener("pointermove", (e) => {
    const r = stage.getBoundingClientRect();
    mx = e.clientX - r.left; my = e.clientY - r.top;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; stage.style.setProperty("--mx", `${mx}px`); stage.style.setProperty("--my", `${my}px`); });
  });
  // With no cursor on the stage, the light wanders by itself. Registering the variables lets them glide.
  for (const name of ["--mx", "--my"]) {
    try { CSS.registerProperty({ name, syntax: "<length-percentage>", inherits: true, initialValue: "50%" }); } catch { /* already registered */ }
  }
  const wander = stage.querySelector(".lit").animate(
    [{ "--mx": "20%", "--my": "30%" }, { "--mx": "75%", "--my": "45%" }, { "--mx": "40%", "--my": "75%" }, { "--mx": "20%", "--my": "30%" }],
    { duration: 16000, iterations: Infinity });
  stage.addEventListener("pointerenter", () => wander.cancel());
  stage.addEventListener("pointerleave", () => wander.play());

  // The A shows how far signing in has got.
  function draw() {
    const e = /^\S+@\S+\.\S+$/.test(email.value) ? 1 : Math.min(0.8, email.value.length / 16);
    const p = Math.min(1, password.value.length / 8);
    for (const [stroke, amount] of [[left, e], [right, p]]) {
      stroke.style.strokeDashoffset = String(100 - amount * 100);
      stroke.style.opacity = amount ? "1" : "0";
    }
    key.classList.toggle("ready", e === 1 && p > 0);
  }
  form.addEventListener("input", draw);
  setTimeout(draw, 400);                                             // picks up a password manager's autofill

  // The password is readable only while the eye is held down (mouse, touch, Space or Enter).
  const eye = form.querySelector("[data-show]");
  const reveal = (on) => { password.type = on ? "text" : "password"; eye.setAttribute("aria-pressed", String(on)); };
  eye.addEventListener("pointerdown", (e) => { if (e.button) return; e.preventDefault(); eye.setPointerCapture(e.pointerId); reveal(true); });
  for (const end of ["pointerup", "pointercancel", "lostpointercapture", "blur", "keyup"]) eye.addEventListener(end, () => reveal(false));
  eye.addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); reveal(true); } });
  eye.addEventListener("contextmenu", (e) => e.preventDefault());
  eye.addEventListener("click", (e) => e.preventDefault());
  addEventListener("blur", () => reveal(false));

  // Errors: say what is wrong under the fields, mark the field, give the form a small shake.
  const error = form.querySelector("#sign-error"), caps = form.querySelector("#caps");
  function fail(field, message) {
    clear();
    field.closest(".float").classList.add("invalid");
    field.setAttribute("aria-invalid", "true");
    error.textContent = message; error.hidden = false;
    form.classList.remove("shake"); void form.offsetWidth; form.classList.add("shake");
    field.focus();
  }
  function clear() {
    error.hidden = true;
    for (const f of [email, password]) { f.removeAttribute("aria-invalid"); f.closest(".float").classList.remove("invalid"); }
  }
  form.addEventListener("input", (e) => { if (e.target.getAttribute("aria-invalid")) clear(); });
  const capsCheck = (e) => { if (e.getModifierState) caps.hidden = !e.getModifierState("CapsLock"); };
  password.addEventListener("keydown", capsCheck);
  password.addEventListener("keyup", capsCheck);
  password.addEventListener("blur", () => { caps.hidden = true; });

  // Static copy: accounts live in this browser. Unknown accounts simply open the app.
  const veil = document.querySelector(".veil");
  let leaving = false;
  // Two-step check for accounts that finished first sign-in (time-based code, RFC 6238).
  const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const unbase32 = (s) => { let bits = ""; for (const c of s) bits += B32.indexOf(c).toString(2).padStart(5, "0"); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return new Uint8Array(out); };
  async function totp(secret, step) {
    const k = await crypto.subtle.importKey("raw", unbase32(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
    const msg = new ArrayBuffer(8), view = new DataView(msg);
    view.setUint32(0, Math.floor(step / 2 ** 32)); view.setUint32(4, step >>> 0);
    const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg)), o = h[19] & 15;
    return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, "0");
  }
  async function hash(p, salt) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(p), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 210000, hash: "SHA-256" }, base, 256);
    return btoa(String.fromCharCode(...new Uint8Array(bits)));
  }
  function askCode(account) {
    const fields = [...form.querySelectorAll(".float")];
    fields.forEach((f) => { f.hidden = true; });
    const box = document.createElement("div");
    box.className = "code-step";
    box.innerHTML = `<p class="sub">Enter the 6-digit code from ${account.twoStepApp || "your authenticator app"}. Lost your phone? Use a recovery code instead.</p>
      <label class="float"><input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder=" " maxlength="9"><span>Code</span></label>`;
    fields.at(-1).after(box);
    form.querySelector("h1").textContent = "Two-step verification";
    form.querySelector(".go span").textContent = "Verify";
    box.querySelector("input").focus();
    return box.querySelector("input");
  }
  let codeInput = null, pendingAccount = null;
  const go = () => {
    leaving = true;
    const button = form.querySelector(".go");
    button.disabled = true; button.querySelector("span").textContent = "Opening your workspace...";
    for (const stroke of [left, right]) { stroke.style.strokeDashoffset = "0"; stroke.style.opacity = "1"; }
    key.classList.add("ready");
    const r = point.getBoundingClientRect();
    veil.style.setProperty("--cx", `${r.left + r.width / 2}px`);
    veil.style.setProperty("--cy", `${r.top + r.height / 2}px`);
    setTimeout(() => veil.classList.add("open"), 550);
    setTimeout(() => { location.href = "today.html"; }, 1250);
  };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (leaving) return;
    if (codeInput) {
      const code = codeInput.value.replace(/\s/g, "").toLowerCase(), a = pendingAccount, now = Math.floor(Date.now() / 30000);
      let ok;
      if (/^\d{6}$/.test(code)) ok = (await Promise.all([now - 1, now, now + 1].map((s) => totp(a.totp, s)))).includes(code);
      else {
        // A recovery code works once: it is removed as soon as it is used.
        const h = await hash(code.replace(/^(.{4})-?/, "$1-"), a.email), i = (a.recovery || []).indexOf(h);
        ok = i >= 0;
        if (ok) {
          a.recovery.splice(i, 1);
          const all = JSON.parse(localStorage.getItem("accounts2") || "[]");
          Object.assign(all.find((x) => x.email === a.email) || {}, { recovery: a.recovery });
          try { localStorage.setItem("accounts2", JSON.stringify(all)); } catch { /* storage blocked */ }
        }
      }
      if (!ok) return fail(codeInput, "That code is not right. Try the newest code from the app.");
      return go();
    }
    // Same checks the app makes before sending anything.
    const problem = !email.value.trim() ? [email, "Enter your work email."]
      : !/^\S+@\S+\.\S+$/.test(email.value) ? [email, "That does not look like an email address."]
      : !password.value ? [password, "Enter your password."] : null;
    if (problem) return fail(...problem);
    clear();
    // An account made by an administrator signs in first with its temporary password,
    // then sets its own password and two-step verification.
    let accounts = [];
    try { accounts = JSON.parse(localStorage.getItem("accounts2") || "[]"); } catch { /* storage blocked */ }
    const account = accounts.find((x) => x.email.toLowerCase() === email.value.trim().toLowerCase());
    if (account && account.status === "temporary") {
      if (account.expires && account.expires < Date.now()) return fail(password, "This temporary password has expired. Ask your administrator for a new one.");
      if (password.value !== account.temp) return fail(password, "That password is not right. Use the temporary password from your administrator.");
      try { sessionStorage.setItem("first-sign-in", account.email); } catch { /* storage blocked */ }
      location.href = "first-sign-in.html";
      return;
    }
    if (account && account.passwordHash) {
      if (await hash(password.value, account.email) !== account.passwordHash) return fail(password, "That password is not right.");
      if (account.totp) { pendingAccount = account; codeInput = askCode(account); return; }
    }
    go();
  });
  addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });
})();
