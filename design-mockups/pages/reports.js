/* Reports: open any report right here as a PDF, or download it as PDF or Word.
   The PDF is made in the browser (a small PDF writer below), so what you see is the real file. */
(() => {
  const OWNER = "Olivia Bina";
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const fmtDate = (d) => new Date(d + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const eur = (n) => `${n.toLocaleString("de-DE", { minimumFractionDigits: 2 })} EUR`;
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  /* ---------- Report contents ---------- */
  function projects() {
    const tasks = load("board3", null);
    const saved = load("hub-projects", null);
    const stOf = (k, id) => saved?.find((x) => x.key === k)?.wf?.statuses.find((y) => y.id === id);
    const stName = (k, id) => stOf(k, id)?.name || { done: "Done", blocked: "Blocked", in_progress: "In progress", review: "In review" }[id] || "To do";
    const cat = (k, id) => stOf(k, id)?.cat || ({ done: "done", blocked: "blocked" }[id] || "todo");
    const P = saved ? Object.fromEntries(saved.map((x) => [x.key, [x.name, x.lead]])) : { A17: ["Line A retrofit", "Jonas Becker"], B04: ["Test bench automation", "Lena Weber"], C09: ["Supplier portal", "Tim Schulz"] };
    const rows = Object.entries(P).map(([k, [name, owner]]) => {
      const t = tasks ? tasks.filter((x) => x.project === k) : [];
      const open = tasks ? t.filter((x) => cat(k, x.status) !== "done").length : { A17: 5, B04: 3, C09: 3 }[k] ?? 0;
      const blocked = tasks ? t.filter((x) => cat(k, x.status) === "blocked").length : k === "A17" ? 1 : 0;
      const due = tasks && t.length ? t.map((x) => x.due).sort().pop() : { A17: "2027-01-05", B04: "2026-12-18", C09: "2027-01-20" }[k] || "";
      return [k, name, owner, tasks && !t.length ? "Not started" : blocked ? "Blocked" : "On track", String(open), due ? fmtDate(due) : "None"];
    });
    const sections = Object.entries(P).map(([k, [name]]) => ({
      h: `${k} ${name}`,
      p: tasks ? tasks.filter((x) => x.project === k).sort((a, b) => a.due.localeCompare(b.due)).map((x) => `${stName(k, x.status)}: ${x.title} (${x.who || "unassigned"}, due ${fmtDate(x.due)}, ${x.pri} priority)`)
        : ["Task details appear once the Work Hub has been opened in this browser."],
    }));
    return { title: "Progress of all projects", intro: "Status of every active project on 9 December 2026, with open and blocked tasks. Blocked work is listed first in each project's own section.",
      table: { cols: ["Key", "Project", "Owner", "Status", "Open tasks", "Due"], widths: [40, 150, 95, 70, 65, 80], rows }, sections };
  }
  const REPORTS = [
    { id: "projects", name: "Progress of all projects", type: "Assistant", created: "2026-12-09", expires: "2027-01-08", build: projects },
    { id: "spend", name: "Q4 spend by department", type: "Finance", created: "2026-12-07", expires: "2027-01-06", build: () => ({
      title: "Q4 spend by department", intro: "Approved and waiting purchases in 2026-Q4 against each department's budget, as on the Finance budgets page.",
      table: { cols: ["Department", "Budget", "Approved", "Waiting", "Left"], widths: [130, 90, 90, 90, 90], rows: [["Engineering", 80000, 52300, 6400, 27700], ["Human Resources", 20000, 7100, 0, 12900], ["IT and Security", 45000, 41800, 0, 3200]].map(([d, ...n]) => [d, ...n.map(eur)]) },
      sections: [{ h: "Notes", p: ["Engineering has the only open request: the torque calibration rig (6.400,00 EUR), waiting for finance review. Approving it leaves 21.300,00 EUR.", "No department is over budget. IT and Security has the least left: 3.200,00 EUR, 7 percent of its budget."] }] }) },
    { id: "leave", name: "Leave overview, December", type: "People", created: "2026-12-05", expires: "2027-01-04", build: () => ({
      title: "Leave overview, December 2026", intro: "Approved and requested leave for December, by person.",
      table: { cols: ["Person", "Department", "From", "To", "Days", "Status"], widths: [100, 90, 75, 75, 40, 80], rows: [["Jonas Becker", "Engineering", "22 Dec", "23 Dec", "2", "Requested"], ["Lena Weber", "Engineering", "27 Dec", "31 Dec", "3", "Approved"], ["Sara Koch", "Finance", "24 Dec", "2 Jan", "5", "Approved"], ["Tim Schulz", "IT and Security", "29 Dec", "30 Dec", "2", "Approved"]] },
      sections: [{ h: "Cover", p: ["Engineering has two people away between 27 and 31 December. Plan test bench cover before the 22nd.", "The office is closed from 24 to 26 December."] }] }) },
    { id: "access", name: "Access changes, November", type: "IT and Security", created: "2026-12-01", expires: "2026-12-31", build: () => ({
      title: "Access changes, November 2026", intro: "Every role granted or removed in November, with who approved it.",
      table: { cols: ["Date", "Person", "Change", "Approved by"], widths: [70, 100, 200, 100], rows: [["4 Nov", "Sara Koch", "Granted: finance_approver", "Olivia Bina"], ["12 Nov", "Jonas Becker", "Removed: test bench admin", "Tim Schulz"], ["19 Nov", "Mila Hoffmann", "Granted: HR documents", "Olivia Bina"], ["27 Nov", "Tim Schulz", "Granted: it_access_admin", "Olivia Bina"]] },
      sections: [{ h: "Checks", p: ["Every change has an approver and a recorded reason.", "No account had administrator rights added outside the approval flow."] }] }) },
  ];

  /* ---------- A small PDF writer: A4, Helvetica, text, lines and a table ---------- */
  function makePdf(r, meta) {
    const W = 595, Hh = 842, M = 56, pages = [];
    let ops, y;
    const clean = (s) => String(s).replace(/[^\x20-\x7e]/g, "-").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const text = (x, yy, size, bold, s, rgb = "0.12 0.13 0.18") => ops.push(`${rgb} rg BT /${bold ? "F2" : "F1"} ${size} Tf ${x} ${yy} Td (${clean(s)}) Tj ET`);
    const rule = (x1, y1, x2, y2, g = 0.85) => ops.push(`${g} G 0.7 w ${x1} ${y1} m ${x2} ${y2} l S`);
    const box = (x, yy, w, h, rgb) => ops.push(`${rgb} rg ${x} ${yy} ${w} ${h} re f`);
    const wrap = (s, size, width) => {
      const max = Math.floor(width / (size * 0.5)), out = [];
      let line = "";
      for (const word of String(s).split(" ")) {
        if ((line + " " + word).trim().length > max) { out.push(line); line = word; } else line = (line + " " + word).trim();
      }
      if (line) out.push(line);
      return out;
    };
    const page = () => { if (ops) pages.push(ops); ops = []; y = Hh - M - 34; };
    const need = (h) => { if (y - h < M + 30) page(); };
    page();
    // Title block
    text(M, y, 22, true, r.title); y -= 22;
    text(M, y, 10, false, `Created ${meta.created} for ${OWNER}. Private: expires ${meta.expires}.`, "0.42 0.44 0.52"); y -= 22;
    for (const l of wrap(r.intro, 11, W - 2 * M)) { text(M, y, 11, false, l); y -= 16; }
    y -= 10;
    // Table
    const t = r.table, scale = (W - 2 * M) / t.widths.reduce((a, b) => a + b, 0), ws = t.widths.map((w) => w * scale);
    const row = (cells, head) => {
      need(22);
      if (head) box(M, y - 7, W - 2 * M, 22, "0.93 0.93 0.97");
      let x = M + 6;
      cells.forEach((c, i) => { text(x, y, 9.5, head, String(c).slice(0, Math.floor(ws[i] / 5)), head ? "0.33 0.31 0.7" : "0.12 0.13 0.18"); x += ws[i]; });
      y -= 7; rule(M, y, W - M, y); y -= 15;
    };
    row(t.cols, true);
    t.rows.forEach((c) => row(c));
    y -= 12;
    // Sections
    for (const s of r.sections) {
      need(40);
      text(M, y, 13, true, s.h, "0.33 0.31 0.7"); y -= 18;
      for (const p of s.p) for (const [i, l] of wrap(p, 10.5, W - 2 * M - 12).entries()) { need(16); text(M + (i ? 12 : 0), y, 10.5, false, (i ? "" : "- ") + l); y -= 15; }
      y -= 8;
    }
    pages.push(ops);
    // Header and footer on every page.
    pages.forEach((o, i) => {
      o.unshift(`0.33 0.31 0.7 rg BT /F2 10 Tf ${M} ${Hh - 36} Td (Abteilo) Tj ET`, `0.42 0.44 0.52 rg BT /F1 9 Tf ${M + 52} ${Hh - 36} Td (${clean(r.title)}) Tj ET`, `0.85 G 0.7 w ${M} ${Hh - 44} m ${W - M} ${Hh - 44} l S`);
      o.push(`0.42 0.44 0.52 rg BT /F1 8.5 Tf ${M} 32 Td (Private to ${OWNER}. Your access to each source is checked again when you open it.) Tj ET`, `BT /F1 8.5 Tf ${W - M - 50} 32 Td (Page ${i + 1} of ${pages.length}) Tj ET`);
    });
    // Assemble the file.
    const objs = [];
    const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ");
    objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
    objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
    objs[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
    pages.forEach((o, i) => {
      const stream = o.join("\n");
      objs[5 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${Hh}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`;
      objs[6 + i * 2] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    });
    const info = objs.length;
    objs[info] = `<< /Title (${clean(r.title)}) /Author (Abteilo) /Creator (Abteilo reports) >>`;
    let out = "%PDF-1.4\n";
    const offsets = [];
    for (let i = 1; i < objs.length; i++) { offsets[i] = out.length; out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
    const xref = out.length;
    out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    out += `trailer\n<< /Size ${objs.length} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return new Blob([out], { type: "application/pdf" });
  }
  function makeDoc(r, meta) {
    const html = `<html><head><meta charset="utf-8"><title>${esc(r.title)}</title></head><body style="font-family:Calibri,Arial,sans-serif">
      <h1>${esc(r.title)}</h1><p style="color:#666">Created ${meta.created} for ${OWNER}. Private: expires ${meta.expires}.</p><p>${esc(r.intro)}</p>
      <table border="1" cellspacing="0" cellpadding="5" style="border-collapse:collapse"><tr>${r.table.cols.map((c) => `<th style="background:#eeeef7">${esc(c)}</th>`).join("")}</tr>${r.table.rows.map((row) => `<tr>${row.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</table>
      ${r.sections.map((s) => `<h2>${esc(s.h)}</h2><ul>${s.p.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`).join("")}</body></html>`;
    return new Blob([html], { type: "application/msword" });
  }
  const fileName = (r, e) => `${r.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.${e}`;
  const build = (r) => { const meta = { created: fmtDate(r.created), expires: fmtDate(r.expires) }; return [r.build(), meta]; };
  function download(blob, name) {
    const url = URL.createObjectURL(blob), a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /* ---------- Viewer ---------- */
  function view(r) {
    const [content, meta] = build(r), blob = makePdf(content, meta), url = URL.createObjectURL(blob);
    const el = document.createElement("div");
    el.className = "ndv";
    el.dataset.live = "";
    el.innerHTML = `<div class="ndv-box tm-viewer rp-viewer" role="dialog" aria-label="${esc(r.name)}"><header><span class="ft ft-pdf">PDF</span><span class="rp-t"><b>${esc(r.name)}</b><small class="sub">Created ${meta.created}, expires ${meta.expires}</small></span><span class="spacer"></span>
      <button data-rdoc>Word</button><a class="btn primary-link" href="${url}" download="${fileName(r, "pdf")}">Download PDF</a><button data-ndv-x aria-label="Close">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></header>
      <div class="tm-view-body"><iframe src="${url}#view=FitH" title="${esc(r.name)} (PDF)"></iframe></div></div>`;
    document.body.append(el);
    const close = () => { el.remove(); URL.revokeObjectURL(url); };
    el.addEventListener("click", (e) => {
      if (e.target === el || e.target.closest("[data-ndv-x]")) close();
      if (e.target.closest("[data-rdoc]")) download(makeDoc(content, meta), fileName(r, "doc"));
    });
    addEventListener("keydown", function esc2(e) { if (e.key === "Escape") { close(); removeEventListener("keydown", esc2); } });
  }

  /* ---------- Table ---------- */
  const wrap = document.querySelector(".panel-table");
  wrap.dataset.live = "";
  const today = new Date().toISOString().slice(0, 10);
  wrap.innerHTML = `<table><thead><tr><th>Report</th><th>Type</th><th>Status</th><th>Created</th><th>Expires</th><th>Open</th></tr></thead><tbody>${REPORTS.map((r) => {
    const expired = r.expires < today;
    return `<tr><td><button class="link rp-name" data-view="${r.id}"><b>${esc(r.name)}</b></button><span class="secondary">Private to you</span></td><td>${esc(r.type)}</td>
      <td><span class="status ${expired ? "gray" : "green"}"><span class="dot" aria-hidden="true"></span>${expired ? "Expired" : "Complete"}</span></td><td>${fmtDate(r.created)}</td><td>${fmtDate(r.expires)}</td>
      <td class="rp-acts">${expired ? `<span class="sub">Create it again</span>` : `<button class="primary small" data-view="${r.id}">View</button><button class="small" data-pdf="${r.id}">PDF</button><button class="small" data-doc="${r.id}">Word</button>`}</td></tr>`;
  }).join("")}</tbody></table>`;
  wrap.addEventListener("click", (e) => {
    const v = e.target.closest("[data-view]"), p = e.target.closest("[data-pdf]"), d = e.target.closest("[data-doc]");
    const r = REPORTS.find((x) => x.id === (v || p || d)?.dataset[v ? "view" : p ? "pdf" : "doc"]);
    if (!r) return;
    const [content, meta] = build(r);
    if (v) view(r);
    if (p) download(makePdf(content, meta), fileName(r, "pdf"));
    if (d) download(makeDoc(content, meta), fileName(r, "doc"));
  });
})();
