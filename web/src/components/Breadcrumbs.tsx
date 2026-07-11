import { linkClick } from "../nav";

const BUCKET_NAME = "discord-storage";

/**
 * Renders a mono breadcrumb trail: `discord-storage / papers / 2024 /`
 * Each segment (including the bucket root) links to `/b/<prefix>`.
 *
 * `prefix` is the current folder prefix (may be "" for root), e.g. "papers/2024/".
 */
export function Breadcrumbs({ prefix }: { prefix: string }) {
  const segments = prefix.split("/").filter(Boolean);

  let accumulated = "";
  const crumbs = segments.map((segment, i) => {
    accumulated += `${segment}/`;
    const href = `/b/${accumulated
      .split("/")
      .filter(Boolean)
      .map(encodeURIComponent)
      .join("/")}/`;
    const isLast = i === segments.length - 1;
    return { segment, href, isLast };
  });

  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      <a href="/b/" onClick={(e) => linkClick(e, "/b/")}>
        {BUCKET_NAME}
      </a>
      {crumbs.map((c) => (
        <span key={c.href}>
          <span className="sep">/</span>
          {c.isLast ? (
            <span className="current">{c.segment}</span>
          ) : (
            <a href={c.href} onClick={(e) => linkClick(e, c.href)}>
              {c.segment}
            </a>
          )}
        </span>
      ))}
      <span className="sep">/</span>
    </nav>
  );
}

/**
 * Breadcrumb trail for the viewer: same trail as the parent folder, plus the
 * filename as the (non-clickable) current segment.
 */
export function ViewerBreadcrumbs({ parentPrefix, filename }: { parentPrefix: string; filename: string }) {
  const segments = parentPrefix.split("/").filter(Boolean);

  let accumulated = "";
  const crumbs = segments.map((segment) => {
    accumulated += `${segment}/`;
    const href = `/b/${accumulated
      .split("/")
      .filter(Boolean)
      .map(encodeURIComponent)
      .join("/")}/`;
    return { segment, href };
  });

  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      <a href="/b/" onClick={(e) => linkClick(e, "/b/")}>
        {BUCKET_NAME}
      </a>
      {crumbs.map((c) => (
        <span key={c.href}>
          <span className="sep">/</span>
          <a href={c.href} onClick={(e) => linkClick(e, c.href)}>
            {c.segment}
          </a>
        </span>
      ))}
      <span className="sep">/</span>
      <span className="current mono">{filename}</span>
    </nav>
  );
}
