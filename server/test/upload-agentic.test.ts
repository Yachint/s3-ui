import assert from "node:assert/strict";
import test from "node:test";
import type { Config } from "../src/config.js";
import { buildDiscoveryRoutes, openApiDocument } from "../src/discovery.js";
import { R2Error, guessContentType } from "../src/r2.js";
import type { R2Client, R2ObjectPage } from "../src/r2.js";
import { SearchIndex } from "../src/searchIndex.js";
import { buildAutomaticUploadRoutes, buildUploadRoutes, generateAgentUploadId, prefixAgentKey } from "../src/upload.js";
import type { HistoryRecord, HistoryRepository } from "../src/history.js";

const config: Config = {
  r2AccountId: "account", r2AccessKeyId: "access", r2SecretAccessKey: "secret", r2Bucket: "bucket",
  authUsername: "user", authPin: "1234", sessionSecret: "a-session-secret-that-is-at-least-32-characters",
  apiKey: "agent-secret", publicBaseUrl: "https://files.example.test", historyDbPath: ":memory:", port: 8787, nodeEnv: "test",
};
const auth = { authorization: `Bearer ${config.apiKey}` };
const inertTimers = { setTimer: () => ({}), clearTimer: () => {}, jitterMs: 0 } as const;
const source = { async listObjects(): Promise<R2ObjectPage> { return { files: [], cursor: null }; } };

function historyRecorder(record: (event: HistoryRecord) => void = () => undefined): HistoryRepository {
  return { record, list: () => ({ events: [], cursor: null }) };
}

function setup(
  put: (...args: any[]) => Promise<void> = async () => undefined,
  head: () => Promise<any> = async () => ({ exists: true, size: 1, contentType: "application/octet-stream", etag: '"etag-1"' }),
  history: HistoryRepository = historyRecorder(),
) {
  const index = new SearchIndex(source, inertTimers);
  const r2 = { put, head } as unknown as R2Client;
  return { app: buildUploadRoutes(config, r2, index, history), index };
}

function setupAutomatic(
  put: (...args: any[]) => Promise<void> = async () => undefined,
  history: HistoryRepository = historyRecorder(),
) {
  const index = new SearchIndex(source, inertTimers);
  const r2 = { put } as unknown as R2Client;
  return { app: buildAutomaticUploadRoutes(config, r2, index, history), index };
}

test("successful automatic uploads record history after R2 succeeds", async () => {
  const events: HistoryRecord[] = [];
  const { app, index } = setupAutomatic(async () => undefined, historyRecorder((event) => events.push(event)));
  const response = await app.request("http://local/", {
    method: "POST",
    headers: { ...auth, "x-filename": "report.pdf", "content-length": "3", "content-type": "application/pdf" },
    body: "pdf",
  });
  assert.equal(response.status, 201);
  const body = await response.json() as any;
  assert.equal(body.historyRecorded, true);
  assert.equal(body.historyWarning, undefined);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    action: "UPLOAD",
    agentUploadId: body.agentUploadId,
    filename: "report.pdf",
    requestedKey: body.requestedKey,
    key: body.key,
    size: 3,
    contentType: "application/pdf",
    occurredAt: events[0].occurredAt,
  });
  assert.ok(!Number.isNaN(Date.parse(events[0].occurredAt)));
  index.dispose();
});

test("advanced creates and overwrites record distinct actions and original basenames", async () => {
  const events: HistoryRecord[] = [];
  const history = historyRecorder((event) => events.push(event));
  const { app, index } = setup(async () => undefined, undefined, history);
  const headers = { ...auth, "content-length": "1" };
  const create = await app.request("http://local/reports/report.txt", { method: "PUT", headers, body: "x" });
  assert.equal(create.status, 201);
  const overwrite = await app.request("http://local/reports/A-K7M9Q2DX_report.txt", {
    method: "PUT", headers: { ...headers, "x-allow-overwrite": "true" }, body: "x",
  });
  assert.equal(overwrite.status, 201);
  assert.deepEqual(events.map(({ action, filename, requestedKey, agentUploadId }) => ({ action, filename, requestedKey, agentUploadId })), [
    { action: "UPLOAD", filename: "report.txt", requestedKey: "reports/report.txt", agentUploadId: (await create.json() as any).agentUploadId },
    { action: "OVERWRITE", filename: "report.txt", requestedKey: "reports/A-K7M9Q2DX_report.txt", agentUploadId: "A-K7M9Q2DX" },
  ]);
  index.dispose();
});

test("history failures do not turn stored uploads into retryable failures", async () => {
  const broken = historyRecorder(() => { throw new Error("database credentials and path"); });
  const { app, index } = setupAutomatic(async () => undefined, broken);
  const response = await app.request("http://local/", {
    method: "POST", headers: { ...auth, "x-filename": "report.pdf", "content-length": "1" }, body: "x",
  });
  assert.equal(response.status, 201);
  const body = await response.json() as any;
  assert.equal(body.historyRecorded, false);
  assert.equal(body.historyWarning, "Upload stored, but History could not be recorded.");
  assert.ok(!JSON.stringify(body).includes("credentials"));
  index.dispose();
});

test("failed R2 uploads never record history", async () => {
  let recorded = 0;
  const { app, index } = setupAutomatic(
    async () => { throw new Error("R2 unavailable"); },
    historyRecorder(() => { recorded++; }),
  );
  const response = await app.request("http://local/", {
    method: "POST", headers: { ...auth, "x-filename": "report.pdf", "content-length": "1" }, body: "x",
  });
  assert.equal(response.status, 500);
  assert.equal(recorded, 0);
  index.dispose();
});

test("automatic uploads choose a UTC namespace and return the original filename", async () => {
  const calls: any[][] = [];
  const { app, index } = setupAutomatic(async (...args) => { calls.push(args); });
  await index.search("warm");
  const res = await app.request("http://local/", {
    method: "POST",
    headers: { ...auth, "x-filename": "final-report.pdf", "content-length": "3" },
    body: new Uint8Array([1, 2, 3]),
  });
  assert.equal(res.status, 201);
  const body = await res.json() as any;
  const now = new Date();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  assert.equal(body.originalFilename, "final-report.pdf");
  assert.equal(body.requestedKey, `agent-uploads/${now.getUTCFullYear()}/${month}/final-report.pdf`);
  assert.equal(body.key, `agent-uploads/${now.getUTCFullYear()}/${month}/${body.agentUploadId}_final-report.pdf`);
  assert.equal(body.contentType, "application/pdf");
  assert.equal(body.viewUrl, `${config.publicBaseUrl}/view/${body.key}`);
  assert.deepEqual(calls[0][4], { ifNoneMatch: true });
  assert.equal((await index.search("final-report")).results[0]?.key, body.key);
  index.dispose();
});

test("automatic filename decoding accepts encoded UTF-8 once and rejects paths or malformed values", async () => {
  const { app, index } = setupAutomatic();
  const upload = (filename: string) => app.request("http://local/", {
    method: "POST", headers: { ...auth, "x-filename": filename, "content-length": "0" }, body: "",
  });
  const ok = await upload(encodeURIComponent("résumé #1.xml"));
  assert.equal(ok.status, 201);
  assert.equal((await ok.json() as any).originalFilename, "résumé #1.xml");
  for (const filename of ["", ".", "..", "folder%2Ffile.pdf", "folder%5Cfile.pdf", "%E0%A4%A"]) {
    assert.equal((await upload(filename)).status, 400, filename);
  }
  assert.equal((await upload("résumé.xml")).status, 400);
  // Decoding occurs exactly once: an encoded percent remains literal.
  const once = await upload("100%2525.txt");
  assert.equal((await once.json() as any).originalFilename, "100%25.txt");
  index.dispose();
});

test("automatic filename failures are structured, stable, actionable, and sanitized", async () => {
  const { app, index } = setupAutomatic();
  const upload = (filename?: string) => app.request("http://local/", {
    method: "POST",
    headers: { ...auth, ...(filename === undefined ? {} : { "x-filename": filename }), "content-length": "0" },
    body: "",
  });
  const cases = [
    [undefined, "x-filename header is required", "FILENAME_REQUIRED"],
    ["%E0%A4%A", "x-filename is not valid percent-encoded UTF-8", "FILENAME_ENCODING_INVALID"],
    ["private%2Fsecret.pdf", "invalid filename", "INVALID_FILENAME"],
  ] as const;
  for (const [filename, error, code] of cases) {
    const response = await upload(filename);
    assert.equal(response.status, 400);
    const body = await response.json() as any;
    assert.equal(body.error, error);
    assert.equal(body.code, code);
    assert.equal(typeof body.hint, "string");
    assert.ok(body.hint.length > 10);
    if (filename) assert.ok(!JSON.stringify(body).includes(filename));
  }

  const now = new Date();
  const directory = `agent-uploads/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/`;
  const maxFilenameBytes = 1024 - Buffer.byteLength(directory) - 11;
  const tooLong = await upload("x".repeat(maxFilenameBytes + 1));
  const tooLongBody = await tooLong.json() as any;
  assert.equal(tooLong.status, 400);
  assert.equal(tooLongBody.error, "invalid filename");
  assert.equal(tooLongBody.code, "FILENAME_TOO_LONG");
  assert.ok(!JSON.stringify(tooLongBody).includes("x".repeat(100)));
  index.dispose();
});

test("automatic uploads enforce auth, length, key size, overwrite, and collision rules", async () => {
  const collision = setupAutomatic(async () => { throw new R2Error(412, "secret"); });
  await collision.index.search("warm");
  const base = { ...auth, "x-filename": "report.md", "content-length": "0" };
  assert.equal((await collision.app.request("http://local/", { method: "POST", headers: base, body: "" })).status, 409);
  assert.equal((await collision.index.search("report")).results.length, 0);
  collision.index.dispose();

  const { app, index } = setupAutomatic();
  assert.equal((await app.request("http://local/", { method: "POST", headers: { "x-filename": "a.txt", "content-length": "0" }, body: "" })).status, 401);
  assert.equal((await app.request("http://local/", { method: "POST", headers: auth })).status, 400);
  assert.equal((await app.request("http://local/", { method: "POST", headers: { ...auth, "x-filename": "a.txt" } })).status, 411);
  assert.equal((await app.request("http://local/", { method: "POST", headers: { ...base, "x-allow-overwrite": "true" }, body: "" })).status, 400);
  for (const length of ["-1", "1.5", "NaN"]) assert.equal((await app.request("http://local/", { method: "POST", headers: { ...auth, "x-filename": "a.txt", "content-length": length }, body: "" })).status, 400);
  assert.equal((await app.request("http://local/", { method: "POST", headers: { ...auth, "x-filename": "a.txt", "content-length": String(100 * 1024 * 1024 + 1) }, body: "" })).status, 413);
  const now = new Date();
  const directory = `agent-uploads/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/`;
  const maxFilenameBytes = 1024 - Buffer.byteLength(directory) - 11;
  assert.equal((await app.request("http://local/", { method: "POST", headers: { ...auth, "x-filename": "a".repeat(maxFilenameBytes), "content-length": "0" }, body: "" })).status, 201);
  assert.equal((await app.request("http://local/", { method: "POST", headers: { ...auth, "x-filename": "a".repeat(maxFilenameBytes + 1), "content-length": "0" }, body: "" })).status, 400);
  index.dispose();
});

test("agent IDs encode exactly 40 bits as unambiguous Crockford Base32", () => {
  assert.equal(generateAgentUploadId(new Uint8Array([0, 0, 0, 0, 0])), "A-00000000");
  assert.equal(generateAgentUploadId(new Uint8Array([255, 255, 255, 255, 255])), "A-ZZZZZZZZ");
  for (let i = 0; i < 100; i++) assert.match(generateAgentUploadId(), /^A-[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.throws(() => generateAgentUploadId(new Uint8Array(4)));
});

test("key prefixing preserves directories and unusual filenames", () => {
  const id = "A-K7M9Q2DX";
  assert.equal(prefixAgentKey("reports/final.pdf", id), "reports/A-K7M9Q2DX_final.pdf");
  assert.equal(prefixAgentKey("README", id), "A-K7M9Q2DX_README");
  assert.equal(prefixAgentKey("nested/.report", id), "nested/A-K7M9Q2DX_.report");
  assert.equal(prefixAgentKey("资料/a #?.xml", id), "资料/A-K7M9Q2DX_a #?.xml");
});

test("stored-key validation enforces the 1024 UTF-8 byte limit after prefixing", async () => {
  const { app, index } = setup();
  const request = async (key: string) => app.request(`http://local/${encodeURIComponent(key)}`, {
    method: "PUT", headers: { ...auth, "content-length": "0" }, body: "",
  });

  // A-XXXXXXXX_ is eleven ASCII bytes, leaving 1013 bytes for a create key.
  assert.equal((await request("a".repeat(1013))).status, 201);
  assert.equal((await request("a".repeat(1014))).status, 400);

  // 337 three-byte CJK characters + two ASCII bytes = 1013 UTF-8 bytes.
  assert.equal((await request(`${"界".repeat(337)}ab`)).status, 201);
  assert.equal((await request(`${"界".repeat(337)}abc`)).status, 400);
  index.dispose();
});

test("overwrite validates the supplied actual key at ASCII and Unicode byte boundaries", async () => {
  const { app, index } = setup();
  const overwrite = async (suffix: string) => {
    const key = `A-K7M9Q2DX_${suffix}`;
    return app.request(`http://local/${encodeURIComponent(key)}`, {
      method: "PUT",
      headers: { ...auth, "content-length": "0", "x-allow-overwrite": "true" },
      body: "",
    });
  };
  assert.equal((await overwrite("a".repeat(1013))).status, 201);
  assert.equal((await overwrite("a".repeat(1014))).status, 400);
  assert.equal((await overwrite(`${"界".repeat(337)}ab`)).status, 201);
  assert.equal((await overwrite(`${"界".repeat(337)}abc`)).status, 400);
  index.dispose();
});

test("ordinary uploads generate distinct keys, conditionally create, and return identity", async () => {
  const calls: any[][] = [];
  const { app, index } = setup(async (...args) => { calls.push(args); });
  const headers = { ...auth, "content-length": "3" };
  const bodyBytes = new TextEncoder().encode("<x>");
  const one = await app.request("http://local/reports/final.xml", { method: "PUT", headers, body: bodyBytes });
  const two = await app.request("http://local/reports/final.xml", { method: "PUT", headers, body: bodyBytes });
  assert.equal(one.status, 201); assert.equal(two.status, 201);
  const a = await one.json() as any; const b = await two.json() as any;
  assert.match(a.agentUploadId, /^A-[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(a.requestedKey, "reports/final.xml");
  assert.equal(a.key, `reports/${a.agentUploadId}_final.xml`);
  assert.equal(a.contentType, "application/xml");
  assert.equal(a.viewUrl, `https://files.example.test/view/reports/${a.agentUploadId}_final.xml`);
  assert.notEqual(a.key, b.key);
  assert.deepEqual(calls.map((call) => call[4]), [{ ifNoneMatch: true }, { ifNoneMatch: true }]);
  index.dispose();
});

test("create requests cannot choose their own agent upload ID", async () => {
  const { app, index } = setup();
  const response = await app.request("http://local/A-K7M9Q2DX_report.pdf", {
    method: "PUT", headers: { ...auth, "content-length": "1" }, body: "x",
  });
  const body = await response.json() as any;
  assert.equal(response.status, 201);
  assert.notEqual(body.agentUploadId, "A-K7M9Q2DX");
  assert.equal(body.key, `${body.agentUploadId}_A-K7M9Q2DX_report.pdf`);
  index.dispose();
});

test("overwrite requires the literal true header and an exact prefixed filename", async () => {
  const calls: any[][] = [];
  const { app, index } = setup(async (...args) => { calls.push(args); });
  const base = { ...auth, "content-length": "1" };
  for (const [path, value] of [["plain.txt", "true"], ["A-ILLEGAL1_plain.txt", "true"], ["A-K7M9Q2DX_plain.txt", "TRUE"]]) {
    const res = await app.request(`http://local/${path}`, { method: "PUT", headers: { ...base, "x-allow-overwrite": value }, body: "x" });
    assert.equal(res.status, 400);
  }
  const ok = await app.request("http://local/reports/A-K7M9Q2DX_plain.txt", { method: "PUT", headers: { ...base, "x-allow-overwrite": "true" }, body: "x" });
  assert.equal(ok.status, 201);
  const body = await ok.json() as any;
  assert.equal(body.agentUploadId, "A-K7M9Q2DX");
  assert.equal(body.requestedKey, "reports/A-K7M9Q2DX_plain.txt");
  assert.deepEqual(calls[0][4], { ifMatch: '"etag-1"' });
  index.dispose();
});

test("overwrite refuses to create a fabricated prefixed key", async () => {
  let putCalled = false;
  const { app, index } = setup(
    async () => { putCalled = true; },
    async () => ({ exists: false, size: null, contentType: null, etag: null }),
  );
  const res = await app.request("http://local/A-K7M9Q2DX_missing.pdf", {
    method: "PUT",
    headers: { ...auth, "content-length": "1", "x-allow-overwrite": "true" },
    body: "x",
  });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "object not found", key: "A-K7M9Q2DX_missing.pdf" });
  assert.equal(putCalled, false);
  index.dispose();
});

test("overwrite refuses an existing object when R2 supplies no ETag", async () => {
  let putCalled = false;
  const { app, index } = setup(
    async () => { putCalled = true; },
    async () => ({ exists: true, size: 1, contentType: "application/pdf", etag: null }),
  );
  const res = await app.request("http://local/A-K7M9Q2DX_report.pdf", {
    method: "PUT",
    headers: { ...auth, "content-length": "1", "x-allow-overwrite": "true" },
    body: "x",
  });
  assert.equal(res.status, 409);
  assert.equal(putCalled, false);
  index.dispose();
});

test("conditional R2 failures map to sanitized retryable 409 responses", async () => {
  for (const status of [409, 412]) {
    const { app, index } = setup(async () => { throw new R2Error(status, "secret upstream body"); });
    const res = await app.request("http://local/report.pdf", { method: "PUT", headers: { ...auth, "content-length": "1" }, body: "x" });
    assert.equal(res.status, 409);
    const body = await res.json() as any;
    assert.deepEqual(Object.keys(body).sort(), ["error", "key", "retryable"]);
    assert.equal(body.retryable, true); assert.match(body.key, /^A-[0-9A-HJKMNP-TV-Z]{8}_report\.pdf$/);
    index.dispose();
  }
});

test("overwrite precondition races return a clear retryable conflict", async () => {
  const { app, index } = setup(async () => { throw new R2Error(409, "upstream conflict"); });
  const res = await app.request("http://local/A-K7M9Q2DX_report.pdf", {
    method: "PUT",
    headers: { ...auth, "content-length": "1", "x-allow-overwrite": "true" },
    body: "x",
  });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), {
    error: "object changed during overwrite",
    key: "A-K7M9Q2DX_report.pdf",
    retryable: true,
  });
  index.dispose();
});

test("upload validation and bearer authentication enforce the contract", async () => {
  const { app, index } = setup();
  assert.equal((await app.request("http://local/a.pdf", { method: "PUT", headers: { "content-length": "1" }, body: "x" })).status, 401);
  assert.equal((await app.request("http://local/a.pdf", { method: "PUT", headers: auth, body: "x" })).status, 411);
  for (const length of ["-1", "1.5", "NaN", String(100 * 1024 * 1024 + 1)]) {
    const status = length === String(100 * 1024 * 1024 + 1) ? 413 : 400;
    assert.equal((await app.request("http://local/a.pdf", { method: "PUT", headers: { ...auth, "content-length": length }, body: "" })).status, status);
  }
  assert.equal((await app.request("http://local/folder/", { method: "PUT", headers: { ...auth, "content-length": "0" }, body: "" })).status, 400);
  index.dispose();
});

test("XML is a first-class MIME type", () => {
  assert.equal(guessContentType("report.xml"), "application/xml");
  assert.equal(guessContentType("REPORT.XML"), "application/xml");
});

test("public discovery is correctly typed, complete, and contains no credential", async () => {
  const app = buildDiscoveryRoutes(config);
  const llms = await app.request("http://local/llms.txt");
  assert.equal(llms.status, 200); assert.match(llms.headers.get("content-type") ?? "", /^text\/plain/);
  const text = await llms.text();
  for (const fragment of ["FILES_API_KEY", "secret or environment mechanism", "POST", "/api/uploads", "Do not choose or invent", "/api/objects/", "Content-Length", "100 MiB", "X-Allow-Overwrite", "viewUrl", "historyRecorded", "historyWarning", "do not retry that upload", "/openapi.json", "/upload", "PDF", "Markdown", "TXT", "XML", "percent-encode", "exactly once", "r%C3%A9sum%C3%A9.pdf", "retryable: true", "exponential backoff", "3 retries", "sequentially"] ) assert.ok(text.includes(fragment), fragment);
  assert.ok(!text.includes("scripts/upload.sh"));
  assert.ok(!text.includes(config.apiKey));

  const response = await app.request("http://local/openapi.json");
  assert.equal(response.status, 200); assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
  const spec = await response.json() as any;
  assert.equal(spec.openapi, "3.1.0"); assert.equal(spec.servers[0].url, config.publicBaseUrl);
  assert.ok(spec.paths["/api/uploads"].post);
  assert.ok(spec.paths["/api/history"].get);
  assert.equal(spec.info.version, "1.1.0");
  assert.match(spec.paths["/api/uploads"].post.description, /secret or environment mechanism/);
  assert.match(spec.paths["/api/uploads"].post.description, /at most 3 retries/);
  const filenameParameter = spec.paths["/api/uploads"].post.parameters.find((parameter: any) => parameter.name === "X-Filename");
  assert.match(filenameParameter.description, /percent-encode/i);
  assert.match(filenameParameter.description, /exactly once/);
  assert.ok(!JSON.stringify(spec).includes("scripts/upload.sh"));
  assert.equal(spec.components.schemas.ValidationError.required.join(","), "error,code,hint");
  assert.deepEqual(spec.components.schemas.ValidationError.properties.code.enum, ["FILENAME_REQUIRED", "FILENAME_ENCODING_INVALID", "INVALID_FILENAME", "FILENAME_TOO_LONG"]);
  assert.ok(spec.components.schemas.UploadResult.required.includes("historyRecorded"));
  assert.equal(spec.components.schemas.UploadResult.properties.historyRecorded.type, "boolean");
  assert.equal(spec.components.schemas.UploadResult.properties.historyWarning.type, "string");
  assert.deepEqual(spec.components.schemas.HistoryEvent.properties.action.enum, ["UPLOAD", "OVERWRITE"]);
  assert.equal(spec.components.securitySchemes.sessionCookie.name, "session");
  assert.ok(spec.paths["/api/objects/{key}"].put); assert.ok(spec.paths["/api/objects/{key}"].get);
  assert.ok(spec.paths["/api/objects/_index/rebuild"].post);
  assert.ok(!JSON.stringify(spec).includes(config.apiKey));
  assert.deepEqual(openApiDocument(config), spec);

  const manifest = await app.request("http://local/api");
  assert.equal(manifest.status, 200);
  assert.deepEqual(await manifest.json(), {
    name: "Agentic Upload Service", preferredUploadEndpoint: "/api/uploads",
    instructions: "/llms.txt", openapi: "/openapi.json", humanGuide: "/upload", authentication: "bearer",
  });
});
