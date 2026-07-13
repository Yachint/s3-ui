import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { history, type HistoryEvent } from "../src/api.ts";
import { formatHistoryTimestamp, mergeHistoryResults } from "../src/historyModel.ts";
import { routeKind } from "../src/routes.ts";

const first: HistoryEvent = {
  action: "UPLOAD",
  filename: "report.pdf",
  agentUploadId: "A-K7M9Q2DX",
  key: "agent-uploads/2026/07/A-K7M9Q2DX_report.pdf",
  size: 1024,
  contentType: "application/pdf",
  occurredAt: "2026-07-13T08:30:00.000Z",
  viewUrl: "/view/agent-uploads/2026/07/A-K7M9Q2DX_report.pdf",
};

test("/history is an exact authenticated app route", () => {
  assert.equal(routeKind("/history"), "history");
  assert.equal(routeKind("/history/"), "unknown");
});

test("history requests 50 events initially and encodes an opaque cursor", async () => {
  const originalFetch = globalThis.fetch;
  const paths: string[] = [];
  globalThis.fetch = async (input) => {
    paths.push(String(input));
    return new Response(JSON.stringify({ events: [], cursor: null }), {
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await history();
    await history("id: 42/next");
    assert.deepEqual(paths, [
      "/api/history?limit=50",
      "/api/history?limit=50&cursor=id%3A+42%2Fnext",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pagination appends new events, suppresses boundary duplicates, and adopts the next cursor", () => {
  const second = { ...first, action: "OVERWRITE" as const, occurredAt: "2026-07-13T09:00:00.000Z" };
  const merged = mergeHistoryResults(
    { events: [first], cursor: "one" },
    { events: [first, second], cursor: "two" },
  );
  assert.deepEqual(merged.events, [first, second]);
  assert.equal(merged.cursor, "two");
});

test("timestamps are localized and malformed timestamps remain visible", () => {
  assert.notEqual(formatHistoryTimestamp(first.occurredAt), "");
  assert.equal(formatHistoryTimestamp("not-a-date"), "not-a-date");
});

test("History view includes accessible tabs, states, viewer links, and exact UTC metadata", async () => {
  const [historySource, tabsSource, appSource, browseSource, viewerSource] = await Promise.all([
    readFile(new URL("../src/views/History.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/AppTabs.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/App.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/views/Browse.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/views/Viewer.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(appSource, /route === "history"/);
  assert.match(tabsSource, /aria-current=.*"page"/);
  assert.match(browseSource, /<AppTabs active="browse"/);
  assert.match(historySource, /<AppTabs active="history"/);
  assert.match(historySource, /Loading History/);
  assert.match(historySource, /No agent uploads have been recorded since History was enabled/);
  assert.match(historySource, />Retry</);
  assert.match(historySource, /"Load more"/);
  assert.match(historySource, /href=\{event\.viewUrl\}/);
  assert.match(historySource, /dateTime=\{event\.occurredAt\}[\s\S]*title=\{event\.occurredAt\}/);
  for (const term of ["Action", "File", "Object key", "File details", "Upload ID", "Timestamp"]) {
    assert.match(historySource, new RegExp(`<dt className="sr-only">${term}</dt>`));
  }
  assert.match(historySource, /<dl className="history-row"/);
  assert.match(historySource, /<dd className=\{`history-action/);
  assert.match(historySource, /<dd className="history-file-name">/);
  assert.match(historySource, /<dd className="history-upload-id mono">/);
  assert.match(historySource, /<dd>[\s\S]*<time className="history-time mono"/);
  assert.doesNotMatch(historySource, /aria-label=\{labels\./);
  assert.doesNotMatch(viewerSource, /AppTabs/);
});
