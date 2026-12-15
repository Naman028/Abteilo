import { useCallback, useEffect, useState } from "react";
import { DeptMark } from "../components/ui";
import { useMe } from "../hooks";
import ProjectLibraries from "./knowledge/ProjectLibraries";
import Documents from "./panels/Documents";

/** The Projects tab is addressed as #projects or #projects=CODE, so the Assistant and Work Hub can link to a library. */
const fromHash = () => {
  const m = location.hash.match(/^#projects(?:=([^&]+))?/);
  return m ? decodeURIComponent(m[1] ?? "") : null;
};

/** Company knowledge: one department library at a time (only libraries this person may open are listed), and a
 *  library per Work Hub project. */
export default function Knowledge() {
  const { me } = useMe();
  const libraries = me.workspaces.filter((w) => w.modules.includes("documents"));
  const [id, setId] = useState(libraries[0]?.department_id ?? "");
  const [project, setProject] = useState<string | null>(fromHash);
  const ws = libraries.find((w) => w.department_id === id);

  useEffect(() => {
    const onHash = () => setProject(fromHash());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  const showProject = useCallback((code: string) => {
    setProject(code);
    history.replaceState(null, "", `#projects${code ? `=${encodeURIComponent(code)}` : ""}`);
  }, []);
  const showDepartment = (dept: string) => {
    setId(dept);
    setProject(null);
    history.replaceState(null, "", location.pathname + location.search);
  };

  return (
    <div className="stack">
      <header className="page-intro">
        <h1 className="display">Knowledge, with its sources.</h1>
        <p className="lede">Policies, specifications and records for each department. Search finds the passage; the assistant cites it.</p>
      </header>
      <div className="seg wrap" role="tablist" aria-label="Department library">
        {libraries.map((w) => {
          const on = project === null && w.department_id === id;
          return (
            <button key={w.department_id} role="tab" aria-selected={on} className={on ? "active" : ""} onClick={() => showDepartment(w.department_id)}>
              <DeptMark template={w.template} name={w.name} />{w.name}
            </button>
          );
        })}
        <button role="tab" aria-selected={project !== null} className={project !== null ? "active" : ""} onClick={() => showProject(project ?? "")}>
          <span className="dept-mark" aria-hidden="true">PR</span>Projects
        </button>
      </div>
      {project !== null ? <ProjectLibraries code={project} onCode={showProject} />
        : libraries.length === 0 ? <div className="card empty">No department library is available to you. Project libraries are under Projects.</div>
        : ws && <Documents key={ws.department_id} ws={ws} />}
    </div>
  );
}
