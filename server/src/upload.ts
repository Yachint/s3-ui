import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.js";
import { R2Client, R2Error, guessContentType } from "./r2.js";
import type { SearchIndex } from "./searchIndex.js";
import type { HistoryRecord, HistoryRepository } from "./history.js";

const MAX_KEY_LENGTH = 1024;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100MB
const CROCKFORD_BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const AGENT_FILENAME_RE = /^(A-[0-9A-HJKMNP-TV-Z]{8})_(.+)$/;

export function generateAgentUploadId(bytes: Uint8Array = randomBytes(5)): string {
  if (bytes.length !== 5) throw new Error("agent upload IDs require exactly 5 random bytes");
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let encoded = "";
  for (let i = 0; i < 8; i++) {
    encoded = CROCKFORD_BASE32[Number(value & 31n)] + encoded;
    value >>= 5n;
  }
  return `A-${encoded}`;
}

export function prefixAgentKey(requestedKey: string, agentUploadId: string): string {
  const slash = requestedKey.lastIndexOf("/");
  const directory = slash >= 0 ? requestedKey.slice(0, slash + 1) : "";
  const filename = requestedKey.slice(slash + 1);
  return `${directory}${agentUploadId}_${filename}`;
}

function agentIdentityFromKey(key: string): string | null {
  const filename = key.slice(key.lastIndexOf("/") + 1);
  return AGENT_FILENAME_RE.exec(filename)?.[1] ?? null;
}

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

function decodeFilenameHeader(value: string): string | null {
  // HTTP header values are most interoperable as ASCII. Callers encode any
  // Unicode filename bytes with encodeURIComponent and we decode exactly once.
  if (!/^[\x20-\x7e]+$/.test(value)) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function isValidFilename(filename: string): boolean {
  if (!filename || filename === "." || filename === "..") return false;
  if (filename.includes("/") || filename.includes("\\")) return false;
  for (let i = 0; i < filename.length; i++) {
    const code = filename.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function automaticUploadError(
  c: Context,
  error: string,
  code: string,
  hint: string,
) {
  return c.json({ error, code, hint }, 400);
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
  // S3/R2's key limit is measured in UTF-8 bytes, not JavaScript code units.
  if (Buffer.byteLength(key, "utf8") > MAX_KEY_LENGTH) return false;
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

function handleR2Error(
  c: Context,
  err: unknown,
  conditionalMode: "create" | "overwrite" | null = null,
  key?: string
) {
  if (err instanceof R2Error) {
    if (conditionalMode && (err.status === 409 || err.status === 412)) {
      return c.json({
        error: conditionalMode === "create"
          ? "object already exists"
          : "object changed during overwrite",
        key,
        retryable: true,
      }, 409);
    }
    console.error(`[upload] r2 upstream error status=${err.status} body=${err.message}`);
    return c.json({ error: "r2 request failed", status: err.status }, 502);
  }
  console.error("[upload] unexpected error", err);
  return c.json({ error: "internal error" }, 500);
}

function validatedContentLength(c: Context): number | Response {
  const header = c.req.header("content-length");
  if (!header) return c.json({ error: "content-length header is required" }, 411);
  const length = Number(header);
  if (!Number.isSafeInteger(length) || length < 0) {
    return c.json({ error: "invalid content-length" }, 400);
  }
  if (length > MAX_UPLOAD_BYTES) return c.json({ error: "too large" }, 413);
  return length;
}

function uploadContentType(c: Context, key: string): string {
  const header = c.req.header("content-type");
  return header && header.trim() !== "" ? header : guessContentType(key);
}

async function putAndIndex(
  c: Context,
  r2: R2Client,
  searchIndex: SearchIndex,
  key: string,
  contentType: string,
  contentLength: number,
  options: { ifNoneMatch: true } | { ifMatch: string },
  mode: "create" | "overwrite",
  lastModified = new Date(),
): Promise<Response | null> {
  try {
    await r2.put(key, c.req.raw.body, contentType, contentLength, options);
  } catch (err) {
    return handleR2Error(c, err, mode, key);
  }
  searchIndex.upsert({ key, size: contentLength, lastModified: lastModified.toISOString() });
  return null;
}

function recordHistory(history: HistoryRepository, event: HistoryRecord):
  { historyRecorded: true } | { historyRecorded: false; historyWarning: string } {
  try {
    history.record(event);
    return { historyRecorded: true };
  } catch (err) {
    console.error("[history] upload event recording failed", err);
    return {
      historyRecorded: false,
      historyWarning: "Upload stored, but History could not be recorded.",
    };
  }
}

function basename(key: string): string {
  return key.slice(key.lastIndexOf("/") + 1);
}

export function buildUploadRoutes(config: Config, r2: R2Client, searchIndex: SearchIndex, history: HistoryRepository): Hono {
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
    const requestedKey = decodeKeyFromWildcard(wildcard);
    if (!isValidObjectKey(requestedKey) || requestedKey.endsWith("/")) {
      return c.json({ error: "invalid key" }, 400);
    }

    const overwriteHeader = c.req.header("x-allow-overwrite");
    if (overwriteHeader !== undefined && overwriteHeader !== "true") {
      return c.json({ error: "x-allow-overwrite must be true when provided" }, 400);
    }
    const overwrite = overwriteHeader === "true";
    const existingAgentId = agentIdentityFromKey(requestedKey);
    if (overwrite && !existingAgentId) {
      return c.json({ error: "overwrite requires an exact agent-prefixed key" }, 400);
    }
    // A create always gets fresh server-controlled identity, even if the
    // caller's requested filename happens to resemble an agent-prefixed key.
    const agentUploadId = overwrite ? existingAgentId! : generateAgentUploadId();
    const key = overwrite ? requestedKey : prefixAgentKey(requestedKey, agentUploadId);
    // Validate the effective stored key after adding the eleven-byte agent
    // prefix. A requested key can fit by itself yet exceed R2's 1024-byte
    // limit after transformation.
    if (!isValidObjectKey(key)) {
      return c.json({ error: "invalid key" }, 400);
    }

    const lengthResult = validatedContentLength(c);
    if (typeof lengthResult !== "number") return lengthResult;
    const contentLength = lengthResult;
    const contentType = uploadContentType(c, key);

    let overwriteEtag: string | undefined;
    if (overwrite) {
      try {
        const current = await r2.head(key);
        if (!current.exists) {
          return c.json({ error: "object not found", key }, 404);
        }
        if (!current.etag) {
          return c.json({ error: "object cannot be safely overwritten", key }, 409);
        }
        overwriteEtag = current.etag;
      } catch (err) {
        return handleR2Error(c, err);
      }
    }

    const failure = await putAndIndex(
      c, r2, searchIndex, key, contentType, contentLength,
      overwrite ? { ifMatch: overwriteEtag! } : { ifNoneMatch: true },
      overwrite ? "overwrite" : "create",
    );
    if (failure) return failure;

    const viewUrl = `${config.publicBaseUrl}/view/${encodeKeyPath(key)}`;
    const historyResult = recordHistory(history, {
      action: overwrite ? "OVERWRITE" : "UPLOAD",
      agentUploadId,
      filename: overwrite ? AGENT_FILENAME_RE.exec(basename(key))![2] : basename(requestedKey),
      requestedKey,
      key,
      size: contentLength,
      contentType,
      occurredAt: new Date().toISOString(),
    });
    return c.json({
      agentUploadId,
      requestedKey,
      key,
      size: contentLength,
      contentType,
      viewUrl,
      ...historyResult,
    }, 201);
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

export function buildAutomaticUploadRoutes(config: Config, r2: R2Client, searchIndex: SearchIndex, history: HistoryRepository): Hono {
  const app = new Hono();
  app.use("*", bearerAuth(config));

  app.post("/", async (c) => {
    if (c.req.header("x-allow-overwrite") !== undefined) {
      return c.json({ error: "automatic uploads do not support overwrite" }, 400);
    }

    const encodedFilename = c.req.header("x-filename");
    if (!encodedFilename) {
      return automaticUploadError(
        c,
        "x-filename header is required",
        "FILENAME_REQUIRED",
        "Send X-Filename with one filename, for example final-report.pdf.",
      );
    }
    const originalFilename = decodeFilenameHeader(encodedFilename);
    if (originalFilename === null) {
      return automaticUploadError(
        c,
        "x-filename is not valid percent-encoded UTF-8",
        "FILENAME_ENCODING_INVALID",
        "Use a plain ASCII filename or percent-encode the UTF-8 filename exactly once.",
      );
    }
    if (!isValidFilename(originalFilename)) {
      return automaticUploadError(
        c,
        "invalid filename",
        "INVALID_FILENAME",
        "X-Filename must be one filename, not a path; remove slashes, backslashes, control characters, and dot-only names.",
      );
    }

    const lengthResult = validatedContentLength(c);
    if (typeof lengthResult !== "number") return lengthResult;
    const contentLength = lengthResult;

    const now = new Date();
    const directory = `agent-uploads/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/`;
    const requestedKey = `${directory}${originalFilename}`;
    const agentUploadId = generateAgentUploadId();
    const key = prefixAgentKey(requestedKey, agentUploadId);
    if (!isValidObjectKey(key)) {
      return automaticUploadError(
        c,
        "invalid filename",
        "FILENAME_TOO_LONG",
        "Shorten X-Filename so the server-assigned stored key is at most 1024 UTF-8 bytes.",
      );
    }

    const contentType = uploadContentType(c, key);
    const failure = await putAndIndex(c, r2, searchIndex, key, contentType, contentLength, { ifNoneMatch: true }, "create", now);
    if (failure) return failure;
    const historyResult = recordHistory(history, {
      action: "UPLOAD",
      agentUploadId,
      filename: originalFilename,
      requestedKey,
      key,
      size: contentLength,
      contentType,
      occurredAt: new Date().toISOString(),
    });
    return c.json({
      agentUploadId,
      originalFilename,
      requestedKey,
      key,
      size: contentLength,
      contentType,
      viewUrl: `${config.publicBaseUrl}/view/${encodeKeyPath(key)}`,
      ...historyResult,
    }, 201);
  });
  return app;
}
