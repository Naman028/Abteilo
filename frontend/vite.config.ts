import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// The workflow editor's Code worker gets the same no-network policy as in production (backend main.WORKER_CSP),
// so code that works here never depends on reaching the network.
const workerPolicy: Plugin = {
  name: "workflow-worker-policy",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url?.split("?")[0] === "/workflow-worker.js") {
        res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self' 'unsafe-eval'");
      }
      next();
    });
  },
};

// In development the API runs on :8000; in production FastAPI serves the built files itself.
export default defineConfig({
  plugins: [react(), workerPolicy],
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8000" } },
  build: { outDir: "dist", sourcemap: false },
});
