import { DragEvent, FormEvent, KeyboardEvent, ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, api, streamEvents } from "../api";
import { Live, Reply, sourceKind } from "../components/Assistant";
import { useMe } from "../hooks";
import type { AiFile, AiProject, AssistantReply, ChatMessage, Claim, Conversation, Evidence, KnowledgeDoc } from "../types";
import { Confirm, KnowledgePicker, MoveTo, ProjectForm } from "./assistant/Dialogs";
import { useAssistantScopes } from "./Today";

const EXAMPLES: Record<string, string[]> = {
  engineering: ["Which projects are blocked, and why?", "Which tasks are overdue?"],
  finance: ["How much budget is left this quarter?", "Which purchase requests are pending?"],
  human_resources: ["How many leave days do I have left?", "What does the leave policy say about carry-over?"],
  it_security: ["Which access requests are open?", "Who approves role changes?"],
  company: ["What needs my attention today?", "Which projects are blocked and which departments are close to budget?"],
  custom: ["Summarise our department documents.", "What changed in our documents recently?"],
};
const REPORT = "Make me a PDF report of the current progress";
const ACCEPT = ".txt,.md,.csv,.pdf,.docx,.xlsx";
const MAX_ATTACH = 10;

const P = {
  plus: "M12 5v14M5 12h14", search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4", dots: "M5 12h.01M12 12h.01M19 12h.01",
  pin: "M9 4h6l-1 6 4 3v2H6v-2l4-3-1-6zM12 15v5", clip: "M20 11.5 12.5 19a5 5 0 0 1-7-7L13 4.5a3.3 3.3 0 0 1 4.7 4.7L10.2 16.7a1.7 1.7 0 0 1-2.4-2.4L14.5 7.6",
  book: "M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4zM5 17a3 3 0 0 1 3-3h10", folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z",
  send: "M12 19V5M6 11l6-6 6 6", x: "M6 6l12 12M18 6 6 18", trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3", pen: "M4 20h4L19 9l-4-4L4 16v4z",
  panel: "M4 5h16v14H4zM15 5v14", menu: "M4 7h16M4 12h16M4 17h16", file: "M7 3h7l5 5v13H7zM14 3v5h5",
};
const Svg = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;
const KIND: Record<string, string> = { text: "Text", markdown: "Markdown", csv: "CSV", pdf: "PDF", docx: "Word", xlsx: "Excel" };
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** Something given with the next message: an uploaded file, a file still being read, or a Knowledge document. */
type Attach = { key: string; name: string; sub: string; kb: boolean; id?: string; reading?: boolean };
type Used = { key: string; name: string; sub: string; kb: boolean };
type Turn = { role: "user"; text: string; files: Used[] } | { role: "assistant"; payload: Live; messageId?: string };
type Dialog =
  | { kind: "project"; project: AiProject | null; moveChat?: Conversation }
  | { kind: "move"; chat: Conversation }
  | { kind: "knowledge" }
  | { kind: "confirm"; title: string; text: string; verb: string; yes: () => Promise<void> };
type Handoff = { ask?: string; open?: string; scope?: string | null } | null;

/** The Assistant as a chat app: chats and projects on the left, the conversation in the middle (only the messages
 * scroll; the message box stays at the bottom) and its context on the right. Everything is stored by the server. */
export default function AssistantPage() {
  const { me } = useMe();
  const scopes = useAssistantScopes();
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const chatId = params.get("chat");
  const projectId = chatId ? null : params.get("project");
  const [handoff] = useState<Handoff>(() => location.state as Handoff);

  const [chats, setChats] = useState<Conversation[] | null>(null);
  const [projects, setProjects] = useState<AiProject[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [opening, setOpening] = useState(false);
  const [text, setText] = useState("");
  const [attach, setAttach] = useState<Attach[]>([]);
  const [scope, setScope] = useState<string | null>(
    scopes.some((s) => s.id === handoff?.scope) ? handoff!.scope! : scopes[0]?.id ?? null);
  const [mode, setMode] = useState<"general" | "heavy">("general");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [side, setSide] = useState(() => window.innerWidth > 860);
  const [ctx, setCtx] = useState(() => window.innerWidth > 1180);
  const [menu, setMenu] = useState<{ chat: Conversation; x: number; y: number; from: HTMLElement } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; where: "side" | "top" } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [drop, setDrop] = useState(false);
  const [height, setHeight] = useState<number>();

  const shell = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const projectFile = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const follow = useRef(true);
  const noteTimer = useRef<number | undefined>(undefined);

  const chat = chats?.find((c) => c.id === chatId) ?? null;
  const projectOf = (id: string | null | undefined) => projects.find((p) => p.id === id) ?? null;
  const project = projectOf(chat ? chat.project_id : projectId);

  const toast = (t: string) => {
    setNote(t);
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), 2800);
  };
  const go = (next: { chat?: string; project?: string }) => {
    abort.current?.abort();
    setParams(next.chat ? { chat: next.chat } : next.project ? { project: next.project } : {});
    if (window.innerWidth <= 860) setSide(false);
  };

  const loadChats = useCallback(() => api.get<Conversation[]>("/api/conversations").then(setChats), []);
  const loadProjects = useCallback(() => api.get<AiProject[]>("/api/assistant/projects").then(setProjects), []);
  useEffect(() => {
    Promise.all([loadChats(), loadProjects()]).catch((e) =>
      setLoadError(e instanceof ApiError ? e.message : "Your chats could not be loaded."));
  }, [loadChats, loadProjects]);

  // The assistant fills the window below the top bar; only its lists, messages and context scroll.
  useLayoutEffect(() => {
    const fit = () => {
      const top = shell.current?.getBoundingClientRect().top ?? 0;
      setHeight(Math.max(420, window.innerHeight - top - 12));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (location.state) navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.state, location.pathname, location.search, navigate]);

  // Opening a chat reads its messages; a chat keeps the scope it started in.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!chatId) { opened.current = null; setTurns([]); setError(null); return; }
    if (opened.current === chatId) return;
    opened.current = chatId;
    setTurns([]);
    setError(null);
    setOpening(true);
    follow.current = true;
    api.get<ChatMessage[]>(`/api/conversations/${chatId}/messages`).then((messages) => {
      if (opened.current !== chatId) return;
      setTurns(messages.map((m) => (m.role === "user"
        ? { role: "user", text: m.content, files: usedOf(m) }
        : { role: "assistant", payload: m.payload, messageId: m.id })));
    }, (e) => setError(e instanceof ApiError && e.status === 404 ? "This chat no longer exists." : "The chat could not be opened."))
      .finally(() => setOpening(false));
  }, [chatId]);
  useEffect(() => { if (chat) setScope(chat.department_id); }, [chat?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = scroller.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [turns, busy, error]);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") { setMenu(null); setDialog(null); }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "o") { e.preventDefault(); newChat(); }
    };
    const onClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(".ai-menu, .ai-dots, [data-menu]")) setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("click", onClick); };
  });

  /* ---------- Attachments ---------- */
  const upload = async (files: FileList | File[]) => {
    const list = [...files].slice(0, Math.max(0, MAX_ATTACH - attach.length));
    if (list.length < files.length) toast(`Up to ${MAX_ATTACH} files per message.`);
    for (const f of list) {
      const key = `up-${Math.random().toString(36).slice(2)}`;
      setAttach((a) => [...a, { key, name: f.name, sub: "Reading…", kb: false, reading: true }]);
      const form = new FormData();
      form.append("file", f);
      try {
        const done = await api.upload<AiFile>("/api/assistant/files", form);
        setAttach((a) => a.map((x) => (x.key === key ? { key, id: done.id, name: done.name, kb: false,
          sub: `${KIND[done.kind]}, ${size(done.size_bytes)}` } : x)));
      } catch (e) {
        setAttach((a) => a.filter((x) => x.key !== key));
        toast(`${f.name}: ${e instanceof ApiError ? e.message : "could not be read."}`);
      }
    }
    input.current?.focus();
  };
  const unattach = (a: Attach) => {
    setAttach((list) => list.filter((x) => x.key !== a.key));
    if (!a.kb && a.id) api.del(`/api/assistant/files/${a.id}`).catch(() => undefined);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrop(false);
    if (e.dataTransfer.files.length) upload(e.dataTransfer.files);
  };

  /* ---------- Sending ---------- */
  const patchLive = (update: (live: Live) => Live) =>
    setTurns((t) => {
      const last = t[t.length - 1];
      return last?.role === "assistant" ? [...t.slice(0, -1), { role: "assistant", payload: update(last.payload) }] : t;
    });

  const send = async (e?: FormEvent, preset?: string) => {
    e?.preventDefault();
    const message = (preset ?? text).trim();
    if (!message || busy) return;
    if (attach.some((a) => a.reading)) return toast("Wait until the files are read.");
    const given = attach;
    const startedIn = chat ? null : projectId;
    setText("");
    setAttach([]);
    setError(null);
    setBusy(true);
    follow.current = true;
    setTurns((t) => [...t, { role: "user", text: message, files: given.map(({ key, name, sub, kb }) => ({ key, name, sub, kb })) },
                     { role: "assistant", payload: { stage: "planning", claims: [] } }]);
    // Nothing is stored for an answer that did not finish: the question and its files go back into the box.
    const giveBack = () => {
      setText((t) => t || message);
      setAttach((a) => [...given, ...a.filter((x) => !given.some((g) => g.key === x.key))]);
    };
    const controller = new AbortController();
    abort.current = controller;
    let created: string | null = null;
    try {
      await streamEvents("/api/assistant/messages/stream", {
        conversation_id: chat?.id ?? null, department_id: chat ? chat.department_id : scope, project_id: startedIn,
        message, mode, file_ids: given.filter((a) => !a.kb).map((a) => a.id), document_ids: given.filter((a) => a.kb).map((a) => a.id),
      }, (event, data) => {
        if (event === "stage") patchLive((l) => ({ ...l, stage: data as string }));
        else if (event === "evidence") patchLive((l) => ({ ...l, evidence: data as Evidence[] }));
        else if (event === "summary") {
          const s = data as { text: string; status: Claim["status"]; reason: string | null };
          patchLive((l) => ({ ...l, summary: s.text, summary_status: s.status, summary_reason: s.reason }));
        } else if (event === "claim") patchLive((l) => ({ ...l, claims: [...(l.claims ?? []), data as Claim] }));
        else if (event === "final") {
          const reply = data as AssistantReply;
          patchLive(() => reply);
          if (!chat) created = reply.conversation_id;
        } else if (event === "error") {
          setTurns((t) => t.slice(0, -2));
          setError((data as { message: string }).message);
          giveBack();
        }
      }, controller.signal);
    } catch (err) {
      const stopped = err instanceof DOMException && err.name === "AbortError";
      // Stopped: the question stays on screen, unanswered. Failed: it goes back into the box to try again.
      setTurns((t) => (t[t.length - 1]?.role === "assistant" ? t.slice(0, stopped ? -1 : -2) : t));
      if (!stopped) {
        setError(err instanceof ApiError ? err.message : "The answer could not be completed.");
        if (!(err instanceof ApiError && err.status === 404)) giveBack();
      }
    } finally {
      setBusy(false);
      abort.current = null;
    }
    await loadChats().catch(() => undefined);
    if (created) {
      opened.current = created;      // the turns on screen are this chat's
      setParams({ chat: created });
      loadProjects().catch(() => undefined);
    }
  };

  // A question handed over from Today or search is asked once; a timer keeps StrictMode from asking twice.
  const handed = useRef(false);
  useEffect(() => {
    if (handed.current || !handoff || (!handoff.ask && !handoff.open)) return;
    const t = setTimeout(() => {
      handed.current = true;
      if (handoff.open) setParams({ chat: handoff.open });
      else if (handoff.ask) send(undefined, handoff.ask);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- Chat actions ---------- */
  const newChat = () => {
    go({});
    setAttach([]);
    setTimeout(() => input.current?.focus(), 0);
  };
  const patchChat = async (c: Conversation, body: Partial<Pick<Conversation, "title" | "pinned" | "project_id">>) => {
    try {
      const updated = await api.patch<Conversation>(`/api/conversations/${c.id}`, body);
      setChats((list) => (list ?? []).map((x) => (x.id === c.id ? updated : x)));
      if ("project_id" in body) loadProjects().catch(() => undefined);
      return updated;
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "The chat could not be changed.");
      return null;
    }
  };
  const act = (a: "pin" | "rename" | "move" | "delete", c: Conversation) => {
    setMenu(null);
    if (a === "pin") patchChat(c, { pinned: !c.pinned }).then((u) => u && toast(u.pinned ? "Pinned. It stays at the top of the list." : "Unpinned."));
    if (a === "rename") setRenaming({ id: c.id, where: side && chats?.some((x) => x.id === c.id) && rowVisible(c.id) ? "side" : "top" });
    if (a === "move") setDialog({ kind: "move", chat: c });
    if (a === "delete") setDialog({
      kind: "confirm", title: "Delete chat?", verb: "Delete",
      text: `"${c.title}" and its messages are deleted for good. This cannot be undone.`,
      yes: async () => {
        try {
          await api.del(`/api/conversations/${c.id}`);
          setChats((list) => (list ?? []).filter((x) => x.id !== c.id));
          if (chatId === c.id) go({});
          loadProjects().catch(() => undefined);
          toast("Chat deleted.");
        } catch (e) {
          toast(e instanceof ApiError ? e.message : "The chat could not be deleted.");
        }
        setDialog(null);
      },
    });
  };
  const rowVisible = (id: string) => !!document.querySelector(`.ai-side [data-chat="${id}"]`);
  const finishRename = (c: Conversation, value: string | null) => {
    setRenaming(null);
    const t = value?.trim();
    if (t && t !== c.title) patchChat(c, { title: t.slice(0, 80) });
  };

  /* ---------- Project actions ---------- */
  const deleteProject = (p: AiProject) => setDialog({
    kind: "confirm", title: "Delete project?", verb: "Delete project",
    text: `"${p.name}", its instructions and ${p.files.length === 1 ? "its file are" : `its ${p.files.length} files are`} deleted.${p.chat_count ? ` ${p.chat_count === 1 ? "Its chat is" : `Its ${p.chat_count} chats are`} kept and ${p.chat_count === 1 ? "moves" : "move"} to Recent.` : ""}`,
    yes: async () => {
      try {
        await api.del(`/api/assistant/projects/${p.id}`);
        if (projectId === p.id) go({});
        await Promise.all([loadProjects(), loadChats()]);
        toast("Project deleted.");
      } catch (e) {
        toast(e instanceof ApiError ? e.message : "The project could not be deleted.");
      }
      setDialog(null);
    },
  });
  const addProjectFiles = async (p: AiProject, files: FileList) => {
    let added = 0;
    for (const f of [...files]) {
      const form = new FormData();
      form.append("file", f);
      try {
        await api.upload<AiFile>(`/api/assistant/projects/${p.id}/files`, form);
        added += 1;
      } catch (e) {
        toast(`${f.name}: ${e instanceof ApiError ? e.message : "could not be added."}`);
      }
    }
    await loadProjects().catch(() => undefined);
    if (added) toast(`${added} file${added === 1 ? "" : "s"} added to ${p.name}.`);
  };
  const removeProjectFile = (p: AiProject, f: AiFile) => setDialog({
    kind: "confirm", title: "Remove file?", verb: "Remove",
    text: `"${f.name}" is removed from ${p.name}. Chats already answered keep their sources.`,
    yes: async () => {
      try {
        await api.del(`/api/assistant/projects/${p.id}/files/${f.id}`);
        await loadProjects();
      } catch (e) {
        toast(e instanceof ApiError ? e.message : "The file could not be removed.");
      }
      setDialog(null);
    },
  });

  if (scopes.length === 0) {
    return <div className="card empty">The assistant is not enabled in any of your departments. Ask the owner for access.</div>;
  }

  /* ---------- Rendering ---------- */
  const scopeName = (id: string | null) => scopes.find((s) => s.id === id)?.name
    ?? me.workspaces.find((w) => w.department_id === id)?.name ?? "A department you no longer use";
  const ws = me.workspaces.find((w) => w.department_id === scope);
  const access = ws ? `Member | ${ws.permissions.length} permission${ws.permissions.length === 1 ? "" : "s"} here` : "Company executive read";
  const examples = [...(EXAMPLES[ws ? ws.template : "company"] ?? EXAMPLES.custom).slice(0, 2), REPORT];

  const needle = q.trim().toLowerCase();
  const listed = (chats ?? []).filter((c) => !needle || c.title.toLowerCase().includes(needle));
  const pinned = listed.filter((c) => c.pinned), recent = listed.filter((c) => !c.pinned);

  const dots = (c: Conversation, label: string) => (
    <button type="button" className="ai-dots" data-menu aria-label={label} aria-haspopup="menu" aria-expanded={menu?.chat.id === c.id}
            onClick={(e) => {
              e.stopPropagation();
              if (menu?.chat.id === c.id) return setMenu(null);
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ chat: c, x: r.right, y: r.bottom + 4, from: e.currentTarget });
            }}><Svg d={P.dots} /></button>
  );
  const row = (c: Conversation) => (
    <li key={c.id} className={`ai-row${c.id === chatId ? " on" : ""}`} data-chat={c.id}>
      {renaming?.id === c.id && renaming.where === "side"
        ? <RenameInput value={c.title} onDone={(v) => finishRename(c, v)} />
        : <>
          <button type="button" className="ai-row-btn" title={c.title} onClick={() => go({ chat: c.id })}>
            {c.pinned && <Svg d={P.pin} />}<span>{c.title}</span></button>
          {dots(c, `More for ${c.title}`)}
        </>}
    </li>
  );

  const top = (title: ReactNode, extra?: ReactNode) => (
    <header className="ai-top">
      {!side && <button type="button" className="icon-btn" aria-label="Show the chat list" onClick={() => setSide(true)}><Svg d={P.menu} /></button>}
      {title}<span className="spacer" />{extra}
      <button type="button" className="icon-btn" aria-label={`${ctx ? "Hide" : "Show"} the context`} aria-pressed={ctx} title="Context"
              onClick={() => setCtx(!ctx)}><Svg d={P.panel} /></button>
    </header>
  );

  const lockedScope = !!chat;
  const composer = (placeholder: string) => (
    <form className="composer ai-composer" onSubmit={send}>
      <div className="composer-box">
        {attach.length > 0 && (
          <ul className="ai-attach">
            {attach.map((a) => (
              <li key={a.key}><Svg d={a.kb ? P.book : P.file} /><span><b>{a.name}</b><small>{a.sub}</small></span>
                <button type="button" aria-label={`Remove ${a.name}`} onClick={() => unattach(a)}><Svg d={P.x} /></button></li>
            ))}
          </ul>
        )}
        <textarea ref={input} rows={1} maxLength={4000} aria-label="Message" placeholder={placeholder} value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
                  }} />
        <div className="composer-row">
          <button type="button" className="chip ai-ic" title="Attach files to this message" disabled={busy}
                  onClick={() => fileInput.current?.click()}><Svg d={P.clip} /><span>Attach</span></button>
          <button type="button" className="chip ai-ic" title="Add documents from Knowledge" disabled={busy}
                  onClick={() => setDialog({ kind: "knowledge" })}><Svg d={P.book} /><span>From Knowledge</span></button>
          {(scopes.length > 1 || lockedScope) && (
            <label className="scope-select chip-select" title={lockedScope ? "A chat keeps the scope it started in" : undefined}>
              <span className="sr-only">Scope</span>
              <select value={scope ?? ""} disabled={lockedScope} onChange={(e) => setScope(e.target.value || null)}>
                {lockedScope && !scopes.some((s) => s.id === scope) && <option value={scope ?? ""}>{scopeName(scope)}</option>}
                {scopes.map((s) => <option key={s.id ?? "company"} value={s.id ?? ""}>{s.name}</option>)}
              </select>
            </label>
          )}
          <select value={mode} onChange={(e) => setMode(e.target.value as "general" | "heavy")} aria-label="Model">
            <option value="general">General</option>
            <option value="heavy">Heavy</option>
          </select>
          <span className="spacer" />
          {busy
            ? <button type="button" className="send stop" aria-label="Stop generating" title="Stop" onClick={() => abort.current?.abort()}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" /></svg></button>
            : <button className="send" aria-label="Send message" title="Send (Enter)" disabled={!text.trim()}><Svg d={P.send} /></button>}
        </div>
      </div>
      <input ref={fileInput} type="file" multiple hidden accept={ACCEPT}
             onChange={(e) => { if (e.target.files?.length) upload(e.target.files); e.target.value = ""; }} />
      <div className="composer-hint">✓ checked against company data | ~ cited, not proven | ? not supported</div>
    </form>
  );

  let middle: ReactNode;
  if (chatId) {
    const crumb = project && <><button type="button" className="link ai-crumb" onClick={() => go({ project: project.id })}>
      <Svg d={P.folder} />{project.name}</button><span className="sub">/</span></>;
    middle = <>
      {top(<div className="ai-title">{crumb}
        {chat && renaming?.id === chat.id && renaming.where === "top"
          ? <RenameInput value={chat.title} onDone={(v) => finishRename(chat, v)} />
          : <h2 data-rename-top title="Rename" onClick={() => chat && setRenaming({ id: chat.id, where: "top" })}>{chat?.title ?? "Chat"}</h2>}
      </div>, chat && dots(chat, "More for this chat"))}
      <div className="messages ai-msgs" ref={scroller}
           onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        <div className="thread">
          {opening && <p className="sub">Opening the chat…</p>}
          {turns.map((t, i) => (t.role === "user"
            ? <div key={i} className="bubble-user">
                {t.files.length > 0 && <span className="ai-msg-files">{t.files.map((f) => <span key={f.key}><Svg d={f.kb ? P.book : P.file} />{f.name}</span>)}</span>}
                {t.text}</div>
            : <Reply key={i} payload={t.payload} conversationId={chatId} messageId={t.messageId ?? t.payload.message_id} />))}
          {error && <div className="error" role="alert">{error}</div>}
        </div>
      </div>
      {composer(project ? `Reply. ${project.name}'s files and instructions are used.` : "Reply, or ask for a report...")}
    </>;
  } else if (projectId && project) {
    const inProject = (chats ?? []).filter((c) => c.project_id === project.id);
    middle = <>
      {top(<div className="ai-title"><h2><Svg d={P.folder} /> {project.name}</h2></div>,
        <button type="button" onClick={() => setDialog({ kind: "project", project })}>Edit project</button>)}
      <div className="messages ai-msgs" ref={scroller}>
        <div className="ai-project">
          <p className="sub">{project.description || "No description yet."}</p>
          <h3 className="ai-h">Chats in this project</h3>
          <ul className="ai-plist">
            {inProject.map((c) => (
              <li key={c.id}><button type="button" onClick={() => go({ chat: c.id })}><b>{c.title}</b><small>Last message {day(c.last_message_at)}</small></button>
                {dots(c, `More for ${c.title}`)}</li>
            ))}
            {inProject.length === 0 && <li className="sub ai-none">No chats yet. Ask something below and it is saved here.</li>}
          </ul>
          {busy || error ? <div className="thread">{turns.map((t, i) => (t.role === "user"
            ? <div key={i} className="bubble-user">{t.text}</div>
            : <Reply key={i} payload={t.payload} conversationId={null} />))}
            {error && <div className="error" role="alert">{error}</div>}</div> : null}
        </div>
      </div>
      {composer(`Start a chat in ${project.name}...`)}
    </>;
  } else {
    middle = <>
      {top(<div className="ai-title"><h2>{projectId ? "Project not found" : "New chat"}</h2></div>)}
      <div className="messages ai-msgs" ref={scroller}>
        {turns.length === 0 ? (
          <div className="ai-hello"><h2 className="display">The answer, with the context.</h2>
            <p className="lede">Answers use only company data you may open, and every statement is checked before it appears.
              Attach files or add documents from Knowledge to give more context.</p>
            <div className="ai-suggest">{examples.map((s) => <button type="button" key={s} onClick={() => send(undefined, s)}>{s}</button>)}</div>
            {loadError && <p className="error" role="alert">{loadError}</p>}
          </div>
        ) : (
          <div className="thread">{turns.map((t, i) => (t.role === "user"
            ? <div key={i} className="bubble-user">
                {t.files.length > 0 && <span className="ai-msg-files">{t.files.map((f) => <span key={f.key}><Svg d={f.kb ? P.book : P.file} />{f.name}</span>)}</span>}
                {t.text}</div>
            : <Reply key={i} payload={t.payload} conversationId={null} messageId={t.payload.message_id} />))}
            {error && <div className="error" role="alert">{error}</div>}</div>
        )}
      </div>
      {composer("Ask anything about your work, or ask for a report...")}
    </>;
  }

  const lastReply = [...turns].reverse().find((t) => t.role === "assistant") as { payload: Live } | undefined;
  const used = [...new Map(turns.flatMap((t) => (t.role === "user" ? t.files : [])).map((f) => [f.name, f])).values()];
  const sources = lastReply?.payload.evidence ?? [];

  return (
    <div className="assistant-page">
      <div ref={shell} className={`ai${ctx ? "" : " no-ctx"}${side ? "" : " no-side"}`} style={{ height }}>
        <nav className="ai-side" aria-label="Chats">
          <div className="ai-side-head"><h1 className="serif">Assistant</h1>
            <button type="button" className="icon-btn ai-hide" aria-label="Hide the chat list" onClick={() => setSide(false)}><Svg d={P.panel} /></button></div>
          <button type="button" className="new-chat" onClick={newChat}><Svg d={P.plus} /> New chat</button>
          <label className="ai-search"><Svg d={P.search} /><span className="sr-only">Search chats</span>
            <input type="search" placeholder="Search chats" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          <div className="ai-scroll">
            <div className="history-label ai-label">Projects
              <button type="button" className="link" title="New project" aria-label="New project"
                      onClick={() => setDialog({ kind: "project", project: null })}><Svg d={P.plus} /></button></div>
            <ul className="ai-list">
              {projects.map((p) => (
                <li key={p.id} className={`ai-row${projectId === p.id ? " on" : ""}`}>
                  <button type="button" className="ai-row-btn" onClick={() => go({ project: p.id })}>
                    <Svg d={P.folder} /><span>{p.name}</span><small>{p.chat_count}</small></button></li>
              ))}
              {projects.length === 0 && <li className="sub ai-none">Group chats and give them shared files and instructions.</li>}
            </ul>
            {pinned.length > 0 && <><div className="history-label ai-label">Pinned</div><ul className="ai-list">{pinned.map(row)}</ul></>}
            <div className="history-label ai-label">Recent</div>
            <ul className="ai-list">
              {recent.map(row)}
              {chats !== null && recent.length === 0 && <li className="sub ai-none">{needle ? "No chat matches." : "No chats yet."}</li>}
              {chats === null && !loadError && <li className="sub ai-none">Loading chats…</li>}
            </ul>
          </div>
        </nav>

        <section className={`ai-main${drop ? " drop-on" : ""}`} aria-label="Assistant"
                 onDragOver={(e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); setDrop(true); } }}
                 onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(false); }}
                 onDrop={onDrop}>
          {middle}
          <div className="sr-only" role="status" aria-atomic="true">
            {!busy && turns[turns.length - 1]?.role === "assistant" ? "Answer complete." : ""}</div>
        </section>

        <aside className="ai-ctx" aria-label="Context">
          <div className="ai-ctx-in">
            <div className="ai-ctx-head"><h2 className="serif section-title">{project && !chatId ? "Project knowledge" : "Context used"}</h2>
              <button type="button" className="icon-btn ai-ctx-x" aria-label="Close the context" onClick={() => setCtx(false)}><Svg d={P.x} /></button></div>
            <dl className="context-facts">
              <div><dt>Scope</dt><dd>{scopeName(scope)}</dd></div>
              <div><dt>Your access</dt><dd>{access}</dd></div>
            </dl>
            {project && (
              <section className="ai-card">
                <header><b><Svg d={P.folder} /> {project.name}</b>
                  <button type="button" className="link" onClick={() => setDialog({ kind: "project", project })}>Edit</button></header>
                <h4>Instructions</h4>
                <p className="ai-instr">{project.instructions || <span className="sub">None. Add how answers in this project should be written.</span>}</p>
                <h4>Files <span className="sub">{project.files.length}</span></h4>
                <ul className="ai-files">
                  {project.files.map((f) => (
                    <li key={f.id}><Svg d={P.file} /><span><b>{f.name}</b><small>{KIND[f.kind]}, {size(f.size_bytes)}</small></span>
                      <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} onClick={() => removeProjectFile(project, f)}><Svg d={P.x} /></button></li>
                  ))}
                  {project.files.length === 0 && <li className="sub">No files yet.</li>}
                </ul>
                <button type="button" onClick={() => projectFile.current?.click()}><Svg d={P.plus} /> Add files</button>
                <input ref={projectFile} type="file" multiple hidden accept={ACCEPT}
                       onChange={(e) => { if (e.target.files?.length) addProjectFiles(project, e.target.files); e.target.value = ""; }} />
                <h4>From Knowledge{project.hub_project ? `, ${project.hub_project.code}` : ""}</h4>
                {project.hub_project ? (
                  <>
                    <ul className="ai-files">
                      {project.library.map((d) => (
                        <li key={d.id}><Svg d={P.book} /><span><b>{d.title}</b>
                          <small>{d.original_file_name ? KIND[d.original_file_name.split(".").pop()?.toLowerCase() ?? ""] ?? "File" : "Text"}, v{d.current_version}, {d.classification}</small></span></li>
                      ))}
                      {project.library.length === 0 && <li className="sub">No documents for {project.hub_project.code} yet.</li>}
                    </ul>
                    <Link className="ai-more" to={`/knowledge#projects=${encodeURIComponent(project.hub_project.code)}`}>Add documents in Knowledge</Link>
                    <p className="ai-instr sub">{project.hub_project.code} {project.hub_project.name}: its tasks and statuses are also read live with every answer.</p>
                  </>
                ) : project.hub_project_id
                  ? <p className="ai-instr sub">The linked Work Hub project is no longer visible to you, so its documents are not used.</p>
                  : <p className="sub">Link a Work Hub project to use its Knowledge documents.{" "}
                      <button type="button" className="link" onClick={() => setDialog({ kind: "project", project })}>Link one</button></p>}
              </section>
            )}
            {chatId && chat && (
              <section className="ai-card"><header><b>In this chat</b></header>
                <ul className="ai-files">
                  {used.map((f) => <li key={f.key}><Svg d={f.kb ? P.book : P.file} /><span><b>{f.name}</b><small>{f.sub}</small></span></li>)}
                  {used.length === 0 && <li className="sub">No files attached. Use Attach or From Knowledge below the message box.</li>}
                </ul>
                {!project && <button type="button" onClick={() => setDialog({ kind: "move", chat })}><Svg d={P.folder} /> Add to a project</button>}
              </section>
            )}
            {chatId && <>
              <h4 className="ai-h">Sources in the last answer</h4>
              <ol className="timeline sources">
                {sources.map((s) => (
                  <li key={s.id}><span className="src-head"><strong>{s.title}</strong><span className="sub"> | {sourceKind(s)}</span></span>
                    <span className="sub">[{s.id}]{s.as_of ? ` | as of ${new Date(s.as_of).toLocaleString("de-DE")}` : ""}</span></li>
                ))}
                {sources.length === 0 && <li className="sub">None yet.</li>}
              </ol>
            </>}
            {!chatId && !project && <p className="sub">Sources appear here as the answer is checked. Only data you may open is used.</p>}
          </div>
        </aside>
      </div>

      {menu && (
        <div className="ai-menu" role="menu" style={{ top: Math.min(menu.y, window.innerHeight - 190), left: Math.max(8, menu.x - 190) }}
             onKeyDown={(e) => {
               const items = [...e.currentTarget.querySelectorAll("button")];
               const i = items.indexOf(document.activeElement as HTMLButtonElement);
               if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
               if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
               if (e.key === "Escape") { setMenu(null); menu.from.focus(); }
             }}>
          <button role="menuitem" autoFocus onClick={() => act("pin", menu.chat)}><Svg d={P.pin} />{menu.chat.pinned ? "Unpin" : "Pin"}</button>
          <button role="menuitem" onClick={() => act("rename", menu.chat)}><Svg d={P.pen} />Rename</button>
          <button role="menuitem" onClick={() => act("move", menu.chat)}><Svg d={P.folder} />{menu.chat.project_id ? "Change project" : "Add to project"}</button>
          <hr />
          <button role="menuitem" className="danger" onClick={() => act("delete", menu.chat)}><Svg d={P.trash} />Delete</button>
        </div>
      )}

      {dialog?.kind === "confirm" && <Confirm title={dialog.title} text={dialog.text} verb={dialog.verb} onYes={dialog.yes} onClose={() => setDialog(null)} />}
      {dialog?.kind === "move" && (
        <MoveTo chat={dialog.chat} projects={projects} onClose={() => setDialog(null)}
                onNewProject={() => setDialog({ kind: "project", project: null, moveChat: dialog.chat })}
                onMove={async (to) => {
                  const u = await patchChat(dialog.chat, { project_id: to });
                  setDialog(null);
                  if (u) toast(to ? `Moved to ${projectOf(to)?.name ?? "the project"}.` : "Removed from the project.");
                }} />
      )}
      {dialog?.kind === "project" && (
        <ProjectForm project={dialog.project} names={projects.map((p) => p.name)} onClose={() => setDialog(null)}
                     onDelete={() => dialog.project && deleteProject(dialog.project)}
                     onSaved={async (p) => {
                       const moving = dialog.moveChat;
                       setDialog(null);
                       if (moving) await patchChat(moving, { project_id: p.id });
                       else if (!dialog.project) go({ project: p.id });
                       await loadProjects().catch(() => undefined);
                       toast(dialog.project ? "Project saved." : `Project "${p.name}" created. Add files and start a chat.`);
                     }} />
      )}
      {dialog?.kind === "knowledge" && (
        <KnowledgePicker chosen={attach.filter((a) => a.kb).map((a) => a.id!)} onClose={() => setDialog(null)}
                         onAdd={(docs: KnowledgeDoc[]) => {
                           setAttach((a) => [...a.filter((x) => !x.kb), ...docs.slice(0, MAX_ATTACH).map((d) => ({
                             key: `kb-${d.id}`, id: d.id, kb: true, name: d.title, sub: `Knowledge, ${d.department_name}` }))]);
                           setDialog(null);
                           input.current?.focus();
                         }} />
      )}
      {note && <div className="flow-note" role="status">{note}</div>}
    </div>
  );
}

function usedOf(m: ChatMessage): Used[] {
  return [
    ...(m.files ?? []).map((f) => ({ key: f.id, name: f.name, sub: `${KIND[f.kind]}, ${size(f.size_bytes)}`, kb: false })),
    ...(m.payload.documents ?? []).map((d) => ({ key: d.id, name: d.title, sub: "Knowledge", kb: true })),
  ];
}

function RenameInput({ value, onDone }: { value: string; onDone: (v: string | null) => void }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = (ok: boolean) => { if (done.current) return; done.current = true; onDone(ok ? v : null); };
  return (
    <input className="ai-rename" aria-label="Chat name" value={v} maxLength={80} autoFocus
           onFocus={(e) => e.currentTarget.select()} onChange={(e) => setV(e.target.value)}
           onKeyDown={(e) => { if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); }}
           onBlur={() => finish(true)} />
  );
}
