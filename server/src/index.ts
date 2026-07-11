import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { loadConfig } from "./config.js";
import { R2Client } from "./r2.js";
import { buildAuthRoutes } from "./auth.js";
import { buildApiRoutes } from "./api.js";
import { buildUploadRoutes } from "./upload.js";

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`[config] fatal: ${(err as Error).message}`);
  process.exit(1);
}

const r2 = new R2Client(config);

const app = new Hono();

// Minimal request logger: method, path, status, duration.
app.use("*", async (c, next) => {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  console.log(`${c.req.method} ${c.req.path} ${c.res.status} ${ms}ms`);
});

app.get("/healthz", (c) => c.text("ok"));

// Order matters: Hono's router matches mounted sub-app prefixes in
// registration order, and a broader prefix registered first will swallow
// every request under it (via that sub-app's own catch-all middleware)
// before a more specific prefix registered later ever gets a chance. So the
// more specific "/api/auth" and "/api/objects" mounts must be registered
// before the broader "/api" mount.
app.route("/api/auth", buildAuthRoutes(config));
app.route("/api/objects", buildUploadRoutes(config, r2));
app.route("/api", buildApiRoutes(config, r2));

// No CORS headers anywhere by design — the SPA is same-origin and the
// upload API is consumed server-side/CLI, never from a browser origin.

app.notFound((c) => {
  if (c.req.path.startsWith("/api")) {
    return c.json({ error: "not found" }, 404);
  }
  return c.text("not found", 404);
});

// B3: static serving mounts here

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Server running at http://localhost:${info.port}`);
});
