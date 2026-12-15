// Work Hub timeline: a dated Gantt chart. Drag a bar to move it, drag its ends to change one date; arrows show what
// has to finish first. Bars snap to whole days.
import { PointerEvent as RPointerEvent, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { Project, Task } from "../../types";
import { Av, Kind, addDays, date, dayNo, fromNo, order, statusOf, today } from "./shared";

const PX = { day: 36, week: 16, month: 6 } as const;
export type Scale = keyof typeof PX;

const week = (d: Date) => {
  const t = new Date(d);
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((+t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
};

export function Timeline({ tasks, projects, scale, setScale, onOpen, onDates }: {
  tasks: Task[]; projects: Project[]; scale: Scale; setScale: (s: Scale) => void;
  onOpen: (id: string) => void; onDates: (t: Task, start: string, due: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const now = today();
  const dated = tasks.filter((t) => t.due_date);
  const startOf = (t: Task) => t.start_date || t.due_date!;
  const px = PX[scale];
  const first = Math.min(dayNo(now) - 14, ...dated.map((t) => dayNo(startOf(t)))) - 2;
  const last = Math.max(dayNo(now) + 45, ...dated.map((t) => dayNo(t.due_date!))) + 4;
  const width = (last - first + 1) * px;
  const x0 = (s: string) => (dayNo(s) - first) * px;
  const days = Array.from({ length: last - first + 1 }, (_, i) => new Date((first + i) * 864e5));

  const spans: { m: string; i: number; n: number }[] = [];
  days.forEach((d, i) => {
    const m = d.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
    if (spans.at(-1)?.m === m) spans.at(-1)!.n++; else spans.push({ m, i, n: 1 });
  });

  const scrollToday = useCallback((smooth?: boolean) => {
    const gx = root.current?.querySelector<HTMLElement>(".gx"), line = root.current?.querySelector<HTMLElement>(".gx-today");
    if (gx && line) gx.scrollTo({ left: Math.max(0, line.offsetLeft - gx.clientWidth / 3), behavior: smooth ? "smooth" : "auto" });
  }, []);
  useEffect(() => { scrollToday(); }, [scale, scrollToday]);

  // Dependency arrows, drawn after layout from the bars' real positions.
  const links = useCallback(() => {
    const el = root.current, svg = el?.querySelector<SVGSVGElement>(".gx-links"), body = el?.querySelector<HTMLElement>(".gx-body");
    if (!el || !svg || !body) return;
    const b = body.getBoundingClientRect();
    const off = el.querySelector<HTMLElement>(".gx-body .gx-label")?.offsetWidth || 280;
    svg.setAttribute("height", String(body.scrollHeight));
    svg.innerHTML = `<defs><marker id="ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z"/></marker></defs>`
      + dated.filter((t) => t.after_task_id).map((t) => {
        const from = el.querySelector(`[data-bar="${t.after_task_id}"]`), to = el.querySelector(`[data-bar="${t.id}"]`);
        if (!from || !to) return "";
        const r1 = from.getBoundingClientRect(), r2 = to.getBoundingClientRect();
        const x1 = r1.right - b.left - off, y1 = r1.top + r1.height / 2 - b.top, x2 = r2.left - b.left - off, y2 = r2.top + r2.height / 2 - b.top;
        const mid = Math.max(x1 + 10, Math.min(x2 - 10, x1 + 14));
        return `<path d="M${x1} ${y1}H${mid}V${y2}H${x2 - 2}" marker-end="url(#ah)"/>`;
      }).join("");
  }, [dated]);
  useLayoutEffect(() => { links(); });
  useEffect(() => { addEventListener("resize", links); return () => removeEventListener("resize", links); }, [links]);

  const drag = (e: RPointerEvent<HTMLDivElement>, t: Task) => {
    if (e.button) return;
    const bar = e.currentTarget, edge = (e.target as HTMLElement).dataset.edge || "both", startX = e.clientX;
    const s0 = dayNo(startOf(t)), d0 = dayNo(t.due_date!), left0 = bar.offsetLeft, width0 = bar.offsetWidth;
    moved.current = false;
    bar.setPointerCapture(e.pointerId);
    const tip = Object.assign(document.createElement("span"), { className: "gx-tip" });
    let s = s0, d = d0;
    const move = (m: PointerEvent) => {
      const shift = Math.round((m.clientX - startX) / px);
      if (Math.abs(m.clientX - startX) > 3) moved.current = true;
      if (!moved.current) return;
      s = s0; d = d0;
      if (edge === "both") { s += shift; d += shift; }
      if (edge === "start") s = Math.min(d0, s0 + shift);
      if (edge === "due") d = Math.max(s0, d0 + shift);
      bar.style.left = `${left0 + (s - s0) * px}px`;
      bar.style.width = `${Math.max(px, width0 + (d - d0 - (s - s0)) * px)}px`;
      tip.textContent = `${date(fromNo(s))} to ${date(fromNo(d))}`;
      if (!tip.isConnected) bar.append(tip);
      bar.classList.add("dragging");
    };
    const up = () => {
      bar.removeEventListener("pointermove", move);
      tip.remove();
      bar.classList.remove("dragging");
      if (moved.current && (s !== s0 || d !== d0)) onDates(t, fromNo(s), fromNo(d));
      setTimeout(() => { moved.current = false; }, 0);
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up, { once: true });
    bar.addEventListener("pointercancel", up, { once: true });
  };

  const rows = [];
  for (const p of projects) {
    const l = dated.filter((t) => t.project_id === p.id).sort((a, b) => startOf(a).localeCompare(startOf(b)) || order(a, b));
    if (!l.length) continue;
    const s = l.map(startOf).sort()[0], e = l.map((t) => t.due_date!).sort().pop()!;
    const done = l.filter((t) => statusOf(p, t.status).category === "done").length;
    rows.push(
      <div key={p.id} className="gx-row gx-proj"><div className="gx-label"><b>{p.code}</b> {p.name}<span className="sub">{done}/{l.length} done</span></div>
        <div className="gx-track"><span className="gx-sum" style={{ left: x0(s), width: x0(addDays(e, 1)) - x0(s) }} title={`${date(s)} to ${date(e)}`} /></div></div>,
    );
    for (const t of l) {
      const cat = statusOf(p, t.status).category;
      const late = cat !== "done" && t.due_date! < now;
      rows.push(
        <div key={t.id} className="gx-row">
          <div className="gx-label" tabIndex={0} onClick={() => onOpen(t.id)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(t.id); }}>
            <Kind k={t.kind} /><span className="gx-name">{t.title}<small>{t.key}, {date(startOf(t))} to {date(t.due_date)}</small></span><Av name={t.assignee_name} />
          </div>
          <div className="gx-track">
            <div className={`gx-bar ${cat === "progress" ? "in_progress" : cat}${late ? " late" : ""}`} data-bar={t.id}
                 style={{ left: x0(startOf(t)), width: Math.max(px, x0(addDays(t.due_date!, 1)) - x0(startOf(t))) }}
                 title={`${t.title}: ${date(startOf(t))} to ${date(t.due_date)}${late ? " (overdue)" : ""}`}
                 onPointerDown={p.can_write ? (e) => drag(e, t) : undefined}
                 onClick={() => { if (!moved.current) onOpen(t.id); }}>
              {p.can_write && <span className="gx-h l" data-edge="start" />}<span className="gx-t">{t.title}</span>{p.can_write && <span className="gx-h r" data-edge="due" />}
            </div>
          </div>
        </div>,
      );
    }
  }
  const undated = tasks.length - dated.length;

  return (
    <div ref={root}>
      <div className="gx-bar-tools"><span className="sub">Drag a bar to move it, drag its ends to change the start or due date. Arrows show what has to finish first.
        {undated > 0 && ` ${undated} task${undated === 1 ? " has" : "s have"} no due date and ${undated === 1 ? "is" : "are"} not shown.`}</span>
        <span className="spacer" />
        <div className="seg">{(Object.keys(PX) as Scale[]).map((s) => (
          <button key={s} aria-pressed={scale === s} onClick={() => setScale(s)}>{s[0].toUpperCase() + s.slice(1)}s</button>
        ))}</div>
        <button onClick={() => scrollToday(true)}>Today</button>
      </div>
      <div className="gx" style={{ ["--px" as string]: `${px}px` }}><div className="gx-in" style={{ width: width + 280 }}>
        <div className="gx-row gx-head"><div className="gx-label">Task</div><div className="gx-track">
          <div className="gx-months">{spans.map((s) => <span key={s.i} style={{ left: s.i * px, width: s.n * px }}><em>{s.m}</em></span>)}</div>
          <div className={`gx-days ${scale}`}>{days.map((d, i) => {
            const wd = d.getUTCDay();
            if (scale === "day") return <span key={i} className={wd === 0 || wd === 6 ? "we" : ""} style={{ left: i * px, width: px }}><b>{d.getUTCDate()}</b>{"SMTWTFS"[wd]}</span>;
            if (wd === 1) return <span key={i} style={{ left: i * px, width: 7 * px }}><b>{scale === "week" ? `W${week(d)}` : d.getUTCDate()}</b>
              {scale === "week" ? `${d.getUTCDate()} ${d.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}` : ""}</span>;
            return null;
          })}</div>
        </div></div>
        <div className="gx-body">
          <div className="gx-bg" style={{ width }}>
            {days.map((d, i) => (d.getUTCDay() === 6 ? <i key={i} style={{ left: i * px, width: 2 * px }} /> : null))}
            <b className="gx-today" style={{ left: x0(now) + px / 2 }}><span>Today, {date(now)}</span></b>
          </div>
          <svg className="gx-links" width={width} />
          {rows.length ? rows : <p className="sub" style={{ padding: 16 }}>No dated tasks match.</p>}
        </div>
      </div></div>
    </div>
  );
}
