import { useState } from "react";
import { DeptMark } from "../components/ui";
import { useMe } from "../hooks";
import Documents from "./panels/Documents";

/** Company knowledge, one department library at a time: only libraries this person may open are listed. */
export default function Knowledge() {
  const { me } = useMe();
  const libraries = me.workspaces.filter((w) => w.modules.includes("documents"));
  const [id, setId] = useState(libraries[0]?.department_id ?? "");
  const ws = libraries.find((w) => w.department_id === id);

  return (
    <div className="stack">
      <header className="page-intro">
        <h1 className="display">Knowledge, with its sources.</h1>
        <p className="lede">Policies, specifications and records for each department. Search finds the passage; the assistant cites it.</p>
      </header>
      {libraries.length === 0 ? (
        <div className="card empty">No department library is available to you.</div>
      ) : (
        <>
          <div className="seg wrap" role="tablist" aria-label="Department library">
            {libraries.map((w) => (
              <button key={w.department_id} role="tab" aria-selected={w.department_id === id}
                      className={w.department_id === id ? "active" : ""} onClick={() => setId(w.department_id)}>
                <DeptMark template={w.template} name={w.name} />{w.name}
              </button>
            ))}
          </div>
          {ws && <Documents key={ws.department_id} ws={ws} />}
        </>
      )}
    </div>
  );
}
