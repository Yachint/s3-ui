import assert from "node:assert/strict";
import test from "node:test";

import { scheduleSearch, search, type SearchResult } from "../src/api.ts";

const EMPTY_RESULT: SearchResult = {
  query: "report",
  total: 0,
  results: [],
  indexedAt: "2026-07-12T00:00:00.000Z",
  objectCount: 25,
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("search requests the global endpoint with a fixed result limit and signal", async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  let requestedPath = "";
  let requestedSignal: AbortSignal | null | undefined;

  globalThis.fetch = async (input, init) => {
    requestedPath = String(input);
    requestedSignal = init?.signal;
    return new Response(JSON.stringify({
      query: "annual report",
      total: 0,
      results: [],
      indexedAt: "2026-07-12T00:00:00.000Z",
      objectCount: 25,
    }), { headers: { "content-type": "application/json" } });
  };

  try {
    const result = await search("annual report", controller.signal);
    assert.equal(requestedPath, "/api/search?q=annual+report&limit=50");
    assert.equal(requestedSignal, controller.signal);
    assert.equal(result.objectCount, 25);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("debounces and trims a global search before starting", async () => {
  const events: string[] = [];
  const cleanup = scheduleSearch("  report  ", {
    onStart: (query) => events.push(`start:${query}`),
    onSuccess: () => events.push("success"),
    onError: () => events.push("error"),
  }, 15, async (query) => ({ ...EMPTY_RESULT, query }));

  assert.deepEqual(events, []);
  await wait(25);
  assert.deepEqual(events, ["start:report", "success"]);
  cleanup();
});

test("cleanup before debounce prevents a request, as when search is cleared", async () => {
  let requests = 0;
  const cleanup = scheduleSearch("report", {
    onStart: () => {},
    onSuccess: () => {},
    onError: () => {},
  }, 15, async () => {
    requests += 1;
    return EMPTY_RESULT;
  });

  cleanup();
  await wait(25);
  assert.equal(requests, 0);
});

test("cleanup aborts an in-flight request and suppresses its stale result", async () => {
  let capturedSignal: AbortSignal | undefined;
  let resolveRequest!: (result: SearchResult) => void;
  const delivered: SearchResult[] = [];
  const request = new Promise<SearchResult>((resolve) => { resolveRequest = resolve; });
  const cleanup = scheduleSearch("report", {
    onStart: () => {},
    onSuccess: (result) => delivered.push(result),
    onError: () => assert.fail("aborted requests must not report an error"),
  }, 0, (_query, signal) => {
    capturedSignal = signal;
    return request;
  });

  await wait(5);
  cleanup();
  assert.equal(capturedSignal?.aborted, true);
  resolveRequest(EMPTY_RESULT);
  await wait(0);
  assert.deepEqual(delivered, []);
});

test("an empty query schedules nothing, restoring ordinary folder browsing", async () => {
  let started = false;
  const cleanup = scheduleSearch("   ", {
    onStart: () => { started = true; },
    onSuccess: () => {},
    onError: () => {},
  }, 0, async () => EMPTY_RESULT);
  await wait(5);
  assert.equal(started, false);
  cleanup();
});
