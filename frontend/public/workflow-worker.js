// Runs one Code or custom node of the workflow editor. The server sends this file with a policy that allows
// evaluating code but reaching nothing (no fetch, no imports), so the code only sees the items it is given.
self.onmessage = async (e) => {
  const { code, items, params } = e.data;
  const logs = [];
  const console = { log: (...a) => logs.push(a.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(" ")) };
  try {
    const fn = new Function("items", "params", "console", '"use strict";\n' + code);
    const out = await fn(items, params, console);
    self.postMessage({ ok: true, out: JSON.parse(JSON.stringify(out ?? [])), logs });
  } catch (err) {
    self.postMessage({ ok: false, error: String((err && err.message) || err), logs });
  }
};
