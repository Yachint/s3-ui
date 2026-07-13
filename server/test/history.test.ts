import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { HistoryStore, type HistoryRecord } from "../src/history.js";
import { loadConfig } from "../src/config.js";

const requiredEnv = {
  R2_ACCOUNT_ID: "account",
  R2_ACCESS_KEY_ID: "access",
  R2_SECRET_ACCESS_KEY: "secret",
  R2_BUCKET: "bucket",
  AUTH_USERNAME: "user",
  AUTH_PIN: "1234",
  SESSION_SECRET: "a-session-secret-that-is-at-least-32-characters",
  API_KEY: "agent-secret",
  PUBLIC_BASE_URL: "https://files.example.test",
};

function event(index: number, action: "UPLOAD" | "OVERWRITE" = "UPLOAD"): HistoryRecord {
  return {
    action,
    agentUploadId: "A-K7M9Q2DX",
    filename: `report-${index}.pdf`,
    requestedKey: `reports/report-${index}.pdf`,
    key: `reports/A-K7M9Q2DX_report-${index}.pdf`,
    size: index,
    contentType: "application/pdf",
    occurredAt: `2026-07-13T00:00:0${index}.000Z`,
  };
}

test("creates a versioned schema and persists records after reopen", () => {
  const directory = mkdtempSync(join(tmpdir(), "s3-ui-history-"));
  const path = join(directory, "nested", "history.sqlite");
  try {
    const first = new HistoryStore(path);
    first.record(event(1));
    first.close();
    first.close();

    const second = new HistoryStore(path);
    assert.deepEqual(second.list(10).events.map(({ id: _id, ...item }) => item), [event(1)]);
    second.close();

    const db = new DatabaseSync(path);
    assert.equal((db.prepare("PRAGMA user_version").get() as any).user_version, 1);
    assert.equal((db.prepare("PRAGMA journal_mode").get() as any).journal_mode, "wal");
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("history database path has a production-safe default and supports configuration", () => {
  assert.equal(loadConfig(requiredEnv).historyDbPath, "./data/history.sqlite");
  assert.equal(loadConfig({ ...requiredEnv, HISTORY_DB_PATH: "/app/data/custom.sqlite" }).historyDbPath, "/app/data/custom.sqlite");
  assert.equal(loadConfig({ ...requiredEnv, HISTORY_DB_PATH: "  " }).historyDbPath, "./data/history.sqlite");
});

test("lists newest first with stable keyset pagination", () => {
  const store = new HistoryStore(":memory:");
  for (let i = 1; i <= 5; i++) store.record(event(i, i === 4 ? "OVERWRITE" : "UPLOAD"));

  const first = store.list(2);
  assert.deepEqual(first.events.map((item) => item.filename), ["report-5.pdf", "report-4.pdf"]);
  assert.ok(first.cursor);
  const second = store.list(2, Number(first.cursor));
  assert.deepEqual(second.events.map((item) => item.filename), ["report-3.pdf", "report-2.pdf"]);
  assert.ok(second.cursor);
  const last = store.list(2, Number(second.cursor));
  assert.deepEqual(last.events.map((item) => item.filename), ["report-1.pdf"]);
  assert.equal(last.cursor, null);
  store.close();
});

test("schema constraints reject invalid actions and negative sizes", () => {
  const store = new HistoryStore(":memory:");
  assert.throws(() => store.record({ ...event(1), action: "DELETE" as any }));
  assert.throws(() => store.record({ ...event(1), size: -1 }));
  assert.deepEqual(store.list(10).events, []);
  store.close();
});

test("refuses to open a database from a newer schema version", () => {
  const directory = mkdtempSync(join(tmpdir(), "s3-ui-history-newer-"));
  const path = join(directory, "history.sqlite");
  try {
    const db = new DatabaseSync(path);
    db.exec("PRAGMA user_version = 99");
    db.close();
    assert.throws(() => new HistoryStore(path), /newer than supported/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
