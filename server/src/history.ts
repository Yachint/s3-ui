import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type HistoryAction = "UPLOAD" | "OVERWRITE";

export interface HistoryRecord {
  action: HistoryAction;
  agentUploadId: string;
  filename: string;
  requestedKey: string;
  key: string;
  size: number;
  contentType: string;
  occurredAt: string;
}

export interface HistoryEvent extends HistoryRecord {
  id: number;
}

export interface HistoryPage {
  events: HistoryEvent[];
  cursor: string | null;
}

export interface HistoryRepository {
  record(event: HistoryRecord): void;
  list(limit: number, beforeId?: number): HistoryPage;
}

interface HistoryRow {
  id: number;
  action: HistoryAction;
  agent_upload_id: string;
  filename: string;
  requested_key: string;
  object_key: string;
  size: number;
  content_type: string;
  occurred_at: string;
}

const CURRENT_SCHEMA_VERSION = 1;

export class HistoryStore implements HistoryRepository {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec("PRAGMA journal_mode = WAL");
      this.db.exec("PRAGMA busy_timeout = 5000");
      this.migrate();
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  private migrate(): void {
    const version = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version.user_version > CURRENT_SCHEMA_VERSION) {
      throw new Error(`History database schema version ${version.user_version} is newer than supported version ${CURRENT_SCHEMA_VERSION}`);
    }
    if (version.user_version < 1) {
      this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE upload_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          action TEXT NOT NULL CHECK (action IN ('UPLOAD', 'OVERWRITE')),
          agent_upload_id TEXT NOT NULL,
          filename TEXT NOT NULL,
          requested_key TEXT NOT NULL,
          object_key TEXT NOT NULL,
          size INTEGER NOT NULL CHECK (size >= 0),
          content_type TEXT NOT NULL,
          occurred_at TEXT NOT NULL
        );
        PRAGMA user_version = 1;
        COMMIT;
      `);
    }
  }

  record(event: HistoryRecord): void {
    this.db.prepare(`
      INSERT INTO upload_history
        (action, agent_upload_id, filename, requested_key, object_key, size, content_type, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.action,
      event.agentUploadId,
      event.filename,
      event.requestedKey,
      event.key,
      event.size,
      event.contentType,
      event.occurredAt,
    );
  }

  list(limit: number, beforeId?: number): HistoryPage {
    const fetchLimit = limit + 1;
    const rows = (beforeId === undefined
      ? this.db.prepare(`
          SELECT id, action, agent_upload_id, filename, requested_key, object_key, size, content_type, occurred_at
          FROM upload_history ORDER BY id DESC LIMIT ?
        `).all(fetchLimit)
      : this.db.prepare(`
          SELECT id, action, agent_upload_id, filename, requested_key, object_key, size, content_type, occurred_at
          FROM upload_history WHERE id < ? ORDER BY id DESC LIMIT ?
        `).all(beforeId, fetchLimit)) as unknown as HistoryRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    return {
      events: pageRows.map((row) => ({
        id: row.id,
        action: row.action,
        agentUploadId: row.agent_upload_id,
        filename: row.filename,
        requestedKey: row.requested_key,
        key: row.object_key,
        size: row.size,
        contentType: row.content_type,
        occurredAt: row.occurred_at,
      })),
      cursor: hasMore ? String(pageRows.at(-1)!.id) : null,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
