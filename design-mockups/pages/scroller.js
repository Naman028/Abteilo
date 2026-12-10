/* Custom scroller for every scrolling area: a rounded track with a gradient thumb that can be dragged
   or clicked like a normal scrollbar. The page and the sidebar keep a quiet bar at all times and light
   it up while you scroll or point at them; smaller areas show theirs only while in use.
   The browser's own bars are hidden in extra.css. One listener for the whole page, no per-element setup. */
(() => {
  const bars = new Map();            // scrolling element -> { y, x, timer }
  const MIN = 36, GAP = 4;
  const keep = (el) => el === document.scrollingElement || el.matches?.(".frame, .sidebar");

  const canScroll = (el, axis) => {
    if (el === document.scrollingElement) return axis === "y" ? el.scrollHeight > innerHeight + 1 : el.scrollWidth > innerWidth + 1;
    const cs = getComputedStyle(el);
    const overflow = axis === "y" ? cs.overflowY : cs.overflowX;
    if (!/(auto|scroll)/.test(overflow)) return false;
    return axis === "y" ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1;
  };
  const scroller = (from) => {
    for (let el = from; el && el.nodeType === 1; el = el.parentElement) {
      if (el === document.body || el === document.documentElement) break;
      if (canScroll(el, "y") || canScroll(el, "x")) return el;
    }
    const doc = document.scrollingElement;
    return canScroll(doc, "y") || canScroll(doc, "x") ? doc : null;
  };

  // A rail sits just above its own area: over the page and top bar, under any dialog
  // unless the area is inside that dialog.
  const layer = (el) => {
    let z = 20;
    for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      const v = parseInt(getComputedStyle(n).zIndex, 10);
      if (!Number.isNaN(v)) z = Math.max(z, v);
    }
    return z + 1;
  };
  function make(el, axis) {
    const rail = document.createElement("div");
    rail.className = `sc-rail sc-${axis}`;
    rail.style.zIndex = layer(el);
    rail.innerHTML = `<div class="sc-thumb"></div>`;
    rail.setAttribute("aria-hidden", "true");
    document.body.append(rail);
    const thumb = rail.firstChild;

    // Drag the thumb.
    thumb.addEventListener("pointerdown", (e) => {
      e.preventDefault(); e.stopPropagation();
      thumb.setPointerCapture(e.pointerId);
      rail.classList.add("drag");
      const start = axis === "y" ? e.clientY : e.clientX, from = axis === "y" ? el.scrollTop : el.scrollLeft;
      const track = (axis === "y" ? rail.clientHeight : rail.clientWidth) - (axis === "y" ? thumb.offsetHeight : thumb.offsetWidth);
      const range = axis === "y" ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
      const move = (m) => {
        const d = ((axis === "y" ? m.clientY : m.clientX) - start) * (range / Math.max(1, track));
        if (axis === "y") el.scrollTop = from + d; else el.scrollLeft = from + d;
      };
      const up = () => { rail.classList.remove("drag"); thumb.removeEventListener("pointermove", move); show(el); };
      thumb.addEventListener("pointermove", move);
      thumb.addEventListener("pointerup", up, { once: true });
      thumb.addEventListener("pointercancel", up, { once: true });
    });
    // Click the track to jump a page.
    rail.addEventListener("pointerdown", (e) => {
      if (e.target !== rail) return;
      const r = thumb.getBoundingClientRect();
      const before = axis === "y" ? e.clientY < r.top : e.clientX < r.left;
      const page = (axis === "y" ? el.clientHeight : el.clientWidth) * 0.9 * (before ? -1 : 1);
      el.scrollBy({ [axis === "y" ? "top" : "left"]: page, behavior: "smooth" });
    });
    rail.addEventListener("pointerenter", () => { rail.classList.add("hover"); clearTimeout(bars.get(el)?.timer); });
    rail.addEventListener("pointerleave", () => { rail.classList.remove("hover"); show(el); });
    return rail;
  }

  function place(el, entry) {
    const doc = el === document.scrollingElement;
    const r = doc ? { top: 0, left: 0, width: 1 } : el.getBoundingClientRect();
    if (!r.width) { entry.y?.classList.remove("on"); entry.x?.classList.remove("on"); return; }
    const left = r.left + (doc ? 0 : el.clientLeft), top = r.top + (doc ? 0 : el.clientTop);
    const w = doc ? innerWidth : el.clientWidth, h = doc ? innerHeight : el.clientHeight;
    for (const axis of ["y", "x"]) {
      const ok = canScroll(el, axis);
      if (!ok) { entry[axis]?.classList.remove("on"); continue; }
      const rail = entry[axis] ||= make(el, axis);
      const thumb = rail.firstChild;
      if (axis === "y") {
        const len = h - GAP * 2, size = Math.max(MIN, len * (h / el.scrollHeight));
        const at = (len - size) * (el.scrollTop / Math.max(1, el.scrollHeight - h));
        Object.assign(rail.style, { left: `${left + w - 12}px`, top: `${top + GAP}px`, height: `${len}px`, width: "" });
        thumb.style.height = `${size}px`; thumb.style.transform = `translateY(${at}px)`;
      } else {
        const len = w - GAP * 2, size = Math.max(MIN, len * (w / el.scrollWidth));
        const at = (len - size) * (el.scrollLeft / Math.max(1, el.scrollWidth - w));
        Object.assign(rail.style, { left: `${left + GAP}px`, top: `${top + h - 12}px`, width: `${len}px`, height: "" });
        thumb.style.width = `${size}px`; thumb.style.transform = `translateX(${at}px)`;
      }
      rail.classList.add("on");
    }
  }

  function show(el, quiet) {
    if (!el) return;
    if (el !== document.scrollingElement && !el.isConnected) return drop(el);
    const entry = bars.get(el) || {};
    bars.set(el, entry);
    place(el, entry);
    if (quiet) return;
    for (const rail of [entry.y, entry.x]) rail?.classList.add("active");
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if ([entry.y, entry.x].some((r) => r?.classList.contains("hover") || r?.classList.contains("drag"))) return;
      for (const rail of [entry.y, entry.x]) { rail?.classList.remove("active"); if (!keep(el)) rail?.classList.remove("on"); }
    }, 1100);
  }
  // Rails are fixed to the screen, so they follow their area when the page moves or resizes.
  const placeAll = () => { for (const [el, entry] of bars) { if (el !== document.scrollingElement && !el.isConnected) drop(el); else if (entry.y?.classList.contains("on") || entry.x?.classList.contains("on") || keep(el)) place(el, entry); } };
  function drop(el) {
    const entry = bars.get(el);
    entry?.y?.remove(); entry?.x?.remove();
    bars.delete(el);
  }

  let frame = 0;
  const later = (fn) => { if (frame) return; frame = requestAnimationFrame(() => { frame = 0; fn(); }); };
  let lastScrolled = null;
  addEventListener("scroll", (e) => {
    const el = e.target === document ? document.scrollingElement : e.target;
    if (el.nodeType !== 1) return;
    lastScrolled = el;
    later(() => { show(lastScrolled); placeAll(); });
  }, { capture: true, passive: true });
  // Pointing at a scrolling area shows its bar, so you know it scrolls.
  let lastOver = null;
  addEventListener("pointerover", (e) => {
    if (e.pointerType !== "mouse" || e.target.closest?.(".sc-rail")) return;
    const el = scroller(e.target);
    if (el && el !== lastOver) { lastOver = el; show(el); }
  }, { passive: true });
  addEventListener("resize", () => later(placeAll));
  // The page and the sidebar get their quiet bar as soon as the page is ready, and keep it current.
  const watch = new ResizeObserver(() => later(placeAll));
  const start = () => {
    for (const el of [document.scrollingElement, ...document.querySelectorAll(".frame, .sidebar")]) {
      show(el, true);
      if (el !== document.scrollingElement) { watch.observe(el); for (const c of el.children) watch.observe(c); }
    }
  };
  if (document.readyState === "complete") start(); else addEventListener("load", start);
})();
