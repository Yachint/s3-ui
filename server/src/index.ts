import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { loadConfig } from "./config.js";
import { R2Client } from "./r2.js";
import { buildAuthRoutes } from "./auth.js";
import { buildApiRoutes } from "./api.js";
import { buildAutomaticUploadRoutes, buildUploadRoutes } from "./upload.js";
import { SearchIndex } from "./searchIndex.js";
import { buildDiscoveryRoutes } from "./discovery.js";
import { HistoryStore } from "./history.js";

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`[config] fatal: ${(err as Error).message}`);
  process.exit(1);
}

const r2 = new R2Client(config);
const searchIndex = new SearchIndex(r2);
let history: HistoryStore;
try {
  history = new HistoryStore(config.historyDbPath);
} catch (err) {
  console.error(`[history] fatal: ${(err as Error).message}`);
  process.exit(1);
}

const app = new Hono();

// Minimal request logger: method, path, status, duration.
app.use("*", async (c, next) => {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  console.log(`${c.req.method} ${c.req.path} ${c.res.status} ${ms}ms`);
});

app.get("/healthz", (c) => c.text("ok"));
app.route("/", buildDiscoveryRoutes(config));

// Order matters: Hono's router matches mounted sub-app prefixes in
// registration order, and a broader prefix registered first will swallow
// every request under it (via that sub-app's own catch-all middleware)
// before a more specific prefix registered later ever gets a chance. So the
// more specific "/api/auth" and "/api/objects" mounts must be registered
// before the broader "/api" mount.
app.route("/api/auth", buildAuthRoutes(config));
app.route("/api/uploads", buildAutomaticUploadRoutes(config, r2, searchIndex, history));
app.route("/api/objects", buildUploadRoutes(config, r2, searchIndex, history));
app.route("/api", buildApiRoutes(config, r2, searchIndex, history));

// No CORS headers anywhere by design — the SPA is same-origin and the
// upload API is consumed server-side/CLI, never from a browser origin.

app.notFound((c) => {
  if (c.req.path.startsWith("/api")) {
    return c.json({ error: "not found" }, 404);
  }
  return c.text("not found", 404);
});

// B3: static serving mounts here
// Serve the built SPA. STATIC_DIR is relative to the process CWD:
// - Docker image: public/ sits next to server.js (default "./public")
// - Local prod check: STATIC_DIR=web/dist node server/dist/server.js (repo root)
// If the directory doesn't exist (tsx dev — Vite serves the SPA on :5173),
// static serving is skipped entirely.
const staticRoot = process.env.STATIC_DIR || "./public";
if (existsSync(staticRoot)) {
  // Cache policy must be set *before* serveStatic builds its response
  // (its onFound hook fires after the Response object is created, too late
  // to add headers). Vite emits content-hashed files under /assets/ — cache
  // those forever; everything else (index.html included) is no-cache so
  // deploys take effect immediately. API responses never reach this
  // middleware: the /api sub-apps registered above terminate their chains.
  app.use("*", async (c, next) => {
    if (!c.req.path.startsWith("/api")) {
      c.header(
        "Cache-Control",
        c.req.path.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache"
      );
      if (!c.req.path.startsWith("/assets/")) {
        c.header("Link", '</llms.txt>; rel="service-desc"; type="text/plain", </openapi.json>; rel="service-desc"; type="application/vnd.oai.openapi+json"');
      }
    }
    await next();
  });
  app.use("*", serveStatic({ root: staticRoot }));

  // SPA fallback: any unmatched GET that isn't /api/* or /healthz gets
  // index.html so client-side routes (/login, /b/*, /view/*) deep-link.
  // (/healthz never reaches here — its handler is registered above.)
  const indexHtml = readFileSync(join(staticRoot, "index.html"), "utf8");
  app.get("*", (c) => {
    const path = c.req.path;
    if (path === "/api" || path.startsWith("/api/")) {
      return c.json({ error: "not found" }, 404);
    }
    // A missing hashed asset must be a real 404, never the index.html
    // fallback: the cache middleware above already stamped this request
    // immutable, and a 200 HTML body under /assets/ would be cached for a
    // year in place of JS/CSS. Overwrite the header before responding so
    // immutable only ever accompanies an actually-found asset.
    if (path.startsWith("/assets/")) {
      c.header("Cache-Control", "no-cache");
      return c.text("not found", 404);
    }
    return c.html(indexHtml);
  });
} else {
  console.log(
    `[static] "${staticRoot}" not found — static serving disabled (dev mode; Vite serves the SPA)`
  );
}

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Server running at http://localhost:${info.port}`);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received, shutting down`);
  searchIndex.dispose();
  server.close((err) => {
    try {
      history.close();
    } catch (closeErr) {
      console.error("[history] shutdown failed", closeErr);
      process.exitCode = 1;
    }
    if (err) {
      console.error("[server] shutdown failed", err);
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
