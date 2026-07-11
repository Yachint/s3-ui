import assert from "node:assert/strict";
import test from "node:test";

import { DOCUMENT_EXTS, TEXT_EXTS, extOf } from "../src/fileTypes.ts";

test("XML is a first-class document with a plain-text preview", () => {
  assert.equal(extOf("report.XML"), "xml");
  assert.equal(DOCUMENT_EXTS.has("xml"), true);
  assert.equal(TEXT_EXTS.has("xml"), true);
});

test("report extensions remain case-insensitive and extensionless names stay extensionless", () => {
  assert.equal(extOf("brief.MarkDown"), "markdown");
  assert.equal(extOf(".env"), "env");
  assert.equal(extOf("report"), "");
});
