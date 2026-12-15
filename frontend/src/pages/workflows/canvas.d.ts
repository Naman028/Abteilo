export interface EditorDeps {
  api: { get: <T>(path: string) => Promise<T>; post: <T>(path: string, body?: unknown) => Promise<T>; put: <T>(path: string, body: unknown) => Promise<T> };
  userId: string;
  me: string;
  people: string[];
  channels: string[];
  projects: string[];
  flows: unknown[];
  customNodes: unknown[];
  navigate: (to: string) => void;
  sendMessage: (to: string, text: string) => Promise<void>;
  createTask: (task: { project: string; title: string; who: string; pri: string; due: string }) => Promise<string>;
}
/** Mounts the workflow editor into `page`; returns a function that removes its listeners and dialogs. */
export function mountEditor(page: HTMLElement, deps: EditorDeps): () => void;
