// Bell popup (design-mockups/pages/bell.js): count on the bell, unread dot per item, All / Unread, mark all as read.
// The items are the live work loader's: decisions waiting on you and decisions on your own requests. Which ones you
// have opened is remembered in this browser, per person.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { euro } from "../api";
import { useWork } from "../work";
import type { WorkItem } from "../work";
import { Icon } from "./icons";
import { initials } from "./ui";

const DECIDED = new Set(["approved", "rejected"]);

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 172800) return "Yesterday";
  return `${Math.round(s / 86400)} days ago`;
}

function line(i: WorkItem): { who: string; title: string; sub: string } {
  const who = i.purchase?.requester_name ?? i.leave?.employee_name ?? i.access?.proposer_name ?? i.title;
  if (i.needsMe) {
    return { who, title: `${i.title} needs your decision`, sub: `${i.detail}${i.purchase ? ` | ${euro(i.purchase.amount_cents)}` : ""}` };
  }
  return { who, title: `${i.title} was ${i.status}`, sub: i.detail };
}

export function useNotifications(userId: string) {
  const { items } = useWork();
  const store = `abteilo.read.${userId}`;
  const [read, setRead] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(store) || "[]")); } catch { return new Set(); }
  });
  const news = useMemo(() => items.filter((i) => i.needsMe || (i.mine && DECIDED.has(i.status)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [items]);
  const mark = (keys: string[]) => setRead((prev) => {
    const next = new Set([...prev, ...keys]);
    // Only keys still listed are kept, so the stored set does not grow without bound.
    const live = new Set(news.map((n) => n.key));
    try { localStorage.setItem(store, JSON.stringify([...next].filter((k) => live.has(k)))); } catch { /* storage blocked */ }
    return next;
  });
  return { news, read, mark, unread: news.filter((n) => !read.has(n.key)).length };
}

export function BellPanel({ userId, onClose }: { userId: string; onClose: () => void }) {
  const { news, read, mark } = useNotifications(userId);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const out = (e: MouseEvent) => {
      const t = e.target as Element;
      if (!panel.current?.contains(t) && !t.closest?.(".bell")) onClose();
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", out);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", out); document.removeEventListener("keydown", esc); };
  }, [onClose]);
  const rows = news.filter((n) => filter === "all" || !read.has(n.key)).slice(0, 20);

  return (
    <div className="bell-panel" role="dialog" aria-label="Notifications" ref={panel}>
      <header><b>Notifications</b><button className="bell-link" onClick={() => mark(news.map((n) => n.key))}>Mark all as read</button></header>
      <div className="bell-tabs">
        {([["all", "All"], ["unread", "Unread"]] as const).map(([k, l]) => (
          <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>
        ))}
      </div>
      <div className="bell-list">
        {rows.map((n) => {
          const { who, title, sub } = line(n);
          return (
            <Link key={n.key} className={`bell-item${read.has(n.key) ? " read" : ""}`} to={`/approvals/${n.key}`}
                  onClick={() => { mark([n.key]); onClose(); }}>
              <span className="avatar">{initials(who)}</span>
              <span>{title}<small>{sub} | {ago(n.createdAt)}</small></span><i />
            </Link>
          );
        })}
        {rows.length === 0 && <p className="sub" style={{ padding: 18, textAlign: "center" }}>You are all caught up.</p>}
      </div>
      <footer><Link to="/notifications" onClick={onClose}>View all notifications</Link></footer>
    </div>
  );
}

export function BellButton({ userId, open, onToggle }: { userId: string; open: boolean; onToggle: () => void }) {
  const { unread } = useNotifications(userId);
  return (
    <button type="button" className="icon-btn bell" onClick={onToggle} aria-expanded={open} aria-haspopup="dialog"
            aria-label={unread ? `${unread} unread notifications` : "Notifications"} title="Notifications">
      {Icon.bell}{unread > 0 && <span className="bell-count">{unread}</span>}
    </button>
  );
}
