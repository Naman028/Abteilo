// Knowledge, Projects tab: a document library per Work Hub project. Assistant projects linked to a Work Hub project
// read its library. Archived documents are kept, never deleted, as in the department libraries.
import { DragEvent, FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, api, day } from "../../api";
import { useLoad } from "../../hooks";
import type { DocumentContent, DocumentView, ProjectLibrary } from "../../types";

const VIS: Record<string, string> = {
  project: "Project members", department: "Department members",
  company: "Company: every employee", confidential: "Confidential: department leads",
};
const KIND: Record<string, string> = { pdf: "PDF", docx: "Word", md: "Markdown", txt: "Text", csv: "CSV", xlsx: "Excel" };
const ext = (n: string) => (n.includes(".") ? n.split(".").pop() ?? "" : "").toLowerCase();
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const kindOf = (d: DocumentView) => (d.original_file_name ? KIND[ext(d.original_file_name)] ?? "File" : "Text");
const limit = (n: string) => (["txt", "md", "csv"].includes(ext(n)) ? 1048576 : 10485760);
const problem = (f: File) =>
  !KIND[ext(f.name)] ? `${ext(f.name).toUpperCase() || "This type"} is not accepted. Use ${Object.keys(KIND).join(", ").toUpperCase()}.`
    : f.size > limit(f.name) ? `Too large: the limit for this type is ${size(limit(f.name))}.`
    : !f.size ? "The file is empty." : "";
const ACCEPT = ".txt,.md,.csv,.pdf,.docx,.xlsx";
const upload = (path: string, fields: Record<string, string>, f: File) => {
  const form = new FormData();
  Object.entries(fields).forEach(([k, v]) => form.append(k, v));
  form.append("file", f);
  return api.upload<DocumentView>(path, form);
};

export default function ProjectLibraries({ code, onCode }: { code: string; onCode: (code: string) => void }) {
  const libs = useLoad<ProjectLibrary[]>("/api/knowledge/projects");
  const list = libs.data ?? [];
  const lib = list.find((x) => x.code === code) ?? list[0];

  useEffect(() => { if (lib && lib.code !== code) onCode(lib.code); }, [lib, code, onCode]);

  if (libs.error) return <div className="card error">{libs.error}</div>;
  if (!libs.data) return <div className="card sub">Loading project libraries…</div>;
  return (
    <div className="kp">
      <nav className="card kp-list" aria-label="Project libraries">
        <h2>Projects</h2>
        <p className="sub">Every Work Hub project has its own library.</p>
        <ul>
          {list.map((x) => (
            <li key={x.id}>
              <button type="button" className={x.id === lib?.id ? "on" : ""} aria-current={x.id === lib?.id} onClick={() => onCode(x.code)}>
                <span className="pj-key">{x.code}</span>
                <span><b>{x.name}</b><small>{x.document_count} document{x.document_count === 1 ? "" : "s"}</small></span>
              </button>
            </li>
          ))}
        </ul>
        <Link className="sub" to="/work#projects">Create a project in Work Hub</Link>
      </nav>
      {lib ? <Library key={lib.id} lib={lib} onChanged={libs.reload} />
        : <div className="card kp-main"><p className="sub">No Work Hub projects yet. <Link to="/work#projects">Create one</Link>.</p></div>}
    </div>
  );
}

function Library({ lib, onChanged }: { lib: ProjectLibrary; onChanged: () => void }) {
  const [archived, setArchived] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState<DocumentView[] | null>(null);
  const [gone, setGone] = useState<DocumentView[]>([]);
  const [open, setOpen] = useState<DocumentContent | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const verFor = useRef<string>("");
  const verInput = useRef<HTMLInputElement>(null);
  const noteTimer = useRef<number | undefined>(undefined);

  const toast = (t: string) => {
    setNote(t);
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), 2800);
  };
  const load = async () => {
    try {
      const [a, b] = await Promise.all([
        api.get<DocumentView[]>(`/api/knowledge/projects/${lib.id}/documents`),
        api.get<DocumentView[]>(`/api/knowledge/projects/${lib.id}/documents?archived=true`),
      ]);
      setActive(a); setGone(b); setFailed(null);
    } catch (e) { setFailed(e instanceof ApiError ? e.message : "The library could not be loaded."); }
  };
  useEffect(() => { load(); }, [lib.id]);
  const refresh = async () => { await load(); onChanged(); };
  const view = async (id: string) => {
    try { setOpen(await api.get<DocumentContent>(`/api/documents/${id}`)); }
    catch (e) { toast(e instanceof ApiError ? e.message : "The document could not be opened."); }
  };
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try { await fn(); await refresh(); toast(done); }
    catch (e) { toast(e instanceof ApiError ? e.message : "That did not work. Try again."); }
  };
  const newVersion = async (f: File | undefined) => {
    const d = (active ?? []).find((x) => x.id === verFor.current);
    if (!f || !d) return;
    if (problem(f)) return toast(problem(f));
    try {
      const form = new FormData();
      form.append("file", f);
      const next = await api.upload<DocumentView>(`/api/documents/${d.id}/versions`, form);
      await refresh();
      await view(d.id);
      toast(`"${d.title}" is now version ${next.current_version}. Earlier versions stay in its history.`);
    } catch (e) { toast(e instanceof ApiError ? e.message : "The new version could not be added."); }
  };

  const rows = (archived ? gone : active ?? []).filter((d) => !q || d.title.toLowerCase().includes(q.toLowerCase()));
  const links = lib.assistant_projects;
  return (
    <div className="kp-main">
      <section className="card">
        <header className="kp-head"><div>
          <h2>{lib.code} {lib.name}</h2>
          <p className="sub">
            {lib.lead_name ? `Lead: ${lib.lead_name}. ` : ""}
            {links.length ? <>Used by the Assistant in {links.map((a, i) => (
              <span key={a.id}>{i ? ", " : ""}<Link to={`/assistant?project=${a.id}`}>{a.name}</Link></span>))}.</>
              : <>No Assistant project uses these yet. <Link to="/assistant">Link one in the Assistant</Link>.</>}
          </p>
        </div></header>
        <div className="row kp-tools">
          <input type="search" placeholder="Filter documents" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter documents" />
          <label className="hm-more"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Archived ({gone.length})</label>
        </div>
        {failed && <p className="error">{failed}</p>}
        <div className="table-wrap"><table>
          <thead><tr><th>Title</th><th>Type</th><th>Visibility</th><th>Version</th><th>Updated</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id} className={d.id === open?.id ? "on" : ""}>
                <td><button type="button" className="row-select" onClick={() => view(d.id)}>{d.title}</button><span className="sub"> {size(d.size_bytes ?? 0)}</span></td>
                <td>{kindOf(d)}</td>
                <td><span className="badge department">{(VIS[d.classification] ?? d.classification).split(":")[0]}</span></td>
                <td>v{d.current_version}</td>
                <td>{day(d.updated_at)}</td>
                <td className="kp-acts">{lib.can_write && (d.status === "archived"
                  ? <button type="button" onClick={() => act(() => api.post(`/api/documents/${d.id}/restore`), `"${d.title}" restored.`)}>Restore</button>
                  : <>
                      <button type="button" data-ver onClick={() => { verFor.current = d.id; verInput.current?.click(); }}>New version</button>
                      <button type="button" onClick={() => act(async () => { await api.post(`/api/documents/${d.id}/archive`); if (open?.id === d.id) setOpen(null); },
                        `"${d.title}" archived. The Assistant no longer uses it.`)}>Archive</button>
                    </>)}</td>
              </tr>
            ))}
            {active && rows.length === 0 && (
              <tr><td colSpan={6} className="sub">{archived ? "Nothing archived." : q ? "No document matches." : lib.can_write ? "No documents yet. Add the first one below." : "No documents you can read yet."}</td></tr>
            )}
          </tbody>
        </table></div>
        <input ref={verInput} type="file" hidden accept={ACCEPT} onChange={(e) => { newVersion(e.target.files?.[0]); e.target.value = ""; }} />
      </section>
      {open && (
        <section className="card kp-view">
          <header className="kp-head"><div>
            <h2>{open.title}</h2>
            <p className="sub">{kindOf(open)}, v{open.current_version}, {VIS[open.classification] ?? open.classification}, updated {day(open.updated_at)}
              {open.original_file_name && <> | <a href={`/api/documents/${open.id}/original`} download>Download original</a></>}</p>
          </div><button type="button" className="icon-btn" onClick={() => setOpen(null)} aria-label="Close">&#x2715;</button></header>
          <p className="kp-text">{open.content}</p>
        </section>
      )}
      {lib.can_write
        ? <AddDocument lib={lib} onAdded={async (d) => { await refresh(); setArchived(false); await view(d.id); toast(`"${d.title}" added to ${lib.code}. The Assistant can use it now.`); }} />
        : <section className="card"><p className="sub">You can read this library. Adding documents needs document rights in {lib.department_name}.</p></section>}
      {note && <div className="flow-note" role="status">{note}</div>}
    </div>
  );
}

function AddDocument({ lib, onAdded }: { lib: ProjectLibrary; onAdded: (d: DocumentView) => void }) {
  const [title, setTitle] = useState("");
  const [vis, setVis] = useState("project");
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState("");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);

  const pick = (f: File | undefined) => { setFile(f ?? null); setErr(f ? problem(f) : ""); };
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files[0]); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return setErr("Choose a file to add.");
    if (problem(file)) return setErr(problem(file));
    setBusy(true);
    try {
      const d = await upload(`/api/knowledge/projects/${lib.id}/documents`, { title: title.trim(), classification: vis }, file);
      setTitle(""); setFile(null); setErr("");
      onAdded(d);
    } catch (x) { setErr(x instanceof ApiError ? x.message : "The document could not be added."); }
    finally { setBusy(false); }
  };
  return (
    <section className="card">
      <form className="form kp-up" noValidate onSubmit={submit}>
        <h3>Add a document to {lib.code}</h3>
        <p className="sub">Text, Markdown and CSV up to 1 MB; PDF, Word and Excel up to 10 MB. Their text is used for search and by the Assistant.</p>
        <label>Title<input name="title" maxLength={120} placeholder="Taken from the file name if empty" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>Who can read it<select name="vis" value={vis} onChange={(e) => setVis(e.target.value)}>
          {Object.entries(VIS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></label>
        <label className={`kp-drop${file ? " has" : ""}${over ? " over" : ""}`}
               onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
          <input type="file" name="file" accept={ACCEPT} className="drop-input" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          <span>{file ? <><b>{file.name}</b> {KIND[ext(file.name)] ?? "File"}, {size(file.size)} <u>Change</u></>
            : <><b>Drop a file here</b> or <u>browse your computer</u></>}</span>
        </label>
        {err && <p className="field-error">{err}</p>}
        <div className="row"><span className="spacer" /><button className="primary" disabled={busy}>{busy ? "Adding…" : "Add document"}</button></div>
      </form>
    </section>
  );
}
