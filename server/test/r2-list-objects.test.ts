import assert from "node:assert/strict";
import test from "node:test";
import { R2Client } from "../src/r2.js";

test("listObjects omits delimiter, requests 1000 keys, and parses continuation", async () => {
  let requested = "";
  const r2 = new R2Client({
    r2AccountId: "account",
    r2AccessKeyId: "access",
    r2SecretAccessKey: "secret",
    r2Bucket: "bucket",
  } as any);
  (r2 as any).client = {
    async fetch(url: string) {
      requested = url;
      return new Response(`<?xml version="1.0"?><ListBucketResult>
        <IsTruncated>true</IsTruncated><NextContinuationToken>next token</NextContinuationToken>
        <Contents><Key>one/a.pdf</Key><Size>12</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>
        <Contents><Key>two/b.pdf</Key><Size>34</Size><LastModified>2026-01-02T00:00:00Z</LastModified></Contents>
      </ListBucketResult>`);
    },
  };
  const page = await r2.listObjects("old token");
  const url = new URL(requested);
  assert.equal(url.searchParams.get("delimiter"), null);
  assert.equal(url.searchParams.get("max-keys"), "1000");
  assert.equal(url.searchParams.get("continuation-token"), "old token");
  assert.equal(page.cursor, "next token");
  assert.deepEqual(page.files.map((entry) => entry.key), ["one/a.pdf", "two/b.pdf"]);
});

test("put signs create and overwrite preconditions", async () => {
  const r2 = new R2Client({
    r2AccountId: "account", r2AccessKeyId: "access", r2SecretAccessKey: "secret", r2Bucket: "bucket",
  } as any);
  const signedHeaders: Headers[] = [];
  (r2 as any).client = {
    async sign(url: string, init: RequestInit) {
      signedHeaders.push(new Headers(init.headers));
      return new Request(url, init);
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 200 });
  try {
    await r2.put("one.txt", new Uint8Array([1]), "text/plain", 1, { ifNoneMatch: true });
    await r2.put("one.txt", new Uint8Array([2]), "text/plain", 1, { ifMatch: '"etag-1"' });
    await r2.put("one.txt", new Uint8Array([3]), "text/plain", 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(signedHeaders[0].get("if-none-match"), "*");
  assert.equal(signedHeaders[0].get("if-match"), null);
  assert.equal(signedHeaders[1].get("if-match"), '"etag-1"');
  assert.equal(signedHeaders[1].get("if-none-match"), null);
  assert.equal(signedHeaders[2].get("if-match"), null);
  assert.equal(signedHeaders[2].get("if-none-match"), null);
});
