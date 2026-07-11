import type { R2File, R2ObjectPage } from "./r2.js";

export interface SearchResult extends R2File {
  name: string;
  path: string;
}

export interface SearchResponse {
  total: number;
  results: SearchResult[];
  indexedAt: string;
  objectCount: number;
}

export interface SearchIndexSource {
  listObjects(cursor?: string | null): Promise<R2ObjectPage>;
}

export interface SearchIndexOptions {
  now?: () => number;
  random?: () => number;
  setTimer?: (callback: () => void, delayMs: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
  reconcileMs?: number;
  jitterMs?: number;
  retryMs?: readonly number[];
}

export interface TimerHandle {
  unref?: () => unknown;
}

export interface RebuildStart {
  status: "started" | "already-running";
  completion: Promise<void>;
}

interface RankedResult {
  result: SearchResult;
  rank: readonly number[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETRIES = [60_000, 5 * 60_000, 30 * 60_000, 60 * 60_000] as const;

function basename(key: string): string {
  const slash = key.lastIndexOf("/");
  return key.slice(slash + 1);
}

// Lower arrays sort first. The tuple captures match class, compactness and
// position; lexical key order is the final deterministic tie-breaker.
function fuzzyRank(candidate: string, query: string): readonly number[] | null {
  if (candidate === query) return [0, 0, 0];
  if (candidate.startsWith(query)) return [1, candidate.length - query.length, 0];
  const substringAt = candidate.indexOf(query);
  if (substringAt !== -1) {
    return [2, candidate.length - query.length, substringAt];
  }

  let first = -1;
  let previous = -1;
  let gaps = 0;
  for (const char of query) {
    const at = candidate.indexOf(char, previous + 1);
    if (at === -1) return null;
    if (first === -1) first = at;
    if (previous !== -1) gaps += at - previous - 1;
    previous = at;
  }
  return [3, gaps, previous - first + 1, first, candidate.length];
}

function compareRanked(a: RankedResult, b: RankedResult): number {
  const length = Math.max(a.rank.length, b.rank.length);
  for (let i = 0; i < length; i++) {
    const delta = (a.rank[i] ?? 0) - (b.rank[i] ?? 0);
    if (delta !== 0) return delta;
  }
  return a.result.key < b.result.key ? -1 : a.result.key > b.result.key ? 1 : 0;
}

function defaultSetTimer(callback: () => void, delayMs: number): TimerHandle {
  return setTimeout(callback, delayMs);
}

function defaultClearTimer(handle: TimerHandle): void {
  clearTimeout(handle as ReturnType<typeof setTimeout>);
}

export class SearchIndex {
  private active: Map<string, R2File> | null = null;
  private indexedAtMs: number | null = null;
  private buildPromise: Promise<void> | null = null;
  private buildOverlay: Map<string, R2File> | null = null;
  private timer: TimerHandle | null = null;
  private retryAttempt = 0;
  private disposed = false;

  private readonly now: () => number;
  private readonly random: () => number;
  private readonly setTimer: (callback: () => void, delayMs: number) => TimerHandle;
  private readonly clearTimer: (handle: TimerHandle) => void;
  private readonly reconcileMs: number;
  private readonly jitterMs: number;
  private readonly retryMs: readonly number[];

  constructor(private readonly source: SearchIndexSource, options: SearchIndexOptions = {}) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.setTimer = options.setTimer ?? defaultSetTimer;
    this.clearTimer = options.clearTimer ?? defaultClearTimer;
    this.reconcileMs = options.reconcileMs ?? DAY_MS;
    this.jitterMs = options.jitterMs ?? 15 * 60_000;
    this.retryMs = options.retryMs ?? DEFAULT_RETRIES;
  }

  async ensureReady(): Promise<void> {
    if (this.active) return;
    await this.startRebuild().completion;
  }

  startRebuild(): RebuildStart {
    if (this.disposed) {
      throw new Error("search index is disposed");
    }
    if (this.buildPromise) {
      return { status: "already-running", completion: this.buildPromise };
    }
    this.cancelTimer();
    this.buildOverlay = new Map();
    const completion = this.build()
      .then(() => {
        this.retryAttempt = 0;
        this.schedule(this.reconcileMs + Math.floor(this.random() * this.jitterMs));
      })
      .catch((error) => {
        this.scheduleRetry();
        throw error;
      })
      .finally(() => {
        this.buildPromise = null;
        this.buildOverlay = null;
      });
    this.buildPromise = completion;
    return { status: "started", completion };
  }

  upsert(file: R2File): void {
    this.active?.set(file.key, file);
    this.buildOverlay?.set(file.key, file);
  }

  async search(rawQuery: string, rawLimit = 50): Promise<SearchResponse> {
    await this.ensureReady();
    const query = rawQuery.trim().toLocaleLowerCase();
    const limit = Math.max(1, Math.min(100, Math.trunc(rawLimit)));
    const best: RankedResult[] = [];
    let total = 0;

    for (const file of this.active!.values()) {
      const name = basename(file.key);
      const nameRank = fuzzyRank(name.toLocaleLowerCase(), query);
      const keyRank = nameRank ? null : fuzzyRank(file.key.toLocaleLowerCase(), query);
      if (!nameRank && !keyRank) continue;
      total++;
      const slash = file.key.lastIndexOf("/");
      const ranked: RankedResult = {
        result: { ...file, name, path: slash === -1 ? "" : file.key.slice(0, slash + 1) },
        rank: nameRank ? [0, ...nameRank] : [1, ...keyRank!],
      };
      let at = best.findIndex((entry) => compareRanked(ranked, entry) < 0);
      if (at === -1) at = best.length;
      if (at < limit) {
        best.splice(at, 0, ranked);
        if (best.length > limit) best.pop();
      }
    }

    return {
      total,
      results: best.map(({ result }) => result),
      indexedAt: new Date(this.indexedAtMs!).toISOString(),
      objectCount: this.active!.size,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.cancelTimer();
  }

  private async build(): Promise<void> {
    const next = new Map<string, R2File>();
    let cursor: string | null = null;
    do {
      const page = await this.source.listObjects(cursor);
      for (const file of page.files) next.set(file.key, file);
      cursor = page.cursor;
    } while (cursor);

    // No await occurs between applying the overlay and publication, so an
    // upsert cannot interleave and be lost in JavaScript's event loop.
    for (const file of this.buildOverlay!.values()) next.set(file.key, file);
    this.active = next;
    this.indexedAtMs = this.now();
  }

  private scheduleRetry(): void {
    const index = Math.min(this.retryAttempt, this.retryMs.length - 1);
    const delay = this.retryMs[index];
    this.retryAttempt++;
    this.schedule(delay);
  }

  private schedule(delayMs: number): void {
    if (this.disposed) return;
    this.cancelTimer();
    const handle = this.setTimer(() => {
      this.timer = null;
      // Scheduled failures are handled by startRebuild's retry scheduling;
      // consume the rejection to avoid an unhandled promise.
      void this.startRebuild().completion.catch(() => undefined);
    }, delayMs);
    handle.unref?.();
    this.timer = handle;
  }

  private cancelTimer(): void {
    if (!this.timer) return;
    this.clearTimer(this.timer);
    this.timer = null;
  }
}
