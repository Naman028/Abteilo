import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, api } from "../../api";
import type { AiProject, Conversation, HubLink, KnowledgeDoc } from "../../types";

/** The small dialog box of the mockup (`.hm` with `.hm-box.small` for confirmations and moves). */
function Box({ title, small, onClose, onSubmit, children, foot }: {
  title: string; small?: boolean; onClose: () => void; onSubmit: () => void; children: React.ReactNode; foot: React.ReactNode;
}) {
  return (
    <div className="hm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={`hm-box${small ? " small" : ""}`} role="dialog" aria-modal="true" aria-label={title} noValidate
            onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        <header><div><h2>{title}</h2></div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>&#x2715;</button></header>
        <div className="hm-body">{children}</div>
        <footer>{foot}</footer>
      </form>
    </div>
  );
}

export function Confirm({ title, text, verb, onYes, onClose }: {
  title: string; text: string; verb: string; onYes: () => Promise<void> | void; onClose: () => void;
}) {
  const yes = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => yes.current?.focus(), []);
  return (
    <Box title={title} small onClose={onClose} onSubmit={async () => { setBusy(true); await onYes(); }}
         foot={<><span className="spacer" /><button type="button" onClick={onClose}>Cancel</button>
           <button ref={yes} className="danger-btn" disabled={busy}>{verb}</button></>}>
      <p className="wide">{text}</p>
    </Box>
  );
}

export function MoveTo({ chat, projects, onMove, onNewProject, onClose }: {
  chat: Conversation; projects: AiProject[]; onMove: (projectId: string | null) => void;
  onNewProject: () => void; onClose: () => void;
}) {
  const [to, setTo] = useState(chat.project_id ?? "");
  return (
    <Box title={chat.project_id ? "Change project" : "Add to project"} small onClose={onClose} onSubmit={() => onMove(to || null)}
         foot={<><button type="button" className="link" onClick={onNewProject}>New project</button><span className="spacer" />
           <button type="button" onClick={onClose}>Cancel</button><button className="primary">Move</button></>}>
      <label className="hm-f wide"><span>Project</span>
        <select value={to} onChange={(e) => setTo(e.target.value)} autoFocus>
          <option value="">No project</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <small className="sub">The chat then uses that project's instructions, files and Work Hub project.</small>
      </label>
    </Box>
  );
}

export function ProjectForm({ project, names, onSaved, onDelete, onClose }: {
  project: AiProject | null; names: string[]; onSaved: (p: AiProject) => void; onDelete: () => void; onClose: () => void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [instructions, setInstructions] = useState(project?.instructions ?? "");
  const [hub, setHub] = useState(project?.hub_project_id ?? "");
  const [hubs, setHubs] = useState<HubLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.focus();
    api.get<HubLink[]>("/api/assistant/hub-projects").then(setHubs, () => setHubs([]));
  }, []);
  // A linked project the person can no longer see stays selected until they change it.
  const lost = project?.hub_project_id && !project.hub_project;

  const save = async () => {
    const n = name.trim();
    if (n.length < 2) { setError("Give the project a name."); return nameRef.current?.focus(); }
    if (names.some((x) => x.toLowerCase() === n.toLowerCase() && x !== project?.name)) {
      setError("A project with this name exists."); return nameRef.current?.focus();
    }
    setBusy(true);
    setError(null);
    const body = { name: n, description: description.trim(), instructions: instructions.trim(), hub_project_id: hub || null };
    try {
      onSaved(project ? await api.put<AiProject>(`/api/assistant/projects/${project.id}`, body)
                      : await api.post<AiProject>("/api/assistant/projects", body));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The project could not be saved.");
      setBusy(false);
    }
  };

  return (
    <Box title={project ? "Edit project" : "New project"} onClose={onClose} onSubmit={save}
         foot={<>{project && <button type="button" className="danger-link" onClick={onDelete}>Delete project</button>}
           <span className="spacer" /><button type="button" onClick={onClose}>Cancel</button>
           <button className="primary" disabled={busy}>{project ? "Save" : "Create project"}</button></>}>
      <label className="hm-f wide"><span>Name</span>
        <input ref={nameRef} value={name} maxLength={60} required onChange={(e) => setName(e.target.value)} /></label>
      <label className="hm-f wide"><span>What is it for?</span>
        <input value={description} maxLength={160} placeholder="One line, shown on the project page"
               onChange={(e) => setDescription(e.target.value)} /></label>
      <label className="hm-f wide"><span>Instructions</span>
        <textarea rows={4} maxLength={2000} value={instructions} onChange={(e) => setInstructions(e.target.value)}
                  placeholder="How answers in this project should be written, what to focus on" />
        <small className="sub">Used in every chat of this project.</small></label>
      <label className="hm-f wide"><span>Work Hub project</span>
        <select value={hub} onChange={(e) => setHub(e.target.value)} disabled={hubs === null}>
          <option value="">None</option>
          {lost && <option value={project!.hub_project_id!}>A project you can no longer see</option>}
          {(hubs ?? []).map((h) => <option key={h.id} value={h.id}>{h.code} {h.name}</option>)}
        </select>
        <small className="sub">Its tasks and statuses are read live as context for these chats.</small></label>
      {error && <small className="field-error wide" role="alert">{error}</small>}
    </Box>
  );
}

export function KnowledgePicker({ chosen, onAdd, onClose }: {
  chosen: string[]; onAdd: (docs: KnowledgeDoc[]) => void; onClose: () => void;
}) {
  const [docs, setDocs] = useState<KnowledgeDoc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set(chosen));
  useEffect(() => {
    api.get<KnowledgeDoc[]>("/api/assistant/knowledge").then(setDocs, (e) => {
      setDocs([]);
      setError(e instanceof ApiError ? e.message : "Knowledge could not be loaded.");
    });
  }, []);
  // Project libraries first (by Work Hub project), then the department libraries.
  const groupOf = (d: KnowledgeDoc) => (d.project_code ? `${d.project_code} ${d.project_name ?? ""}`.trim() : d.department_name);
  const groups = [...new Set((docs ?? []).map(groupOf))];
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Box title="Add from Knowledge" onClose={onClose} onSubmit={() => onAdd((docs ?? []).filter((d) => picked.has(d.id)))}
         foot={<><Link to="/knowledge#projects" className="ai-more">Open Knowledge</Link><span className="spacer" />
           <button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={docs === null}>Add to message</button></>}>
      <div className="wide ai-kb">
        {docs === null && <p className="sub">Loading documents…</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {docs !== null && !error && groups.length === 0 && <p className="sub">No documents you may read yet. Add them in Knowledge.</p>}
        {groups.map((g) => (
          <fieldset key={g}>
            <legend>{g}</legend>
            {docs!.filter((d) => groupOf(d) === g).map((d) => (
              <label key={d.id} className="hm-more">
                <input type="checkbox" checked={picked.has(d.id)} onChange={() => toggle(d.id)} />{" "}
                <span><b>{d.title}</b> <small className="sub">v{d.current_version}, {d.classification}</small></span>
              </label>
            ))}
          </fieldset>
        ))}
      </div>
    </Box>
  );
}
