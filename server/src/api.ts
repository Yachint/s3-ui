import { Hono } from "hono";
import type { Context } from "hono";
import type { Config } from "./config.js";
import { R2Client, R2Error, guessContentType } from "./r2.js";
import { requireSession } from "./auth.js";
import type { SearchIndex } from "./searchIndex.js";
import type { HistoryRepository } from "./history.js";

// The ".." checks below are live for QUERY-PARAM inputs (list ?prefix=,
// presign ?key=), which reach us verbatim. For PATH-derived keys (the
// /api/raw/* route) they're effectively dead: WHATWG URL normalization
// collapses ".." segments (including %2e%2e) before routing, so ".." never
// reaches the handler via a path.
function isValidPrefix(prefix: string): boolean {
  if (prefix.startsWith("/")) return false;
  if (prefix.includes("..")) return false;
  return true;
}

function isValidKey(key: string): boolean {
  if (!key) return false;
  if (key.startsWith("/")) return false;
  if (key.includes("..")) return false;
  return true;
}

function handleR2Error(c: Context, err: unknown) {
  if (err instanceof R2Error) {
    console.error(`[api] r2 upstream error status=${err.status} body=${err.message}`);
    return c.json(
      { error: "r2 request failed", status: err.status },
      502
    );
  }
  console.error("[api] unexpected error", err);
  return c.json({ error: "internal error" }, 500);
}

const MAX_RAW_BYTES = 2 * 1024 * 1024; // 2MB

export function buildApiRoutes(config: Config, r2: R2Client, searchIndex: SearchIndex, history: HistoryRepository): Hono {
  const app = new Hono();

  app.use("*", requireSession(config));

  app.get("/history", (c) => {
    const rawLimit = c.req.query("limit");
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return c.json({ error: "limit must be an integer between 1 and 100" }, 400);
    }

    const rawCursor = c.req.query("cursor");
    let beforeId: number | undefined;
    if (rawCursor !== undefined) {
      if (!/^[1-9]\d*$/.test(rawCursor)) {
        return c.json({ error: "invalid cursor" }, 400);
      }
      beforeId = Number(rawCursor);
      if (!Number.isSafeInteger(beforeId)) {
        return c.json({ error: "invalid cursor" }, 400);
      }
    }

    try {
      const page = history.list(limit, beforeId);
      return c.json({
        events: page.events.map(({ id: _id, requestedKey: _requestedKey, ...event }) => ({
          ...event,
          viewUrl: `${config.publicBaseUrl}/view/${event.key.split("/").map(encodeURIComponent).join("/")}`,
        })),
        cursor: page.cursor,
      });
    } catch (err) {
      console.error("[history] database read failed", err);
      return c.json({ error: "history unavailable" }, 500);
    }
  });

  app.get("/search", async (c) => {
    const query = (c.req.query("q") ?? "").trim();
    if (query.length < 1 || query.length > 200) {
      return c.json({ error: "query must be between 1 and 200 characters" }, 400);
    }

    const rawLimit = c.req.query("limit");
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return c.json({ error: "limit must be an integer between 1 and 100" }, 400);
    }

    try {
      await searchIndex.ensureReady();
      const result = await searchIndex.search(query, limit);
      return c.json({ query, ...result });
    } catch (err) {
      console.error("[search] index unavailable", err);
      return c.json({ error: "search index unavailable" }, 502);
    }
  });

  app.get("/list", async (c) => {
    const prefix = c.req.query("prefix") ?? "";
    const cursor = c.req.query("cursor") || undefined;
    if (!isValidPrefix(prefix)) {
      return c.json({ error: "invalid prefix" }, 400);
    }
    try {
      const result = await r2.list(prefix, cursor);
      return c.json(result);
    } catch (err) {
      return handleR2Error(c, err);
    }
  });

  app.get("/presign", async (c) => {
    const key = c.req.query("key") ?? "";
    const dispositionParam = c.req.query("disposition");
    const disposition = dispositionParam === "attachment" ? "attachment" : "inline";
    if (!isValidKey(key)) {
      return c.json({ error: "invalid key" }, 400);
    }
    try {
      const contentType = guessContentType(key);
      const expiresSeconds = 300;
      const url = await r2.presign(key, { disposition, contentType, expires: expiresSeconds });
      const expiresAt = new Date(Date.now() + expiresSeconds * 1000).toISOString();
      return c.json({ url, expiresAt });
    } catch (err) {
      return handleR2Error(c, err);
    }
  });

  app.get("/raw/:path{.+}", async (c) => {
    const wildcard = c.req.param("path") ?? "";
    const key = wildcard
      .split("/")
      .map((segment) => {
        try {
          return decodeURIComponent(segment);
        } catch {
          return segment;
        }
      })
      .join("/");
    if (!isValidKey(key)) {
      return c.json({ error: "invalid key" }, 400);
    }
    try {
      const head = await r2.head(key);
      if (!head.exists) {
        return c.json({ error: "not found" }, 404);
      }
      if (head.size !== null && head.size > MAX_RAW_BYTES) {
        return c.json({ error: "too large" }, 413);
      }
      const res = await r2.get(key);
      if (!res.ok || !res.body) {
        console.error(`[api] raw GET upstream status=${res.status}`);
        return c.json({ error: "r2 request failed", status: res.status }, 502);
      }
      const guessed = guessContentType(key);
      const contentType =
        guessed !== "application/octet-stream" ? guessed : head.contentType ?? "application/octet-stream";
      return new Response(res.body, {
        status: 200,
        headers: {
          "content-type": contentType,
          "x-content-type-options": "nosniff",
        },
      });
    } catch (err) {
      return handleR2Error(c, err);
    }
  });

  return app;
}
