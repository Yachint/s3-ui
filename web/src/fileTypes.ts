export const PDF_EXTS = new Set(["pdf"]);
export const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"]);
export const MARKDOWN_EXTS = new Set(["md", "markdown"]);
export const TEXT_EXTS = new Set([
  "txt",
  "xml",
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

export const DOCUMENT_EXTS = new Set([
  "pdf",
  "md",
  "markdown",
  "txt",
  "xml",
  "doc",
  "docx",
  "rtf",
]);

export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot === -1 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}
