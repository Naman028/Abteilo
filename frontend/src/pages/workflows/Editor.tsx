// Workflows: the n8n-style editor of the mockup (workflows.html, canvas.js), mounted on real data. Workflows,
// versions, runs and custom nodes are saved on the server; Send message posts in Messages and Create Work Hub task
// adds a task, both with your own permissions.
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, api } from "../../api";
import { useMe } from "../../hooks";
import { mountEditor } from "./canvas.js";

type Person = { user_id: string; name: string };
type Chat = { id: string; kind: "dm" | "group" | "channel"; title: string; team: string | null; project_code: string | null };
type Library = { flows: unknown[]; custom_nodes: unknown[] };
type HubProject = { id: string; code: string };

const slug = (s: string) => s.toLowerCase().replace(/&/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** "#engineering" for a department's General channel, "#a17" for a project's channel. */
const channelLabel = (c: Chat) => "#" + (c.project_code ? c.project_code.toLowerCase() : slug(c.team ?? c.title));

export default function WorkflowEditor() {
  const { me } = useMe();
  const navigate = useNavigate();
  const page = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let unmount: (() => void) | undefined, live = true;
    (async () => {
      try {
        const [library, chats, hub] = await Promise.all([
          api.get<Library>("/api/automations"),
          api.get<{ chats: Chat[]; people: Person[] }>("/api/messages/chats"),
          // People without Work Hub access get no projects; the task node then says so.
          api.get<{ projects: HubProject[] }>("/api/engineering/hub").catch(() => ({ projects: [] as HubProject[] })),
        ]);
        if (!live || !page.current) return;
        const channels = new Map(chats.chats.filter((c) => c.kind === "channel").map((c) => [channelLabel(c), c.id]));
        const people = new Map(chats.people.map((p) => [p.name, p.user_id]));
        const projects = new Map(hub.projects.map((p) => [p.code, p.id]));
        unmount = mountEditor(page.current, {
          api, userId: me.user_id, me: me.display_name, navigate,
          people: [...people.keys()], channels: [...channels.keys()].sort(), projects: [...projects.keys()].sort(),
          flows: library.flows, customNodes: library.custom_nodes,
          async sendMessage(to, text) {
            let chatId = channels.get(to);
            if (!chatId) {
              const userId = people.get(to);
              if (!userId) throw new Error(`There is no channel or person called ${to}.`);
              chatId = (await api.post<{ id: string }>("/api/messages/direct", { user_id: userId })).id;
            }
            const form = new FormData();
            form.append("body", text.slice(0, 4000));
            await api.upload(`/api/messages/chats/${chatId}/messages`, form);
          },
          async createTask(t) {
            const projectId = projects.get(t.project);
            if (!projectId) throw new Error(`You cannot add tasks to ${t.project}, or it does not exist.`);
            const assignee = t.who ? people.get(t.who) : undefined;
            if (t.who && !assignee) throw new Error(`${t.who} is not a member of this company.`);
            const task = await api.post<{ key: string }>(`/api/engineering/projects/${projectId}/tasks`, {
              title: t.title.slice(0, 200), priority: t.pri.toLowerCase(), assignee_id: assignee ?? null, due_date: t.due,
            });
            return task.key;
          },
        });
      } catch (e) {
        if (live) setError(e instanceof ApiError ? e.message : "The workflow editor could not load. Reload the page.");
      }
    })();
    return () => { live = false; unmount?.(); };
  }, [me.user_id, me.display_name, navigate]);

  return error ? <div className="page"><p className="error" role="alert">{error}</p></div> : <div className="page wf-page" ref={page} />;
}
