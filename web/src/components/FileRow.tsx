import type { CSSProperties } from "react";
import { linkClick } from "../nav";

const DOCUMENT_EXTS = new Set(["pdf", "md", "markdown", "txt", "doc", "docx", "rtf"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"]);
// Code (js/ts/py/json/yaml/…) and archives (zip/tar/gz/…) both render
// ink-muted, which is also the fallback — no per-family sets needed.

export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot === -1 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

/**
 * CSS color for a file family: documents accent petrol, images a quiet
 * blue-gray tint, code and archives (and everything else) ink-muted.
 */
function familyColor(ext: string): string {
  if (DOCUMENT_EXTS.has(ext)) return "var(--accent)";
  if (IMAGE_EXTS.has(ext)) return "var(--tint-image)";
  return "var(--ink-muted)";
}

/**
 * Signature icon: a typeset extension badge — an inline SVG document outline
 * with the uppercase extension typeset in mono inside the fold. No icon
 * library.
 */
export function Badge({ name, isFolder }: { name: string; isFolder?: boolean }) {
  if (isFolder) {
    return (
      <svg
        width="20"
        height="24"
        viewBox="0 0 20 24"
        fill="none"
        aria-hidden="true"
        style={{ flex: "none", color: "var(--accent)" }}
      >
        <path
          d="M1.5 5.5C1.5 4.67 2.17 4 3 4h4.5l1.5 2H17c.83 0 1.5.67 1.5 1.5v11c0 .83-.67 1.5-1.5 1.5H3c-.83 0-1.5-.67-1.5-1.5v-13z"
          stroke="currentColor"
          strokeWidth="1.3"
          fill="none"
        />
      </svg>
    );
  }

  const ext = extOf(name);
  const label = ext.slice(0, 4).toUpperCase();
  const style: CSSProperties = { flex: "none", color: familyColor(ext) };
  const fontSize = label.length > 3 ? 5.4 : 6.2;

  return (
    <svg width="20" height="24" viewBox="0 0 20 24" fill="none" aria-hidden="true" style={style}>
      <path
        d="M2.5 1.5h9l6 6v15h-15v-21z"
        stroke="currentColor"
        strokeWidth="1.3"
        fill="none"
        strokeLinejoin="round"
      />
      <path d="M11.5 1.5v6h6" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinejoin="round" />
      {label && (
        <text
          x="10"
          y="17.5"
          textAnchor="middle"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          fontSize={fontSize}
          fontWeight={600}
          fill="currentColor"
        >
          {label}
        </text>
      )}
    </svg>
  );
}

export function humanizeSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = value < 10 ? 1 : 0;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

export function humanizeDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function FileRow({
  name,
  href,
  isFolder,
  size,
  lastModified,
  detail,
}: {
  name: string;
  href: string;
  isFolder: boolean;
  size?: number;
  lastModified?: string;
  detail?: string;
}) {
  return (
    <a className="row" href={href} onClick={(e) => linkClick(e, href)}>
      <span className="row-icon">
        <Badge name={name} isFolder={isFolder} />
      </span>
      <span className="row-primary">
        <span className={isFolder ? "row-name" : "row-name mono"}>{name}</span>
        {detail !== undefined && <span className="row-detail mono">{detail || "Bucket root"}</span>}
      </span>
      <span className="row-size mono">{isFolder ? "" : humanizeSize(size ?? 0)}</span>
      <span className="row-date mono">{isFolder ? "" : humanizeDate(lastModified ?? "")}</span>
    </a>
  );
}
