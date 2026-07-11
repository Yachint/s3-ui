import { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { ApiError, presign, raw } from "../api";
import { ViewerBreadcrumbs } from "../components/Breadcrumbs";
import { ThemeToggle } from "../components/ThemeToggle";
import { Badge, extOf } from "../components/FileRow";

const PDF_EXTS = new Set(["pdf"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"]);
const MARKDOWN_EXTS = new Set(["md", "markdown"]);
const TEXT_EXTS = new Set([
  "txt",
  "json",
  "csv",
  "log",
  "js",
  "ts",
  "jsx",
  "tsx",
  "py",
  "yaml",
  "yml",
  "toml",
  "html",
  "css",
  "sh",
]);

type Status =
  | { kind: "loading" }
  | { kind: "pdf"; url: string }
  | { kind: "image"; url: string }
  | { kind: "markdown"; html: string }
  | { kind: "text"; content: string }
  | { kind: "unsupported" }
  | { kind: "toolarge" }
  | { kind: "error"; message: string };

function splitKey(key: string): { parentPrefix: string; filename: string } {
  const idx = key.lastIndexOf("/");
  if (idx === -1) return { parentPrefix: "", filename: key };
  return { parentPrefix: key.slice(0, idx + 1), filename: key.slice(idx + 1) };
}

export function Viewer({ objectKey }: { objectKey: string }) {
  const { parentPrefix, filename } = splitKey(objectKey);
  const ext = extOf(filename);
  const [status, setStatus] = useState<Status>({ kind: "loading" });

  useEffect(() => {
    document.title = `s3-ui — ${filename}`;
  }, [filename]);

  useEffect(() => {
    let cancelled = false;
    setStatus({ kind: "loading" });

    async function load() {
      try {
        if (PDF_EXTS.has(ext)) {
          const { url } = await presign(objectKey, "inline");
          if (!cancelled) setStatus({ kind: "pdf", url });
          return;
        }
        if (IMAGE_EXTS.has(ext)) {
          const { url } = await presign(objectKey, "inline");
          if (!cancelled) setStatus({ kind: "image", url });
          return;
        }
        if (MARKDOWN_EXTS.has(ext)) {
          const text = await raw(objectKey);
          const html = DOMPurify.sanitize(await marked.parse(text));
          if (!cancelled) setStatus({ kind: "markdown", html });
          return;
        }
        if (TEXT_EXTS.has(ext)) {
          const text = await raw(objectKey);
          if (!cancelled) setStatus({ kind: "text", content: text });
          return;
        }
        if (!cancelled) setStatus({ kind: "unsupported" });
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 413) {
          setStatus({ kind: "toolarge" });
        } else {
          setStatus({ kind: "error", message: err instanceof Error ? err.message : "Failed to load" });
        }
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [objectKey, ext]);

  async function handleDownload() {
    try {
      const { url } = await presign(objectKey, "attachment");
      window.open(url, "_blank");
    } catch {
      // best-effort; leave user on the page
    }
  }

  return (
    <div className="page">
      <div className="viewer-header">
        <div className="viewer-header-main">
          <ViewerBreadcrumbs parentPrefix={parentPrefix} filename={filename} />
        </div>
        <div className="top-bar-actions">
          <ThemeToggle />
          <button type="button" className="btn" onClick={handleDownload}>
            Download
          </button>
        </div>
      </div>

      {status.kind === "loading" && <p className="loading-state">Loading…</p>}

      {status.kind === "pdf" && (
        <iframe title={filename} src={status.url} className="viewer-frame" />
      )}

      {status.kind === "image" && (
        <div className="viewer-image-wrap">
          <img src={status.url} alt={filename} />
        </div>
      )}

      {status.kind === "markdown" && (
        <div className="prose" dangerouslySetInnerHTML={{ __html: status.html }} />
      )}

      {status.kind === "text" && <pre className="viewer-pre">{status.content}</pre>}

      {status.kind === "toolarge" && (
        <div className="viewer-noop">
          <Badge name={filename} />
          <span className="viewer-filename mono">{filename}</span>
          <p>Too large to preview — download instead.</p>
          <button type="button" className="btn btn-primary" onClick={handleDownload}>
            Download
          </button>
        </div>
      )}

      {status.kind === "unsupported" && (
        <div className="viewer-noop">
          <Badge name={filename} />
          <span className="viewer-filename mono">{filename}</span>
          <p>No preview for this type</p>
          <button type="button" className="btn btn-primary" onClick={handleDownload}>
            Download
          </button>
        </div>
      )}

      {status.kind === "error" && (
        <div className="viewer-noop">
          <Badge name={filename} />
          <span className="viewer-filename mono">{filename}</span>
          <p>{status.message}</p>
          <button type="button" className="btn btn-primary" onClick={handleDownload}>
            Download
          </button>
        </div>
      )}
    </div>
  );
}
