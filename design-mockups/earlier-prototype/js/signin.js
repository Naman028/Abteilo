/* Sign-in. Same copy and steps as pages/Login.tsx, plus an isometric company drawn in SVG:
   four departments around Abteilo, requests travelling between them. No image files. */
const U = 26;                                              // pixels per grid unit
const iso = (x, y, z = 0) => `${((x - y) * .866 * U).toFixed(1)},${((x + y) * .5 * U - z * U).toFixed(1)}`;
const face = (cls, ...pts) => `<polygon class="${cls}" points="${pts.map((p) => iso(...p)).join(" ")}"/>`;

function box(x, y, w, d, h, cls = "", z = 0) {
  let out = face("f-left", [x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h])
    + face("f-right", [x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h])
    + face("f-top", [x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]);
  for (let level = z + .45; level < z + h - .35; level += .6)          // windows
    for (let i = .25; i < w - .3; i += .55) out += face("win", [x + i, y + d, level], [x + i + .3, y + d, level], [x + i + .3, y + d, level + .28], [x + i, y + d, level + .28]);
  return `<g class="${cls}">${out}</g>`;
}

const BLOCKS = [                                            // drawn back to front
  { name: "Engineering", at: [0, 0], boxes: [[0, 0, 1.4, 2.4, 2.6], [1.6, .6, 1.2, 1.6, 1.4]] },
  { name: "Finance", at: [7.2, 0], boxes: [[7.4, 0, 2.2, 1.4, 1.8], [8, 1.6, 1.4, 1, .9]] },
  { name: "People", at: [0, 7.2], boxes: [[0, 7.4, 1.4, 2.2, 1.2], [1.6, 8, 1, 1.4, 2]] },
  { name: "IT and security", at: [7.4, 7.4], boxes: [[7.6, 7.6, 2, 2, 1.5], [8.1, 8.1, 1, 1, .8, 1.5]] },
];
const ROUTES = [[[2.8, 1.4], [4.8, 1.4], [4.8, 3.6]], [[7.4, 1], [4.8, 1], [4.8, 3.6]], [[1.4, 7.4], [1.4, 4.8], [3.6, 4.8]], [[7.6, 8.6], [4.8, 8.6], [4.8, 6]]];

function scene() {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const path = (r) => "M" + r.map(([x, y]) => iso(x, y)).join(" L");
  const building = (b, i) => `<g class="rise" style="--d:${150 + i * 130}ms">${b.boxes.map((s) => box(s[0], s[1], s[2], s[3], s[4], "", s[5] ?? 0)).join("")}</g>`;
  const tag = (b, i) => {
    const [x, y] = iso(b.at[0] + 1.3, b.at[1] + 1.3).split(",").map(Number);
    const w = b.name.length * 6.6 + 20, ty = y + (i === 0 ? -104 : 44);
    return `<g class="tag-label" style="--d:${800 + i * 130}ms"><rect x="${x - w / 2}" y="${ty}" width="${w}" height="22" rx="11"/><text x="${x}" y="${ty + 15}">${b.name}</text></g>`;
  };
  const [cx, cy] = iso(4.8, 4.8, 2.2).split(",").map(Number);
  let grid = "";
  for (let i = 0; i <= 10; i += 1.2) grid += `<path d="M${iso(i - .2, -.4)} L${iso(i - .2, 10)}"/><path d="M${iso(-.4, i - .2)} L${iso(10, i - .2)}"/>`;
  return `<svg class="scene" viewBox="-262 -92 524 384" role="img" aria-label="Four departments connected through Abteilo">
    ${face("ground-side", [-.6, 10.2], [10.2, 10.2], [10.2, 10.2, -.5], [-.6, 10.2, -.5])}${face("ground-side dim", [10.2, -.6], [10.2, 10.2], [10.2, 10.2, -.5], [10.2, -.6, -.5])}
    ${face("ground", [-.6, -.6], [10.2, -.6], [10.2, 10.2], [-.6, 10.2])}<g class="gridlines">${grid}</g>
    ${ROUTES.map((r, i) => `<path class="route" pathLength="1" style="--d:${500 + i * 120}ms" d="${path(r)}"/>`).join("")}
    ${building(BLOCKS[0], 0)}${building(BLOCKS[1], 1)}${building(BLOCKS[2], 2)}
    <g class="rise core" style="--d:60ms">${box(3.6, 3.6, 2.4, 2.4, .5)}<g class="hover">${box(4, 4, 1.6, 1.6, 1, "brandbox", .8)}<text class="mark" transform="translate(${cx} ${cy + 9}) scale(1 .7)">a</text></g></g>
    ${building(BLOCKS[3], 3)}
    ${still ? "" : ROUTES.map((r, i) => `<circle class="packet" r="4.5" opacity="0"><animateMotion dur="3.2s" begin="${1.6 + i * .8}s" repeatCount="indefinite" path="${path(r)}"/><animate attributeName="opacity" values="0;1;1;0" keyTimes="0;.1;.85;1" dur="3.2s" begin="${1.6 + i * .8}s" repeatCount="indefinite"/></circle>`).join("")}
    ${BLOCKS.map(tag).join("")}
    <g class="stamp"><circle cx="${cx + 34}" cy="${cy - 34}" r="13"/><path d="M${cx + 28} ${cy - 34} l4 4 l8-8"/></g>
  </svg>`;
}

const FORMS = {
  password: () => `<h2>Sign in</h2><p class="muted">The department-aware AI workspace for your company.</p>
    <button type="button" class="btn wide" data-act="doSso">${icon("building")} Sign in with company account</button><p class="or"><span>or with your Abteilo password</span></p>
    <form class="stack" data-submit="doPassword"><label class="field">Work email<input type="email" name="email" value="owner@bina.example" autocomplete="username" required></label>
    <label class="field">Password<span class="pw"><input type="password" name="password" value="demo-password" autocomplete="current-password" required><button type="button" data-act="reveal" aria-pressed="false">Show</button></span></label>
    <p class="form-error" role="alert" hidden></p><button class="btn primary wide">Sign in</button></form>
    <p class="small muted">Forgot your password? Ask your company owner or an administrator. Only a strictly necessary session cookie is used.</p>`,
  code: () => `<h2>Enter your code</h2><p class="muted">Open your authenticator app and enter the 6-digit code for Abteilo. Lost your phone? Use a recovery code.</p>
    <form class="stack" data-submit="doSso"><label class="field">Code<input class="code" name="code" autocomplete="one-time-code" minlength="6" maxlength="20" required></label>
    <button class="btn primary wide">Sign in</button><button type="button" class="btn quiet wide" data-act="signOut">Start over</button></form>`,
};

function signIn() {
  closeOverlay();
  document.title = "Sign in | Abteilo";
  $("#app").innerHTML = `<main class="signin">
    <section class="signin-story"><div class="brand"><b>a</b><span>abteilo</span></div>
      <div><p class="headline">Connected work.<br>A calmer interface.</p><p class="muted">Priorities, decisions and answers with their sources, in one place.</p></div>
      ${scene()}</section>
    <section class="signin-panel"><div class="signin-card" id="card">${FORMS.password()}</div></section></main>`;
}
function step(name) {
  const card = $("#card");
  card.classList.add("leaving");
  setTimeout(() => { card.innerHTML = FORMS[name](); card.classList.remove("leaving"); card.querySelector("input")?.focus(); }, 160);
}
/* Busy state on the button; the password "wrong" shows the error state. */
ACT.doPassword = (form) => {
  const button = form.querySelector(".primary"), error = form.querySelector(".form-error");
  button.disabled = true; button.classList.add("busy"); button.textContent = "Signing in"; error.hidden = true;
  setTimeout(() => {
    if (form.password.value !== "wrong") return step("code");
    button.disabled = false; button.classList.remove("busy"); button.textContent = "Sign in";
    error.textContent = "The email or password is not correct."; error.hidden = false;
    $("#card").classList.remove("shake"); void $("#card").offsetWidth; $("#card").classList.add("shake");
  }, 600);
};
ACT.reveal = (el) => {
  const input = el.previousElementSibling, show = input.type === "password";
  input.type = show ? "text" : "password"; el.textContent = show ? "Hide" : "Show"; el.setAttribute("aria-pressed", show);
};
ACT.signOut = () => signIn();
ACT.doSso = () => signedIn();
