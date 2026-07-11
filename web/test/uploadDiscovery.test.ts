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
  assert.equal(UPLOAD_LINK_LABEL, "Automated upload instructions");
});

test("public instructions match the create and overwrite contract", () => {
  const examples = uploadExamples("https://files.example.test");
  assert.match(examples.create, /curl --globoff -sS -X PUT/);
  assert.match(examples.create, /Authorization: Bearer \$FILES_API_KEY/);
  assert.match(examples.create, /Content-Type: application\/pdf/);
  assert.doesNotMatch(examples.create, /X-Allow-Overwrite/);
  assert.match(examples.overwrite, /A-K7M9Q2DX_final-report\.pdf/);
  assert.match(examples.overwrite, /X-Allow-Overwrite: true/);
  assert.deepEqual(UPLOAD_RESOURCES, ["/llms.txt", "/openapi.json", "/login"]);
});

test("copy feedback changes state and is announced politely", async () => {
  assert.equal(copyLabel(false), "Copy");
  assert.equal(copyLabel(true), "Copied");
  const source = await readFile(new URL("../src/views/Upload.tsx", import.meta.url), "utf8");
  assert.match(source, /aria-live="polite"/);
});
