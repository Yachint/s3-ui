import assert from "node:assert/strict";
import test from "node:test";
import { SearchIndex, type TimerHandle } from "../src/searchIndex.js";
import type { R2File, R2ObjectPage } from "../src/r2.js";

const file = (key: string, size = 1): R2File => ({
  key,
  size,
  lastModified: "2026-01-01T00:00:00.000Z",
});

class FakeTimers {
  scheduled: Array<{ callback: () => void; delay: number; handle: TimerHandle & { unrefed: boolean } }> = [];
  set = (callback: () => void, delay: number): TimerHandle => {
    const handle = { unrefed: false, unref() { this.unrefed = true; } };
    this.scheduled.push({ callback, delay, handle });
    return handle;
  };
  clear = (handle: TimerHandle): void => {
    this.scheduled = this.scheduled.filter((entry) => entry.handle !== handle);
  };
  runNext(): void {
    const next = this.scheduled.shift();
    assert.ok(next, "expected a scheduled timer");
    next.callback();
  }
}

test("builds all pages once for concurrent cold searches", async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const source = {
    async listObjects(cursor?: string | null): Promise<R2ObjectPage> {
      calls++;
      if (!cursor) {
        await gate;
        return { files: [file("a/alpha.pdf")], cursor: "next" };
      }
      return { files: [file("b/beta.pdf")], cursor: null };
    },
  };
  const timers = new FakeTimers();
  const index = new SearchIndex(source, { setTimer: timers.set, clearTimer: timers.clear, jitterMs: 0 });
  const first = index.search("alpha");
  const second = index.search("beta");
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(calls, 2);
  assert.equal(a.objectCount, 2);
  assert.equal(b.results[0].key, "b/beta.pdf");
  assert.equal(timers.scheduled.length, 1);
  assert.equal(timers.scheduled[0].handle.unrefed, true);
  index.dispose();
});

test("retains the published index when reconciliation fails and schedules retries", async () => {
  let fail = false;
  const source = { async listObjects(): Promise<R2ObjectPage> {
    if (fail) throw new Error("upstream");
    return { files: [file("stable.pdf")], cursor: null };
  } };
  const timers = new FakeTimers();
  const index = new SearchIndex(source, {
    setTimer: timers.set,
    clearTimer: timers.clear,
    retryMs: [10, 20, 30, 40],
    jitterMs: 0,
  });
  await index.ensureReady();
  fail = true;
  await assert.rejects(index.startRebuild().completion, /upstream/);
  assert.equal((await index.search("stable")).total, 1);
  assert.equal(timers.scheduled[0].delay, 10);
  index.dispose();
});

test("merges uploads that complete while a rebuild is in flight", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let builds = 0;
  const source = { async listObjects(): Promise<R2ObjectPage> {
    builds++;
    if (builds === 2) await gate;
    return { files: [file("old.pdf")], cursor: null };
  } };
  const timers = new FakeTimers();
  const index = new SearchIndex(source, { setTimer: timers.set, clearTimer: timers.clear, jitterMs: 0 });
  await index.ensureReady();
  const rebuild = index.startRebuild().completion;
  index.upsert(file("new/upload.pdf", 99));
  release();
  await rebuild;
  const result = await index.search("upload");
  assert.equal(result.results[0].size, 99);
  assert.equal(result.objectCount, 2);
  index.dispose();
});

test("ranks basename before path and exact, prefix, substring, subsequence deterministically", async () => {
  const source = { async listObjects(): Promise<R2ObjectPage> { return {
    files: [
      file("z/report.pdf"),
      file("report.pdf/filler.txt"),
      file("a/report.pdf-old"),
      file("a/my-report.pdf"),
      file("a/rxxexpxoxrxt.pdf"),
      file("a/REPORT.PDF"),
    ], cursor: null,
  }; } };
  const index = new SearchIndex(source, { setTimer: () => ({}), clearTimer: () => {}, jitterMs: 0 });
  const response = await index.search("report.pdf", 100);
  assert.deepEqual(response.results.map((item) => item.key), [
    "a/REPORT.PDF",
    "z/report.pdf",
    "a/report.pdf-old",
    "a/my-report.pdf",
    "a/rxxexpxoxrxt.pdf",
    "report.pdf/filler.txt",
  ]);
  index.dispose();
});

test("counts every match while retaining only bounded top-K results", async () => {
  const source = { async listObjects(): Promise<R2ObjectPage> { return {
    files: Array.from({ length: 150 }, (_, i) => file(`dir/result-${String(i).padStart(3, "0")}.pdf`)),
    cursor: null,
  }; } };
  const index = new SearchIndex(source, { setTimer: () => ({}), clearTimer: () => {}, jitterMs: 0 });
  const response = await index.search("result", 500);
  assert.equal(response.total, 150);
  assert.equal(response.results.length, 100);
  assert.equal(response.results[0].name, "result-000.pdf");
  index.dispose();
});

test("write-through upsert replaces metadata in an active index", async () => {
  const source = { async listObjects(): Promise<R2ObjectPage> {
    return { files: [file("paper.pdf", 1)], cursor: null };
  } };
  const index = new SearchIndex(source, { setTimer: () => ({}), clearTimer: () => {}, jitterMs: 0 });
  await index.ensureReady();
  index.upsert(file("paper.pdf", 42));
  assert.equal((await index.search("paper")).results[0].size, 42);
  index.dispose();
});

test("dispose during a successful in-flight rebuild prevents later scheduling", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const source = { async listObjects(): Promise<R2ObjectPage> {
    await gate;
    return { files: [file("paper.pdf")], cursor: null };
  } };
  const timers = new FakeTimers();
  const index = new SearchIndex(source, { setTimer: timers.set, clearTimer: timers.clear });
  const rebuild = index.startRebuild().completion;
  index.dispose();
  release();
  await rebuild;
  assert.equal(timers.scheduled.length, 0);
  assert.throws(() => index.startRebuild(), /disposed/);
});

test("dispose during a failed in-flight rebuild prevents retry scheduling", async () => {
  let reject!: (error: Error) => void;
  const gate = new Promise<R2ObjectPage>((_resolve, rejectPromise) => { reject = rejectPromise; });
  const source = { listObjects: () => gate };
  const timers = new FakeTimers();
  const index = new SearchIndex(source, { setTimer: timers.set, clearTimer: timers.clear });
  const rebuild = index.startRebuild().completion;
  index.dispose();
  reject(new Error("failed"));
  await assert.rejects(rebuild, /failed/);
  assert.equal(timers.scheduled.length, 0);
});

test("failed scheduled rebuilds progress through retries and replace prior timers", async () => {
  let fail = false;
  const source = { async listObjects(): Promise<R2ObjectPage> {
    if (fail) throw new Error("failed");
    return { files: [file("paper.pdf")], cursor: null };
  } };
  const timers = new FakeTimers();
  const index = new SearchIndex(source, {
    setTimer: timers.set,
    clearTimer: timers.clear,
    retryMs: [60_000, 300_000, 1_800_000, 3_600_000],
    jitterMs: 0,
  });
  await index.ensureReady();
  assert.equal(timers.scheduled.length, 1);
  fail = true;

  for (const expected of [60_000, 300_000, 1_800_000, 3_600_000, 3_600_000]) {
    timers.runNext();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(timers.scheduled.length, 1, "old timer must be replaced, not accumulated");
    assert.equal(timers.scheduled[0].delay, expected);
  }
  index.dispose();
  assert.equal(timers.scheduled.length, 0);
});
