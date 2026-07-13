import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { setSignedCookie } from "hono/cookie";
import { buildApiRoutes } from "../src/api.js";
import type { Config } from "../src/config.js";
import type { R2Client, R2ObjectPage } from "../src/r2.js";
import { SearchIndex } from "../src/searchIndex.js";
import { buildUploadRoutes } from "../src/upload.js";
import type { HistoryRepository } from "../src/history.js";

const config: Config = {
  r2AccountId: "account",
  r2AccessKeyId: "access",
  r2SecretAccessKey: "secret",
  r2Bucket: "bucket",
  authUsername: "user",
  authPin: "1234",
  sessionSecret: "a-session-secret-that-is-at-least-32-characters",
  apiKey: "agent-secret",
  publicBaseUrl: "https://files.example.test",
  historyDbPath: ":memory:",
  port: 8787,
  nodeEnv: "development",
};

const inertTimers = { setTimer: () => ({}), clearTimer: () => {}, jitterMs: 0 } as const;
const history: HistoryRepository = { record: () => undefined, list: () => ({ events: [], cursor: null }) };

function mockR2(overrides: Record<string, unknown> = {}): R2Client {
  return {
    list: async () => ({ folders: [], files: [], cursor: null }),
    presign: async () => "https://r2.example.test/object",
    head: async () => ({ exists: false, size: null, contentType: null }),
    get: async () => new Response(null, { status: 404 }),
    put: async () => undefined,
    ...overrides,
  } as unknown as R2Client;
}

function source(files: R2ObjectPage["files"] = []) {
  return { async listObjects(): Promise<R2ObjectPage> { return { files, cursor: null }; } };
}

async function sessionCookie(): Promise<string> {
  const seed = new Hono();
  seed.get("/", async (c) => {
    await setSignedCookie(c, "session", JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 60 }), config.sessionSecret, { path: "/" });
    return c.text("ok");
  });
  const header = (await seed.request("http://local/")).headers.get("set-cookie");
  assert.ok(header);
  return header.split(";")[0];
}

test("search requires a browser session and validates query and limit", async () => {
  const index = new SearchIndex(source(), inertTimers);
  const app = buildApiRoutes(config, mockR2(), index, history);
  assert.equal((await app.request("http://local/search?q=paper")).status, 401);

  const headers = { cookie: await sessionCookie() };
  assert.equal((await app.request("http://local/search?q=%20%20", { headers })).status, 400);
  assert.equal((await app.request(`http://local/search?q=${"x".repeat(201)}`, { headers })).status, 400);
  for (const limit of ["0", "101", "1.5", "nope"]) {
    assert.equal((await app.request(`http://local/search?q=x&limit=${limit}`, { headers })).status, 400);
  }
  index.dispose();
});

test("history requires a session and validates limits and opaque cursors", async () => {
  const index = new SearchIndex(source(), inertTimers);
  const app = buildApiRoutes(config, mockR2(), index, history);
  assert.equal((await app.request("http://local/history")).status, 401);
  const headers = { cookie: await sessionCookie() };
  for (const limit of ["0", "101", "1.5", "nope", ""]) {
    assert.equal((await app.request(`http://local/history?limit=${limit}`, { headers })).status, 400);
  }
  for (const cursor of ["0", "-1", "1.5", "nope", "9007199254740992", ""]) {
    assert.equal((await app.request(`http://local/history?cursor=${cursor}`, { headers })).status, 400);
  }
  index.dispose();
});

test("history exposes newest-first page data without internal IDs", async () => {
  const calls: unknown[][] = [];
  const repository: HistoryRepository = {
    record: () => undefined,
    list: (...args) => {
      calls.push(args);
      return {
        events: [{
          id: 7, action: "UPLOAD", agentUploadId: "A-K7M9Q2DX", filename: "résumé #1.pdf",
          requestedKey: "reports/résumé #1.pdf", key: "reports/A-K7M9Q2DX_résumé #1.pdf",
          size: 42, contentType: "application/pdf", occurredAt: "2026-07-13T10:00:00.000Z",
        }],
        cursor: "6",
      };
    },
  };
  const index = new SearchIndex(source(), inertTimers);
  const app = buildApiRoutes(config, mockR2(), index, repository);
  const response = await app.request("http://local/history?limit=1&cursor=8", { headers: { cookie: await sessionCookie() } });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [[1, 8]]);
  assert.deepEqual(await response.json(), {
    events: [{
      action: "UPLOAD", agentUploadId: "A-K7M9Q2DX", filename: "résumé #1.pdf",
      key: "reports/A-K7M9Q2DX_résumé #1.pdf",
      size: 42, contentType: "application/pdf", occurredAt: "2026-07-13T10:00:00.000Z",
      viewUrl: "https://files.example.test/view/reports/A-K7M9Q2DX_r%C3%A9sum%C3%A9%20%231.pdf",
    }],
    cursor: "6",
  });
  index.dispose();
});

test("history database failures return a sanitized 500", async () => {
  const repository: HistoryRepository = {
    record: () => undefined,
    list: () => { throw new Error("private database path"); },
  };
  const index = new SearchIndex(source(), inertTimers);
  const app = buildApiRoutes(config, mockR2(), index, repository);
  const response = await app.request("http://local/history", { headers: { cookie: await sessionCookie() } });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "history unavailable" });
  index.dispose();
});

test("search trims its query and returns the public response contract", async () => {
  const index = new SearchIndex(source([{ key: "papers/Report.pdf", size: 42, lastModified: "2026-07-01T00:00:00.000Z" }]), inertTimers);
  const app = buildApiRoutes(config, mockR2(), index, history);
  const response = await app.request("http://local/search?q=%20report%20&limit=1", { headers: { cookie: await sessionCookie() } });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.query, "report");
  assert.equal(body.total, 1);
  assert.equal(body.objectCount, 1);
  assert.equal(typeof body.indexedAt, "string");
  assert.deepEqual(body.results[0], {
    key: "papers/Report.pdf", name: "Report.pdf", path: "papers/", size: 42,
    lastModified: "2026-07-01T00:00:00.000Z",
  });
  index.dispose();
});

test("a failed cold index build returns a sanitized 502", async () => {
  const index = new SearchIndex({ async listObjects() { throw new Error("credential details"); } }, inertTimers);
  const app = buildApiRoutes(config, mockR2(), index, history);
  const response = await app.request("http://local/search?q=paper", { headers: { cookie: await sessionCookie() } });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "search index unavailable" });
  index.dispose();
});

test("successful uploads write through, failed uploads do not", async () => {
  const index = new SearchIndex(source(), inertTimers);
  await index.ensureReady();
  let fail = false;
  const r2 = mockR2({ put: async () => { if (fail) throw new Error("upload failed"); } });
  const app = buildUploadRoutes(config, r2, index, history);
  const headers = { authorization: `Bearer ${config.apiKey}`, "content-type": "application/pdf", "content-length": "3" };
  const success = await app.request("http://local/papers/new.pdf", { method: "PUT", headers, body: "pdf" });
  assert.equal(success.status, 201);
  assert.equal((await index.search("new")).results[0].size, 3);

  fail = true;
  const failed = await app.request("http://local/papers/failed.pdf", { method: "PUT", headers, body: "bad" });
  assert.equal(failed.status, 500);
  assert.equal((await index.search("failed")).total, 0);
  index.dispose();
});

test("manual rebuild is bearer-only and reports single-flight status", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const index = new SearchIndex({ async listObjects(): Promise<R2ObjectPage> { await gate; return { files: [], cursor: null }; } }, inertTimers);
  const app = buildUploadRoutes(config, mockR2(), index, history);
  assert.equal((await app.request("http://local/_index/rebuild", { method: "POST" })).status, 401);
  const headers = { authorization: `Bearer ${config.apiKey}` };
  const first = await app.request("http://local/_index/rebuild", { method: "POST", headers });
  const second = await app.request("http://local/_index/rebuild", { method: "POST", headers });
  assert.equal(first.status, 202);
  assert.deepEqual(await first.json(), { status: "started" });
  assert.deepEqual(await second.json(), { status: "already-running" });
  release();
  await index.ensureReady();
  index.dispose();
});
