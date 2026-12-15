// Messages, Teams style (design-mockups/pages/messages.html and messages.js), on the server API:
// direct and group chats, a General channel per department and a channel per Work Hub project, files shared in
// chats, and a personal vault. Vault files are encrypted here (AES-GCM, key from your passphrase, PBKDF2) before
// they are sent; the server stores ciphertext only and never sees the passphrase or the key.
import { ClipboardEvent, DragEvent, FormEvent, KeyboardEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../api";
import { useMe } from "../hooks";
import { Confirm } from "./assistant/Dialogs";

type Person = { user_id: string; name: string; title: string | null; presence: "available" | "away" | "offline" };
type Chat = {
  id: string; kind: "dm" | "group" | "channel"; title: string; team: string | null; team_id: string | null;
  project_code: string | null; members: Person[]; member_count: number; unread: number;
  last: { author_name: string; mine: boolean; body: string; files: number; at: string } | null;
};
type ChatList = { chats: Chat[]; people: Person[]; max_file_bytes: number };
type FileView = { id: string; name: string; media_type: string; size_bytes: number };
type Message = { id: string; author_id: string; author_name: string; mine: boolean; body: string; created_at: string; files: FileView[] };
type Shared = FileView & { chat_id: string; chat_title: string; shared_by: string; mine: boolean; created_at: string };
type VaultKey = { salt: string; check_iv: string; check_data: string };
type VaultItem = { id: string; name: string; label: string; media_type: string; size_bytes: number; created_at: string };
type Vault = { key: VaultKey | null; items: VaultItem[]; max_file_bytes: number };
type Section = "chat" | "teams" | "files" | "vault";

const ICON = {
  chat: "M4 5h16v11H9l-5 4z", teams: "M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M2.5 20c.5-3.5 3.2-5.5 6.5-5.5s6 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5c2 .6 3.2 2.5 3.5 5.5",
  files: "M6 3h8l4 4v14H6zM14 3v4h4", vault: "M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11M12 15v2", new: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  clip: "M20 11.5 12.5 19a5 5 0 0 1-7-7L13 4.5a3.3 3.3 0 0 1 4.7 4.7L10.2 16.7a1.7 1.7 0 0 1-2.4-2.4L14.5 7.6", send: "M4 12 20 4l-4 16-4-7z", x: "M6 6l12 12M18 6 6 18",
  down: "M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14", lock: "M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11", unlock: "M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 6.8-1.2",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13", eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6", back: "M15 5l-7 7 7 7",
  hash: "M5 9h14M5 15h14M10 4 8 20M16 4l-2 16",
};
const Svg = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;
const SECTIONS: [Section, string][] = [["chat", "Chat"], ["teams", "Teams"], ["files", "Files"], ["vault", "Vault"]];
const LABELS = ["Confidential", "Restricted", "Personal data", "Contract"];

const ini = (n: string) => n.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const ext = (n: string) => (n.split(".").pop() || "").toLowerCase();
const kind = (n: string) => ({ pdf: "PDF", docx: "Word", doc: "Word", xlsx: "Excel", csv: "CSV", png: "Image", jpg: "Image", jpeg: "Image", gif: "Image", webp: "Image", txt: "Text", md: "Text", zip: "ZIP" } as Record<string, string>)[ext(n)] || "File";
const when = (t: string) => {
  const d = new Date(t), now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};
const FileType = ({ name }: { name: string }) => <span className={`ft ft-${ext(name)}`}>{kind(name).slice(0, 4)}</span>;
const errorText = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Try again.");

function Avatar({ name, presence, big }: { name: string; presence?: Person["presence"]; big?: boolean }) {
  return <span className={`tm-av${big ? " big" : ""}`} title={name}>{ini(name)}{presence && <i className={`pr ${presence}`} />}</span>;
}
function ChatAvatar({ chat, me }: { chat: Chat; me: string }) {
  if (chat.kind === "channel") return <span className="tm-av ch"><Svg d={ICON.hash} /></span>;
  const others = chat.members.filter((m) => m.user_id !== me);
  if (chat.kind === "dm") return <Avatar name={chat.title} presence={others[0]?.presence} />;
  return <span className="tm-av grp">{others.slice(0, 2).map((p) => ini(p.name)[0]).join("")}</span>;
}
const headTitle = (c: Chat) => (c.kind === "channel" ? `${c.team} / ${c.title}` : c.title);

// --- Vault crypto (Web Crypto) ---------------------------------------------------------------------------------
const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
async function derive(pass: string, salt: Uint8Array<ArrayBuffer>) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 250000, hash: "SHA-256" }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function seal(key: CryptoKey, data: ArrayBuffer | Uint8Array<ArrayBuffer>) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, data: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data) };
}

// A file is shown only as an image, a PDF or plain text, with the type set here from its extension (never the
// stored type), so a shared HTML or script file can never run as a page of this site.
function viewable(name: string): string | null {
  const e = ext(name);
  if (/^(png|jpe?g|gif|webp)$/.test(e)) return `image/${e === "jpg" ? "jpeg" : e}`;
  if (e === "pdf") return "application/pdf";
  if (/^(txt|md|csv|json|log)$/.test(e)) return "text/plain";
  return null;
}

function Viewer({ file, onClose }: { file: File; onClose: () => void }) {
  const type = viewable(file.name);
  const [textBody, setTextBody] = useState("");
  const url = useMemo(() => URL.createObjectURL(type && type !== "text/plain" ? new Blob([file], { type }) : file), [file, type]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  useEffect(() => { if (type === "text/plain") file.text().then((t) => setTextBody(t.slice(0, 200000))); }, [file, type]);
  useEffect(() => {
    const esc = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="ndv" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ndv-box tm-viewer" role="dialog" aria-label={file.name}>
        <header><b>{file.name}</b><span className="sub">{size(file.size)}</span><span className="spacer" />
          <a className="btn" href={url} download={file.name}>Download</a>
          <button data-ndv-x aria-label="Close" onClick={onClose}><Svg d={ICON.x} /></button></header>
        <div className="tm-view-body">
          {type?.startsWith("image/") ? <img src={url} alt={file.name} className="tm-img" />
            : type === "application/pdf" ? <iframe src={url} title={file.name} />
            : type === "text/plain" ? <pre className="json tm-text">{textBody}</pre>
            : <div className="tm-start"><p className="sub">This type cannot be shown here. Download it to open it.</p></div>}
        </div>
      </div>
    </div>
  );
}

function download(file: File) {
  const url = URL.createObjectURL(file), a = Object.assign(document.createElement("a"), { href: url, download: file.name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function sharedFile(f: FileView): Promise<File> {
  const res = await fetch(`/api/messages/files/${f.id}`, { credentials: "same-origin" });
  if (!res.ok) throw new ApiError(res.status, "ERROR", "This file could not be loaded.");
  return new File([await res.blob()], f.name, { type: f.media_type });
}

export default function Messages() {
  const [list, setList] = useState<ChatList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sec, setSec] = useState<Section>(() => (location.hash === "#vault" ? "vault" : location.hash === "#files" ? "files" : "chat"));
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [tab, setTab] = useState<"chat" | "files">("chat");
  const [pane, setPane] = useState<"list" | "main">("list");
  const [composing, setComposing] = useState(false);
  const [q, setQ] = useState("");
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [viewing, setViewing] = useState<File | null>(null);
  const [vaultKey, setVaultKey] = useState<CryptoKey | null>(null);
  const lockTimer = useRef<number | undefined>(undefined);

  const toast = useCallback((text: string, bad?: boolean) => {
    setNote({ text, bad });
    window.setTimeout(() => setNote((n) => (n?.text === text ? null : n)), 3200);
  }, []);

  const reload = useCallback(async () => {
    try { setList(await api.get<ChatList>("/api/messages/chats")); setLoadError(null); }
    catch (e) { setLoadError(errorText(e)); }
  }, []);
  useEffect(() => {
    reload();
    const t = window.setInterval(() => document.visibilityState === "visible" && reload(), 6000);
    return () => window.clearInterval(t);
  }, [reload]);

  // The vault locks itself after 5 minutes without use.
  const touchVault = useCallback(() => {
    window.clearTimeout(lockTimer.current);
    lockTimer.current = window.setTimeout(() => { setVaultKey(null); toast("The vault locked itself after 5 minutes without use."); }, 5 * 60e3);
  }, [toast]);
  useEffect(() => () => window.clearTimeout(lockTimer.current), []);

  const myId = useMe().me.user_id;
  const chats = list?.chats ?? [];
  const current = chats.find((c) => c.id === currentId) ?? null;
  const unreadOf = (s: Section) => chats.filter((c) => (s === "teams") === (c.kind === "channel")).reduce((n, c) => n + c.unread, 0);

  const openChat = (c: Chat, t: "chat" | "files" = "chat") => {
    setComposing(false); setCurrentId(c.id); setTab(t); setPane("main");
    setSec(c.kind === "channel" ? "teams" : "chat");
  };
  const section = (s: Section) => {
    setSec(s); setQ(""); setComposing(false);
    if (s === "files" || s === "vault") { setCurrentId(null); setPane("main"); return; }
    const first = chats.filter((c) => (s === "teams") === (c.kind === "channel"))
      .sort((a, b) => (b.last?.at ?? "").localeCompare(a.last?.at ?? ""))[0];
    if (first && matchMedia("(min-width: 861px)").matches) openChat(first); else { setCurrentId(null); setPane("list"); }
  };
  // Open the first chat once the list arrives, as the mockup does on wide screens.
  const opened = useRef(false);
  useEffect(() => {
    if (!list || opened.current) return;
    opened.current = true;
    if (sec === "chat" || sec === "teams") section(sec); else setPane("main");
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const startDirect = async (person: Person) => {
    try { const c = await api.post<Chat>("/api/messages/direct", { user_id: person.user_id }); await reload(); setQ(""); openChat(c); }
    catch (e) { toast(errorText(e), true); }
  };

  if (loadError && !list) return <div className="page"><p className="error" role="alert">{loadError}</p></div>;

  const ql = q.trim().toLowerCase();
  let items: ReactNode;
  if (sec === "chat") {
    const shown = chats.filter((c) => c.kind !== "channel" && (!ql || c.title.toLowerCase().includes(ql)))
      .sort((a, b) => (b.last?.at ?? "").localeCompare(a.last?.at ?? ""));
    const people = ql ? (list?.people ?? []).filter((p) => p.user_id !== myId && p.name.toLowerCase().includes(ql)
      && !shown.some((c) => c.kind === "dm" && c.members.some((m) => m.user_id === p.user_id))) : [];
    items = shown.length || people.length ? <>
      {shown.map((c) => <Row key={c.id} chat={c} me={myId} selected={c.id === currentId} onOpen={() => openChat(c)} />)}
      {people.length > 0 && <><h4>People</h4>{people.map((p) => (
        <button key={p.user_id} className="tm-row" onClick={() => startDirect(p)}><Avatar name={p.name} presence={p.presence} />
          <span><b>{p.name}</b><small>{p.title ?? "Member"}. Start a chat</small></span></button>))}</>}
    </> : <p className="sub tm-empty">{list ? "No chats match." : "Loading…"}</p>;
  } else if (sec === "teams") {
    const teams = [...new Set(chats.filter((c) => c.kind === "channel").map((c) => c.team ?? ""))].sort();
    items = teams.map((team) => {
      const chans = chats.filter((c) => c.kind === "channel" && c.team === team && (!ql || headTitle(c).toLowerCase().includes(ql)))
        .sort((a, b) => (a.project_code ?? "").localeCompare(b.project_code ?? ""));
      return chans.length ? <div key={team}><h4>{team}</h4>{chans.map((c) => <Row key={c.id} chat={c} me={myId} selected={c.id === currentId} onOpen={() => openChat(c)} />)}</div> : null;
    });
  } else if (sec === "files") {
    items = <p className="sub tm-empty">Every file shared in your chats and channels. Choose one on the right to open it.</p>;
  } else {
    items = <div className="tm-vault-side"><p><Svg d={ICON.lock} /><b>Secure vault</b></p>
      <p className="sub">For contracts, salary letters, IDs and anything confidential. Files are encrypted on your device before they are stored, with a key made from your passphrase.</p>
      <p className="sub">Only you can open them, and only with the passphrase. If the passphrase is lost, the files cannot be recovered.</p>
      <p className="sub">Storage: the company database, encrypted. Administrators cannot read it.</p></div>;
  }

  const ctx = { me: myId, toast, setViewing, vaultKey, touchVault, maxBytes: list?.max_file_bytes ?? 10 * 1048576,
    toVault: () => { setSec("vault"); setCurrentId(null); setPane("main"); } };

  return (
    <div className="page tm-page">
      <div className="tm" data-pane={pane}>
        <nav className="tm-rail" aria-label="Messages sections">
          {SECTIONS.map(([k, label]) => (
            <button key={k} className={sec === k ? "on" : ""} aria-label={label} onClick={() => section(k)}>
              <Svg d={ICON[k]} /><span>{label}</span>
              <b className="tm-badge">{k === "chat" || k === "teams" ? unreadOf(k) || "" : ""}</b>
            </button>))}
        </nav>
        <aside className="tm-list">
          <header><h2>{SECTIONS.find(([k]) => k === sec)?.[1]}</h2>
            <button className="tm-icon" title="New chat" aria-label="New chat" hidden={sec !== "chat"}
                    onClick={() => { setComposing(true); setCurrentId(null); setPane("main"); }}><Svg d={ICON.new} /></button></header>
          <input type="search" className="tm-search" hidden={sec === "vault"} value={q} onChange={(e) => setQ(e.target.value)}
                 placeholder={sec === "files" ? "Search files" : "Search people and chats"} aria-label={sec === "files" ? "Search files" : "Search people and chats"} />
          <div className="tm-items">{items}</div>
        </aside>
        <section className="tm-main">
          {composing ? <NewChat people={list?.people ?? []} me={myId} onBack={() => setPane("list")} toast={toast}
                                onStart={async (c) => { await reload(); openChat(c); }} />
            : current ? <Conversation key={current.id} chat={current} tab={tab} setTab={(t) => openChat(current, t)} ctx={ctx}
                                      onBack={() => setPane("list")} onChanged={reload} />
            : sec === "files" ? <AllFiles q={q} chats={chats} onBack={() => setPane("list")} onOpenChat={openChat} ctx={ctx} />
            : sec === "vault" ? <VaultPane onBack={() => setPane("list")} vaultKey={vaultKey} toast={toast}
                                           onKey={(k) => { setVaultKey(k); if (k) touchVault(); }} onView={setViewing} touch={touchVault} />
            : null}
        </section>
      </div>
      {viewing && <Viewer file={viewing} onClose={() => setViewing(null)} />}
      {note && <div className={`flow-note${note.bad ? " bad" : ""}`} role="status">{note.text}</div>}
    </div>
  );
}

type Ctx = {
  me: string; toast: (t: string, bad?: boolean) => void; setViewing: (f: File) => void; vaultKey: CryptoKey | null;
  touchVault: () => void; maxBytes: number; toVault: () => void;
};

function Row({ chat: c, me, selected, onOpen }: { chat: Chat; me: string; selected: boolean; onOpen: () => void }) {
  const last = c.last;
  const preview = last ? `${last.mine ? "You: " : c.kind === "dm" ? "" : last.author_name.split(" ")[0] + ": "}${last.body || (last.files ? "Sent a file" : "")}`
    : c.kind === "channel" ? "No posts yet" : "No messages yet";
  return (
    <button className={`tm-row${selected ? " sel" : ""}${c.unread ? " is-unread" : ""}`} onClick={onOpen}>
      <ChatAvatar chat={c} me={me} />
      <span><b>{c.title}</b><small>{preview}</small></span>
      <span className="tm-meta">{last ? when(last.at) : ""}{c.unread > 0 && <i>{c.unread}</i>}</span>
    </button>
  );
}

function FileActions({ file, ctx }: { file: FileView; ctx: Ctx }) {
  const run = async (what: "open" | "down" | "vault") => {
    try {
      const f = await sharedFile(file);
      if (what === "open") ctx.setViewing(f);
      else if (what === "down") download(f);
      else if (!ctx.vaultKey) { ctx.toast("Unlock the vault first, then save the file again.", true); ctx.toVault(); }
      else {
        await storeInVault(ctx.vaultKey, f, "Confidential");
        ctx.touchVault(); ctx.toast(`A copy of ${f.name} is in the vault, encrypted.`);
      }
    } catch (e) { ctx.toast(errorText(e), true); }
  };
  return (
    <span className="tm-file-acts">
      <button title="Open" aria-label={`Open ${file.name}`} onClick={() => run("open")}><Svg d={ICON.eye} /></button>
      <button title="Download" aria-label={`Download ${file.name}`} onClick={() => run("down")}><Svg d={ICON.down} /></button>
      <button title="Save a copy to the vault" aria-label={`Save ${file.name} to the vault`} onClick={() => run("vault")}><Svg d={ICON.lock} /></button>
    </span>
  );
}

async function storeInVault(key: CryptoKey, file: File, label: string) {
  const { iv, data } = await seal(key, await file.arrayBuffer());
  const form = new FormData();
  form.append("name", file.name.slice(0, 200)); form.append("label", label); form.append("iv", b64(iv));
  form.append("size_bytes", String(file.size)); form.append("media_type", (file.type || "application/octet-stream").slice(0, 120));
  form.append("file", new Blob([data], { type: "application/octet-stream" }), "sealed");
  return api.upload<VaultItem>("/api/messages/vault/items", form);
}

function Conversation({ chat, tab, setTab, ctx, onBack, onChanged }: {
  chat: Chat; tab: "chat" | "files"; setTab: (t: "chat" | "files") => void; ctx: Ctx; onBack: () => void; onChanged: () => void;
}) {
  const [msgs, setMsgs] = useState<Message[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<File[]>([]);
  const [textBody, setTextBody] = useState("");
  const [sending, setSending] = useState(false);
  const [dropping, setDropping] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const latest = useRef<string | null>(null);

  const markRead = useCallback(() => { api.post(`/api/messages/chats/${chat.id}/read`).then(onChanged).catch(() => undefined); }, [chat.id, onChanged]);
  useEffect(() => {
    let live = true;
    api.get<Message[]>(`/api/messages/chats/${chat.id}/messages`).then((m) => {
      if (!live) return;
      setMsgs(m); latest.current = m.at(-1)?.created_at ?? null; markRead();
    }).catch((e) => live && setError(errorText(e)));
    // New messages arrive by asking for the ones after the newest shown.
    const t = window.setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      const after = latest.current ? `?after=${encodeURIComponent(latest.current)}` : "";
      try {
        const fresh = await api.get<Message[]>(`/api/messages/chats/${chat.id}/messages${after}`);
        if (!live || !fresh.length) return;
        setMsgs((m) => { const seen = new Set((m ?? []).map((x) => x.id)); return [...(m ?? []), ...fresh.filter((x) => !seen.has(x.id))]; });
        latest.current = fresh.at(-1)!.created_at;
        if (fresh.some((x) => !x.mine)) markRead();
      } catch { /* the next poll tries again */ }
    }, 3000);
    return () => { live = false; window.clearInterval(t); };
  }, [chat.id, markRead]);
  useEffect(() => { if (body.current) body.current.scrollTop = body.current.scrollHeight; }, [msgs, tab]);
  useEffect(() => { box.current?.focus(); }, [tab]);

  const total = pending.reduce((n, f) => n + f.size, 0);
  const tooBig = total > ctx.maxBytes;
  const limit = size(ctx.maxBytes);
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = textBody.trim();
    if ((!text && !pending.length) || sending) return;
    if (tooBig) { ctx.toast(`Files in one message can be up to ${limit} together. Remove some first.`, true); return; }
    const form = new FormData();
    form.append("body", text);
    pending.forEach((f) => form.append("files", f, f.name));
    setSending(true);
    try {
      const m = await api.upload<Message>(`/api/messages/chats/${chat.id}/messages`, form);
      setMsgs((x) => [...(x ?? []), m]); latest.current = m.created_at;
      setTextBody(""); setPending([]);
      if (box.current) box.current.style.height = "";
      onChanged();
    } catch (err) { ctx.toast(errorText(err), true); }
    finally { setSending(false); box.current?.focus(); }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } };
  const addFiles = (files: FileList | File[]) => setPending((p) => [...p, ...Array.from(files)].slice(0, 10));
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDropping(false); if (e.dataTransfer.files.length) { if (tab !== "chat") setTab("chat"); addFiles(e.dataTransfer.files); } };
  const onPaste = (e: ClipboardEvent) => { if (e.clipboardData.files.length) addFiles(e.clipboardData.files); };

  const others = chat.members.filter((m) => m.user_id !== ctx.me);
  const sub = chat.kind === "dm" ? `${others[0]?.title ?? "Member"}, ${others[0]?.presence ?? "offline"}`
    : chat.kind === "channel" ? `${chat.member_count} member${chat.member_count === 1 ? "" : "s"}`
    : `${chat.members.length} people: ${chat.members.map((m) => m.name).join(", ")}`;

  let thread: ReactNode;
  if (error) thread = <p className="error" role="alert">{error}</p>;
  else if (!msgs) thread = <p className="sub">Loading…</p>;
  else if (tab === "files") {
    const files = msgs.flatMap((m) => m.files.map((f) => ({ ...f, from: m.mine ? "You" : m.author_name, at: m.created_at }))).reverse();
    thread = files.length ? (
      <table className="tm-table"><thead><tr><th>Name</th><th>Shared by</th><th>When</th><th>Size</th><th /></tr></thead>
        <tbody>{files.map((f) => <tr key={f.id}><td><FileType name={f.name} />{f.name}</td><td>{f.from}</td><td>{when(f.at)}</td><td>{size(f.size_bytes)}</td><td><FileActions file={f} ctx={ctx} /></td></tr>)}</tbody></table>
    ) : <div className="tm-start"><p className="sub">No files shared here yet. Attach one in the chat.</p></div>;
  } else if (!msgs.length) {
    thread = <div className="tm-start"><ChatAvatar chat={chat} me={ctx.me} /><p><b>{headTitle(chat)}</b></p>
      <p className="sub">{chat.kind === "channel" ? "No posts yet. Start the conversation." : "This is the start of your conversation."}</p></div>;
  } else {
    let lastDay = "", lastFrom = "", lastAt = 0;
    thread = msgs.map((m) => {
      const at = new Date(m.created_at), day = at.toDateString();
      const head = m.author_id !== lastFrom || at.getTime() - lastAt > 10 * 60e3 || day !== lastDay;
      const sep = day !== lastDay;
      lastDay = day; lastFrom = m.author_id; lastAt = at.getTime();
      const presence = chat.members.find((p) => p.user_id === m.author_id)?.presence;
      return (
        <div key={m.id}>
          {sep && <div className="tm-day"><span>{at.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</span></div>}
          <article className={`tm-msg${m.mine ? " me" : ""}${head ? "" : " cont"}`}>
            {head ? <Avatar name={m.author_name} presence={presence} /> : <span className="tm-av ghost" />}
            <div>
              {head && <div className="tm-who"><b>{m.mine ? "You" : m.author_name}</b><span className="sub">{at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span></div>}
              {m.body && <p style={{ whiteSpace: "pre-wrap" }}>{m.body}</p>}
              {m.files.map((f) => (
                <div className="tm-file" key={f.id}><FileType name={f.name} /><span className="fn"><b>{f.name}</b><small>{size(f.size_bytes)}</small></span><FileActions file={f} ctx={ctx} /></div>))}
            </div>
          </article>
        </div>
      );
    });
  }

  return (
    <div className={`tm-main-in${dropping ? " dropping" : ""}`} style={{ display: "contents" }}
         onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(true); } }}
         onDragLeave={(e) => { if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node)) setDropping(false); }} onDrop={onDrop}>
      <header className="tm-head">
        <button className="tm-icon tm-back" aria-label="Back to the list" onClick={onBack}><Svg d={ICON.back} /></button>
        <ChatAvatar chat={chat} me={ctx.me} />
        <span className="tm-title"><b>{headTitle(chat)}</b><small>{sub}</small></span>
        <nav className="tm-tabs">{(["chat", "files"] as const).map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>{t === "chat" ? (chat.kind === "channel" ? "Posts" : "Chat") : "Files"}</button>))}</nav>
      </header>
      <div className="tm-body" ref={body}>{thread}</div>
      {tab === "chat" && (
        <form className="tm-compose" onSubmit={send}>
          <div className="tm-pending">{pending.map((f, i) => (
            <span key={i} className={`tm-chip${tooBig ? " bad" : ""}`}><FileType name={f.name} />
              <span className="fn"><b>{f.name}</b><small>{size(f.size)}</small></span>
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setPending((p) => p.filter((_, j) => j !== i))}><Svg d={ICON.x} /></button></span>))}</div>
          <div className="tm-compose-row">
            <label className="tm-icon tm-attach" title={`Attach files (up to ${limit} together)`}><Svg d={ICON.clip} />
              <input type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} /></label>
            <textarea ref={box} rows={1} value={textBody} aria-label="Message" maxLength={4000} onKeyDown={onKey} onPaste={onPaste}
                      placeholder={`Type a message${chat.kind === "channel" ? " to " + chat.title : ""}`}
                      onChange={(e) => { setTextBody(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(160, e.target.scrollHeight)}px`; }} />
            <button className="primary tm-send" aria-label="Send" disabled={sending}><Svg d={ICON.send} /></button>
          </div>
          <small className="sub">Enter to send, Shift and Enter for a new line. Drop files anywhere in the chat.</small>
        </form>
      )}
      <div className="tm-drop" style={dropping ? { display: "grid" } : undefined}>Drop files to share them in {headTitle(chat)}</div>
    </div>
  );
}

function NewChat({ people, me, onBack, onStart, toast }: {
  people: Person[]; me: string; onBack: () => void; onStart: (c: Chat) => void; toast: (t: string, bad?: boolean) => void;
}) {
  const [chosen, setChosen] = useState<Person[]>([]);
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), [chosen]);
  const toggle = (p: Person) => { setChosen((c) => (c.some((x) => x.user_id === p.user_id) ? c.filter((x) => x.user_id !== p.user_id) : [...c, p])); setQ(""); };
  const start = async () => {
    setBusy(true);
    try {
      const c = chosen.length === 1 ? await api.post<Chat>("/api/messages/direct", { user_id: chosen[0].user_id })
        : await api.post<Chat>("/api/messages/groups", { user_ids: chosen.map((p) => p.user_id), name: name.trim() });
      onStart(c);
    } catch (e) { toast(errorText(e), true); setBusy(false); }
  };
  const shown = people.filter((p) => p.user_id !== me && `${p.name} ${p.title ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  return <>
    <header className="tm-head"><button className="tm-icon tm-back" aria-label="Back to the list" onClick={onBack}><Svg d={ICON.back} /></button>
      <span className="tm-title"><b>New chat</b><small>Choose one person, or several for a group chat</small></span></header>
    <div className="tm-new">
      <div className="tm-to">To: {chosen.map((p) => (
        <span key={p.user_id} className="tm-pill">{p.name}<button aria-label={`Remove ${p.name}`} onClick={() => toggle(p)}><Svg d={ICON.x} /></button></span>))}
        <input ref={input} type="search" placeholder="Type a name or title" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find people" /></div>
      {chosen.length > 1 && <label>Group name (optional)<input className="tm-gname" value={name} maxLength={80} onChange={(e) => setName(e.target.value)}
                                                                 placeholder={chosen.map((p) => p.name.split(" ")[0]).join(", ")} /></label>}
      <div className="tm-people">{shown.map((p) => (
        <button key={p.user_id} className={`tm-row${chosen.some((x) => x.user_id === p.user_id) ? " sel" : ""}`} onClick={() => toggle(p)}>
          <Avatar name={p.name} presence={p.presence} /><span><b>{p.name}</b><small>{p.title ?? "Member"}, {p.presence}</small></span></button>))}
        {!shown.length && <p className="sub">Nobody matches.</p>}</div>
      <div className="row"><span className="spacer" /><button className="primary" disabled={!chosen.length || busy} onClick={start}>Start chat</button></div>
    </div>
  </>;
}

function AllFiles({ q, chats, onBack, onOpenChat, ctx }: { q: string; chats: Chat[]; onBack: () => void; onOpenChat: (c: Chat) => void; ctx: Ctx }) {
  const [files, setFiles] = useState<Shared[] | null>(null);
  useEffect(() => {
    let live = true;
    const t = window.setTimeout(() => api.get<Shared[]>(`/api/messages/files?q=${encodeURIComponent(q.trim())}`)
      .then((f) => live && setFiles(f)).catch((e) => ctx.toast(errorText(e), true)), q ? 250 : 0);
    return () => { live = false; window.clearTimeout(t); };
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const all = files ?? [];
  return <>
    <header className="tm-head"><button className="tm-icon tm-back" aria-label="Back" onClick={onBack}><Svg d={ICON.back} /></button>
      <span className="tm-title"><b>Files</b><small>{files ? `${all.length} file${all.length === 1 ? "" : "s"} shared in chats${q ? " matching" : ""}, ${size(all.reduce((s, f) => s + f.size_bytes, 0))}` : "Loading…"}</small></span></header>
    <div className="tm-body">{all.length ? (
      <table className="tm-table"><thead><tr><th>Name</th><th>In</th><th>When</th><th>Size</th><th /></tr></thead>
        <tbody>{all.map((f) => { const c = chats.find((x) => x.id === f.chat_id); return (
          <tr key={f.id}><td><FileType name={f.name} />{f.name}</td>
            <td>{c ? <button className="link" onClick={() => onOpenChat(c)}>{f.chat_title}</button> : f.chat_title}</td>
            <td>{when(f.created_at)}</td><td>{size(f.size_bytes)}</td><td><FileActions file={f} ctx={ctx} /></td></tr>); })}</tbody></table>
    ) : files && <div className="tm-start"><p className="sub">{q ? "No files match your search." : "No files yet. Attach a file in any chat and it shows up here."}</p></div>}</div>
  </>;
}

function VaultPane({ onBack, vaultKey, onKey, onView, toast, touch }: {
  onBack: () => void; vaultKey: CryptoKey | null; onKey: (k: CryptoKey | null) => void; onView: (f: File) => void;
  toast: (t: string, bad?: boolean) => void; touch: () => void;
}) {
  const [vault, setVault] = useState<Vault | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState("Confidential");
  const [removing, setRemoving] = useState<VaultItem | null>(null);
  const pass = useRef<HTMLInputElement>(null);
  const load = useCallback(() => api.get<Vault>("/api/messages/vault").then(setVault).catch((e) => setMsg(errorText(e))), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!vaultKey) pass.current?.focus(); }, [vaultKey, vault]);

  const unlock = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget, p = (form.elements.namedItem("pass") as HTMLInputElement).value;
    setBusy(true); setMsg("");
    try {
      if (!vault?.key) {
        if (p.length < 12) { setMsg("Use at least 12 characters."); return; }
        if (p !== (form.elements.namedItem("again") as HTMLInputElement).value) { setMsg("The two passphrases are not the same."); return; }
        const salt = crypto.getRandomValues(new Uint8Array(16)), key = await derive(p, salt);
        const check = await seal(key, new TextEncoder().encode("abteilo-vault"));
        await api.put("/api/messages/vault/key", { salt: b64(salt), check_iv: b64(check.iv), check_data: b64(check.data) });
        onKey(key); toast("Vault created. Keep the passphrase somewhere safe."); await load();
      } else {
        const key = await derive(p, unb64(vault.key.salt));
        try { await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(vault.key.check_iv) }, key, unb64(vault.key.check_data)); }
        catch { setMsg("That passphrase is not right."); return; }
        onKey(key);
      }
    } catch (err) { setMsg(errorText(err)); }
    finally { setBusy(false); }
  };
  const openItem = async (item: VaultItem): Promise<File | null> => {
    if (!vaultKey) return null;
    try {
      const res = await fetch(`/api/messages/vault/items/${item.id}`, { credentials: "same-origin" });
      if (!res.ok) throw new Error();
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(res.headers.get("X-Vault-IV") ?? "") }, vaultKey, await res.arrayBuffer());
      touch();
      return new File([plain], item.name, { type: item.media_type });
    } catch { toast("This file could not be decrypted with the current key.", true); return null; }
  };
  const upload = async (files: FileList) => {
    if (!vaultKey || !vault) return;
    setBusy(true);
    let added = 0;
    for (const f of Array.from(files)) {
      if (f.size > vault.max_file_bytes) { toast(`${f.name} is larger than ${size(vault.max_file_bytes)}.`, true); continue; }
      try { await storeInVault(vaultKey, f, label); added += 1; } catch (e) { toast(errorText(e), true); }
    }
    setBusy(false); touch();
    if (added) toast("Encrypted and stored in the vault.");
    load();
  };

  const head = (
    <header className="tm-head"><button className="tm-icon tm-back" aria-label="Back" onClick={onBack}><Svg d={ICON.back} /></button>
      <span className="tm-av ch"><Svg d={vaultKey ? ICON.unlock : ICON.lock} /></span>
      <span className="tm-title"><b>Secure vault</b><small>{vaultKey ? "Unlocked. Locks after 5 minutes without use." : "Locked"}</small></span>
      {vaultKey && <button data-vlock onClick={() => onKey(null)}><Svg d={ICON.lock} />Lock now</button>}</header>
  );
  if (!vault) return <>{head}<div className="tm-body"><p className={msg ? "error" : "sub"}>{msg || "Loading…"}</p></div></>;
  if (!vaultKey) {
    const isNew = !vault.key;
    return <>{head}
      <form className="tm-vault-gate" onSubmit={unlock}><Svg d={ICON.lock} /><h3>{isNew ? "Set up your vault" : "Unlock the vault"}</h3>
        <p className="sub">{isNew ? "Choose a passphrase of at least 12 characters. It never leaves this device and is not stored anywhere: without it, nobody can open the files, including administrators." : "Enter your vault passphrase."}</p>
        <input ref={pass} type="password" name="pass" autoComplete={isNew ? "new-password" : "current-password"} placeholder="Vault passphrase" aria-label="Vault passphrase" required minLength={isNew ? 12 : 1} />
        {isNew && <input type="password" name="again" autoComplete="new-password" placeholder="Type it again" aria-label="Type the passphrase again" required />}
        <p className="tm-err" role="alert">{msg}</p>
        <button className="primary" disabled={busy}>{busy ? "Working…" : isNew ? "Create vault" : "Unlock"}</button></form></>;
  }
  return <>{head}
    <div className="tm-body tm-vault">
      <form className="tm-vault-up" onSubmit={(e) => e.preventDefault()}>
        <label className="drop-area small"><Svg d={ICON.lock} /><span><b>Add confidential files</b> or <u>browse</u></span>
          <small>{busy ? "Encrypting…" : `Encrypted before they are stored. Up to ${size(vault.max_file_bytes)} each.`}</small>
          <input type="file" multiple className="drop-input" hidden disabled={busy} onChange={(e) => { if (e.target.files?.length) upload(e.target.files); e.target.value = ""; }} /></label>
        <label>Label<select value={label} onChange={(e) => setLabel(e.target.value)}>{LABELS.map((l) => <option key={l}>{l}</option>)}</select></label>
      </form>
      {vault.items.length ? (
        <table className="tm-table"><thead><tr><th>Name</th><th>Label</th><th>Added</th><th>Size</th><th /></tr></thead>
          <tbody>{vault.items.map((f) => (
            <tr key={f.id}><td><FileType name={f.name} />{f.name}</td><td><span className="tm-label">{f.label}</span></td><td>{when(f.created_at)}</td><td>{size(f.size_bytes)}</td>
              <td className="tm-file-acts">
                <button title="Open" aria-label={`Open ${f.name}`} onClick={async () => { const x = await openItem(f); if (x) onView(x); }}><Svg d={ICON.eye} /></button>
                <button title="Download" aria-label={`Download ${f.name}`} onClick={async () => { const x = await openItem(f); if (x) download(x); }}><Svg d={ICON.down} /></button>
                <button title="Delete" aria-label={`Delete ${f.name}`} onClick={() => setRemoving(f)}><Svg d={ICON.trash} /></button></td></tr>))}</tbody></table>
      ) : <div className="tm-start"><p className="sub">The vault is empty. Add files above, or use the lock button on any file in a chat.</p></div>}
    </div>
    {removing && <Confirm title="Delete from the vault" verb="Delete" text={`Delete "${removing.name}" from the vault? This cannot be undone.`}
                          onClose={() => setRemoving(null)}
                          onYes={async () => {
                            try { await api.post(`/api/messages/vault/items/${removing.id}/delete`); toast("Deleted from the vault."); }
                            catch (e) { toast(errorText(e), true); }
                            setRemoving(null); load();
                          }} />}
  </>;
}
