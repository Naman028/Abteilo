/* Upload box: drag files in or browse, see each file with its type, size and any problem before
   uploading, then a progress bar per file. Turns every plain file input on the page into one. */
(() => {
  const KIND = { pdf: "PDF", docx: "Word", doc: "Word", md: "Markdown", txt: "Text", xlsx: "Excel", csv: "CSV", png: "Image", jpg: "Image", jpeg: "Image" };
  const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const ext = (name) => (name.split(".").pop() || "").toLowerCase();
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15"/></svg>`;

  for (const input of document.querySelectorAll('input[type=file]:not([data-plain])')) {
    const form = input.closest("form");
    const accept = (input.accept || "").split(",").map((a) => a.trim()).filter((a) => a.startsWith("."));
    const limit = (e) => (["txt", "md"].includes(e) ? 1048576 : 10485760);
    const zone = document.createElement("div");
    zone.className = "drop";
    zone.innerHTML = `<label class="drop-area">${ICON}<span><b>Drop a file here</b> or <u>browse your computer</u></span>
      <small>${accept.length ? accept.map((a) => a.slice(1).toUpperCase()).join(", ") : "Any file"}${accept.includes(".txt") ? ". Text up to 1 MB, PDF and Word up to 10 MB" : ""}</small></label><ul class="drop-files"></ul>`;
    input.replaceWith(zone);
    zone.querySelector("label").prepend(input);
    input.classList.add("drop-input");
    const list = zone.querySelector(".drop-files");
    let files = [];

    const problem = (f) => {
      const e = ext(f.name);
      if (accept.length && !accept.includes("." + e)) return `${e ? e.toUpperCase() : "This type"} is not accepted here`;
      if (f.size > limit(e)) return `Too large: the limit is ${size(limit(e))}`;
      if (!f.size) return "The file is empty";
      return "";
    };
    const render = () => {
      zone.classList.toggle("has", files.length > 0);
      list.innerHTML = files.map((f, i) => {
        const bad = problem(f), e = ext(f.name);
        return `<li class="${bad ? "bad" : ""}"><span class="ft ft-${e}">${esc((KIND[e] || e || "File").slice(0, 4))}</span>
          <span class="fn"><b>${esc(f.name)}</b><small>${bad ? esc(bad) : size(f.size)}</small><i class="bar"><i></i></i></span>
          <button type="button" class="drop-x" data-i="${i}" aria-label="Remove ${esc(f.name)}">Remove</button></li>`;
      }).join("");
    };
    const take = (picked) => { files = input.multiple ? files.concat([...picked]) : [...picked].slice(0, 1); render(); };

    input.addEventListener("change", () => take(input.files));
    for (const t of ["dragenter", "dragover"]) zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add("over"); });
    for (const t of ["dragleave", "drop"]) zone.addEventListener(t, (e) => { e.preventDefault(); if (t === "dragleave" && zone.contains(e.relatedTarget)) return; zone.classList.remove("over"); });
    zone.addEventListener("drop", (e) => take(e.dataTransfer.files));
    list.addEventListener("click", (e) => {
      const x = e.target.closest(".drop-x");
      if (!x) return;
      files.splice(Number(x.dataset.i), 1);
      input.value = "";
      render();
    });

    if (!form) continue;
    form.dataset.live = "";
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const status = form.querySelector(".drop-status") || form.appendChild(Object.assign(document.createElement("p"), { className: "drop-status", role: "status" }));
      const title = form.querySelector("input:not([type=file])[required]");
      if (title && title.value.trim().length < 2) { status.textContent = "Give the document a title first."; status.className = "drop-status bad"; return title.focus(); }
      if (!files.length) { status.textContent = "Choose a file to upload."; status.className = "drop-status bad"; return zone.querySelector("label").focus(); }
      if (files.some(problem)) { status.textContent = "Remove the files marked in red first."; status.className = "drop-status bad"; return; }
      const button = form.querySelector("button.primary");
      if (button) button.disabled = true;
      status.textContent = "Uploading..."; status.className = "drop-status";
      zone.classList.add("sending");
      list.querySelectorAll(".bar > i").forEach((bar, i) => bar.animate([{ width: "0%" }, { width: "100%" }], { duration: 900 + i * 250, easing: "ease-out", fill: "forwards" }));
      setTimeout(() => {
        zone.classList.remove("sending");
        status.textContent = `Uploaded ${files.length === 1 ? files[0].name : files.length + " files"}. It will be searchable once its text is read. (Static copy: nothing left this browser.)`;
        status.className = "drop-status ok";
        files = []; input.value = ""; render();
        if (title) title.value = "";
        if (button) button.disabled = false;
      }, 1300);
    });
  }
})();
