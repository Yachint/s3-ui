import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { routeKind } from "../src/routes.ts";
import {
  UPLOAD_LINK_LABEL,
  UPLOAD_PATH,
  UPLOAD_RESOURCES,
  copyLabel,
  uploadExamples,
} from "../src/uploadContract.ts";

test("/upload is a public known route and is not redirected to browsing", () => {
  assert.equal(routeKind("/upload"), "upload");
  assert.notEqual(routeKind("/upload"), "unknown");
  assert.equal(routeKind("/upload/"), "unknown");
});

test("login discovery link uses the public upload route", () => {
  assert.equal(UPLOAD_PATH, "/upload");
  assert.equal(UPLOAD_LINK_LABEL, "Automated uploads");
});

test("public instructions lead with automatic upload and retain advanced operations", () => {
  const examples = uploadExamples("https://files.example.test");
  assert.match(examples.automatic, /-X POST "https:\/\/files\.example\.test\/api\/uploads"/);
  assert.match(examples.automatic, /Authorization: Bearer \$FILES_API_KEY/);
  assert.match(examples.automatic, /X-Filename: final-report\.pdf/);
  assert.doesNotMatch(examples.automatic, /api\/objects|X-Allow-Overwrite/);
  assert.match(examples.keyed, /-X PUT "https:\/\/files\.example\.test\/api\/objects\/reports\/final-report\.pdf"/);
  assert.match(examples.overwrite, /A-K7M9Q2DX_final-report\.pdf/);
  assert.match(examples.overwrite, /X-Allow-Overwrite: true/);
  assert.deepEqual(UPLOAD_RESOURCES, ["/llms.txt", "/openapi.json", "/login"]);
});

test("initial HTML advertises machine and no-JavaScript discovery", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /rel="service-desc" type="text\/plain" href="\/llms\.txt"/);
  assert.match(html, /rel="service-desc" type="application\/vnd\.oai\.openapi\+json" href="\/openapi\.json"/);
  assert.match(html, /<noscript>[\s\S]*href="\/upload"[\s\S]*Automated upload instructions/);
});

test("authenticated browse and viewer headers expose upload discovery", async () => {
  const [browse, viewer] = await Promise.all([
    readFile(new URL("../src/views/Browse.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/views/Viewer.tsx", import.meta.url), "utf8"),
  ]);
  for (const source of [browse, viewer]) {
    assert.match(source, /href="\/upload">Automated uploads<\/a>/);
  }
});

test("copy feedback changes state and is announced politely", async () => {
  assert.equal(copyLabel(false), "Copy");
  assert.equal(copyLabel(true), "Copied");
  const source = await readFile(new URL("../src/views/Upload.tsx", import.meta.url), "utf8");
  assert.match(source, /aria-live="polite"/);
});
