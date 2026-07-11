import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.js";
import { R2Client, R2Error, guessContentType } from "./r2.js";
import type { SearchIndex } from "./searchIndex.js";

const MAX_KEY_LENGTH = 1024;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100MB

function sha256(input: string): Buffer {
  return createHash("sha256").update(input, "utf8").digest();
}

function bearerAuth(config: Config): MiddlewareHandler {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    const provided = match ? match[1] : "";
    // Hash both sides so the comparison is constant-length (and thus
    // constant-time) regardless of what the caller sent.
    const valid = timingSafeEqual(sha256(provided), sha256(config.apiKey));
    if (!provided || !valid) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  };
}

function decodeKeyFromWildcard(wildcard: string): string {
  return wildcard
    .split("/")
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join("/");
}

function isValidObjectKey(key: string): boolean {
  if (!key) return false;
  if (key.startsWith("/")) return false;
  if (key.length > MAX_KEY_LENGTH) return false;
  // NOTE: for path-derived keys this ".." check is effectively dead code —
  // WHATWG URL normalization (Node/undici, and curl client-side too)
  // collapses ".." segments, including %2e%2e, BEFORE routing, so a PUT to
  // /api/objects/test/../evil.txt arrives here as "evil.txt" (silently
  // rewritten, never rejected). That's not an escape (keys can't leave the
  // bucket; bearer auth already covers all keys), just surprising. The check
  // is kept because it IS live for query-param inputs that share this
  // validation style (e.g. list prefix / presign key in api.ts).
  if (key.split("/").some((segment) => segment === "..")) return false;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function encodeKeyPath(key: string): string {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function handleR2Error(c: Context, err: unknown) {
  if (err instanceof R2Error) {
    console.error(`[upload] r2 upstream error status=${err.status} body=${err.message}`);
    return c.json({ error: "r2 request failed", status: err.status }, 502);
  }
  console.error("[upload] unexpected error", err);
  return c.json({ error: "internal error" }, 500);
}

export function buildUploadRoutes(config: Config, r2: R2Client, searchIndex: SearchIndex): Hono {
  const app = new Hono();

  app.use("*", bearerAuth(config));

  app.post("/_index/rebuild", (c) => {
    const rebuild = searchIndex.startRebuild();
    void rebuild.completion.catch((err) => {
      console.error("[search] manual index rebuild failed", err);
    });
    return c.json({ status: rebuild.status }, 202);
  });

  app.put("/:path{.+}", async (c) => {
    const wildcard = c.req.param("path") ?? "";
    const key = decodeKeyFromWildcard(wildcard);
    if (!isValidObjectKey(key)) {
      return c.json({ error: "invalid key" }, 400);
    }

    const contentLengthHeader = c.req.header("content-length");
    if (!contentLengthHeader) {
      return c.json({ error: "content-length header is required" }, 411);
    }
    const contentLength = Number(contentLengthHeader);
    if (!Number.isFinite(contentLength) || contentLength < 0) {
      return c.json({ error: "invalid content-length" }, 400);
    }
    if (contentLength > MAX_UPLOAD_BYTES) {
      return c.json({ error: "too large" }, 413);
    }

    const contentTypeHeader = c.req.header("content-type");
    const contentType =
      contentTypeHeader && contentTypeHeader.trim() !== ""
        ? contentTypeHeader
        : guessContentType(key);

    try {
      await r2.put(key, c.req.raw.body, contentType, contentLength);
    } catch (err) {
      return handleR2Error(c, err);
    }

    searchIndex.upsert({
      key,
      size: contentLength,
      lastModified: new Date().toISOString(),
    });

    const viewUrl = `${config.publicBaseUrl}/view/${encodeKeyPath(key)}`;
    return c.json({ key, size: contentLength, contentType, viewUrl }, 201);
  });

  app.get("/:path{.+}", async (c) => {
    const wildcard = c.req.param("path") ?? "";
    const key = decodeKeyFromWildcard(wildcard);
    if (!isValidObjectKey(key)) {
      return c.json({ error: "invalid key" }, 400);
    }
    try {
      const head = await r2.head(key);
      return c.json({ exists: head.exists, size: head.size });
    } catch (err) {
      return handleR2Error(c, err);
    }
  });

  return app;
}
