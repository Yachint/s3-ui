// All R2 I/O goes through this module, using aws4fetch (NOT the AWS SDK — the
// SDK adds default x-amz-checksum-* headers that R2 rejects, and is ~10MB
// vs aws4fetch's ~6KB).

import { AwsClient, AwsV4Signer } from "aws4fetch";
import { XMLParser } from "fast-xml-parser";
import type { Config } from "./config.js";

export class R2Error extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "R2Error";
    this.status = status;
  }
}

export interface R2File {
  key: string;
  size: number;
  lastModified: string;
}

export interface R2ListResult {
  folders: string[];
  files: R2File[];
  cursor: string | null;
}

export interface R2ObjectPage {
  files: R2File[];
  cursor: string | null;
}

export interface PresignOptions {
  disposition?: "inline" | "attachment";
  contentType?: string;
  expires?: number;
}

export interface HeadResult {
  exists: boolean;
  size: number | null;
  contentType: string | null;
  etag: string | null;
}

const xmlParser = new XMLParser({ ignoreAttributes: true });

// Normalizes fast-xml-parser's "single item is not wrapped in an array" quirk.
function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

// Extra chars encodeURIComponent leaves alone that AWS SigV4 canonical
// encoding requires to be percent-escaped too.
function rfc3986(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

// Encode a full object key path-segment-by-segment (keys may contain spaces
// or other characters that must not leak "/" semantics into a segment).
function encodeKeyPath(key: string): string {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

const EXTENSION_MIME: Record<string, string> = {
  pdf: "application/pdf",
  md: "text/markdown",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  txt: "text/plain",
  xml: "application/xml",
  json: "application/json",
  csv: "text/csv",
  html: "text/html",
  js: "text/javascript",
  ts: "application/typescript",
  py: "text/x-python",
  yaml: "application/yaml",
  yml: "application/yaml",
  toml: "application/toml",
  zip: "application/zip",
};

export function guessContentType(key: string): string {
  const idx = key.lastIndexOf(".");
  if (idx === -1 || idx === key.length - 1) return "application/octet-stream";
  const ext = key.slice(idx + 1).toLowerCase();
  return EXTENSION_MIME[ext] ?? "application/octet-stream";
}

// RFC 5987 encoding for Content-Disposition filename* — plus a sanitized
// ASCII fallback for the plain `filename=` parameter.
function contentDispositionValue(
  disposition: "inline" | "attachment",
  key: string
): string {
  if (disposition === "inline") return "inline";
  const filename = key.split("/").pop() || "download";
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
  const encoded = encodeURIComponent(filename).replace(/\*/g, "%2A");
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export class R2Client {
  private client: AwsClient;
  private baseUrl: string;
  private accountId: string;
  private accessKeyId: string;
  private secretAccessKey: string;

  constructor(config: Config) {
    this.accountId = config.r2AccountId;
    this.accessKeyId = config.r2AccessKeyId;
    this.secretAccessKey = config.r2SecretAccessKey;
    this.client = new AwsClient({
      accessKeyId: config.r2AccessKeyId,
      secretAccessKey: config.r2SecretAccessKey,
      region: "auto",
      service: "s3",
    });
    this.baseUrl = `https://${config.r2AccountId}.r2.cloudflarestorage.com/${config.r2Bucket}`;
  }

  private objectUrl(key: string): string {
    return `${this.baseUrl}/${encodeKeyPath(key)}`;
  }

  // R2 error XML can echo credentials back (e.g. <AWSAccessKeyId> or a
  // Credential= scope in signature-mismatch errors). Redact those patterns
  // and truncate hard before the body ever reaches a log line. These bodies
  // are for server logs only — never send them to clients.
  private async readErrorBody(res: Response): Promise<string> {
    try {
      const text = await res.text();
      const redacted = text
        .replace(
          /<AWSAccessKeyId>[^<]*<\/AWSAccessKeyId>/gi,
          "<AWSAccessKeyId>[redacted]</AWSAccessKeyId>"
        )
        .replace(/(Credential=)[^,&\s"'<]+/gi, "$1[redacted]")
        .replace(/(AccessKeyId['":\s=]+)[A-Za-z0-9/+]{16,}/g, "$1[redacted]");
      return redacted.slice(0, 200);
    } catch {
      return "";
    }
  }

  async list(prefix: string, cursor?: string | null): Promise<R2ListResult> {
    const params = [
      ["list-type", "2"],
      ["delimiter", "/"],
      ["max-keys", "1000"],
      ["prefix", prefix],
    ];
    if (cursor) params.push(["continuation-token", cursor]);
    const qs = params
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    const url = `${this.baseUrl}/?${qs}`;

    const res = await this.client.fetch(url, { method: "GET" });
    if (!res.ok) {
      throw new R2Error(res.status, await this.readErrorBody(res));
    }
    const xml = await res.text();
    const parsed = xmlParser.parse(xml);
    const result = parsed?.ListBucketResult ?? {};

    const contents = asArray(result.Contents);
    const commonPrefixes = asArray(result.CommonPrefixes);

    const folders = commonPrefixes
      .map((p: any) => (typeof p === "object" ? p.Prefix : p))
      .filter((p: unknown): p is string => typeof p === "string" && p.length > 0);

    const files: R2File[] = contents
      .map((c: any) => ({
        key: String(c.Key),
        size: Number(c.Size),
        lastModified: String(c.LastModified),
      }))
      // exclude the zero-byte "directory marker" object equal to the prefix itself
      .filter((f) => f.key !== prefix);

    const isTruncated =
      result.IsTruncated === true || result.IsTruncated === "true";
    const cursorOut = isTruncated
      ? (result.NextContinuationToken ?? null)
      : null;

    return { folders, files, cursor: cursorOut };
  }

  // Lists every object (including objects below nested prefixes) one page at a
  // time. Delimiter must be omitted: supplying "/" would collapse nested keys
  // into CommonPrefixes and make a bucket-wide index incomplete.
  async listObjects(cursor?: string | null): Promise<R2ObjectPage> {
    const params: [string, string][] = [
      ["list-type", "2"],
      ["max-keys", "1000"],
    ];
    if (cursor) params.push(["continuation-token", cursor]);
    const qs = params
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    const res = await this.client.fetch(`${this.baseUrl}/?${qs}`, { method: "GET" });
    if (!res.ok) {
      throw new R2Error(res.status, await this.readErrorBody(res));
    }

    const parsed = xmlParser.parse(await res.text());
    const result = parsed?.ListBucketResult ?? {};
    const files: R2File[] = asArray(result.Contents).map((c: any) => ({
      key: String(c.Key),
      size: Number(c.Size),
      lastModified: String(c.LastModified),
    }));
    const isTruncated = result.IsTruncated === true || result.IsTruncated === "true";
    if (isTruncated && !result.NextContinuationToken) {
      throw new R2Error(502, "truncated listing missing continuation token");
    }
    return {
      files,
      cursor: isTruncated ? String(result.NextContinuationToken) : null,
    };
  }

  async presign(
    key: string,
    opts: PresignOptions = {}
  ): Promise<string> {
    const disposition = opts.disposition ?? "inline";
    const expires = opts.expires ?? 300;

    const params: [string, string][] = [
      ["X-Amz-Expires", String(expires)],
      ["response-content-disposition", contentDispositionValue(disposition, key)],
    ];
    if (opts.contentType) {
      params.push(["response-content-type", opts.contentType]);
    }
    const qs = params
      .map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`)
      .join("&");
    const rawUrl = `${this.objectUrl(key)}?${qs}`;

    const signer = new AwsV4Signer({
      method: "GET",
      url: rawUrl,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      region: "auto",
      service: "s3",
      signQuery: true,
    });
    const { url } = await signer.sign();

    // aws4fetch mutates the URL's query string through URLSearchParams,
    // which re-serializes ALL params using application/x-www-form-urlencoded
    // (turning spaces into "+"). The signature itself is computed correctly
    // (decoded value re-encoded via encodeURIComponent), so we rebuild the
    // final query string the same way to keep the wire request consistent
    // with what was actually signed.
    const fixedPairs: string[] = [];
    for (const [k, v] of url.searchParams) {
      fixedPairs.push(`${rfc3986(k)}=${rfc3986(v)}`);
    }
    return `${url.origin}${url.pathname}?${fixedPairs.join("&")}`;
  }

  async head(key: string): Promise<HeadResult> {
    const res = await this.client.fetch(this.objectUrl(key), { method: "HEAD" });
    if (res.status === 404) {
      return { exists: false, size: null, contentType: null, etag: null };
    }
    if (!res.ok) {
      throw new R2Error(res.status, await this.readErrorBody(res));
    }
    const size = res.headers.get("content-length");
    const contentType = res.headers.get("content-type");
    return {
      exists: true,
      size: size !== null ? Number(size) : null,
      contentType,
      etag: res.headers.get("etag"),
    };
  }

  async get(key: string): Promise<Response> {
    return this.client.fetch(this.objectUrl(key), { method: "GET" });
  }

  async put(
    key: string,
    body: ReadableStream | ArrayBuffer | Uint8Array | null,
    contentType: string,
    contentLength: number,
    options: { ifNoneMatch?: boolean; ifMatch?: string } = {}
  ): Promise<void> {
    const url = this.objectUrl(key);
    const headers: Record<string, string> = {
      "content-type": contentType,
      "content-length": String(contentLength),
    };
    if (options.ifNoneMatch) headers["if-none-match"] = "*";
    if (options.ifMatch) headers["if-match"] = options.ifMatch;
    const signed = await this.client.sign(url, {
      method: "PUT",
      headers,
      body: body as BodyInit | null,
    });
    const res = await fetch(signed);
    if (!res.ok) {
      throw new R2Error(res.status, await this.readErrorBody(res));
    }
  }
}
