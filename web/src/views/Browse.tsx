import { useEffect, useState } from "react";
import { getCachedList, list, logout, type ListResult } from "../api";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { ThemeToggle } from "../components/ThemeToggle";
import { FileRow } from "../components/FileRow";
import { navigate } from "../nav";

function folderName(fullPrefix: string): string {
  const trimmed = fullPrefix.replace(/\/$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] ?? fullPrefix;
}

function fileName(key: string): string {
  const parts = key.split("/");
  return parts[parts.length - 1] ?? key;
}

function prefixToPath(prefix: string): string {
  const segments = prefix.split("/").filter(Boolean).map(encodeURIComponent);
  return `/b/${segments.join("/")}${segments.length ? "/" : ""}`;
}

function keyToPath(key: string): string {
  const segments = key.split("/").filter(Boolean).map(encodeURIComponent);
  return `/view/${segments.join("/")}`;
}

export function Browse({ prefix }: { prefix: string }) {
  const [data, setData] = useState<ListResult | null>(() => getCachedList(prefix) ?? null);
  const [loading, setLoading] = useState(!getCachedList(prefix));
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const cached = getCachedList(prefix);
    setData(cached ?? null);
    setLoading(!cached);
    setError("");

    list(prefix)
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [prefix]);

  useEffect(() => {
    const rootLabel = prefix ? folderName(prefix) : "discord-storage";
    document.title = `s3-ui — ${rootLabel}`;
  }, [prefix]);

  async function loadMore() {
    if (!data?.cursor) return;
    setLoadingMore(true);
    try {
      const more = await list(prefix, data.cursor);
      setData((prev) =>
        prev
          ? {
              prefix: more.prefix,
              folders: [...prev.folders, ...more.folders],
              files: [...prev.files, ...more.files],
              cursor: more.cursor,
            }
          : more
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load more");
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleLogout() {
    try {
      await logout();
    } catch (err) {
      // Navigate away regardless, but surface the failure — a failed logout
      // means the session cookie was NOT invalidated.
      console.error("Logout failed; session cookie may still be valid:", err);
    }
    navigate("/login");
  }

  const isEmpty = data && data.folders.length === 0 && data.files.length === 0;

  return (
    <div className="page">
      <div className="top-bar">
        <Breadcrumbs prefix={prefix} />
        <div className="top-bar-actions">
          <ThemeToggle />
          <button type="button" className="btn btn-quiet" onClick={handleLogout}>
            Log out
          </button>
        </div>
      </div>

      {loading && <p className="loading-state">Loading…</p>}
      {!loading && error && <p className="error-line">{error}</p>}

      {!loading && data && (
        <>
          {isEmpty ? (
            <p className="empty-state">Nothing here yet — agents can upload with the API.</p>
          ) : (
            <div className="listing">
              {data.folders.map((folder) => (
                <FileRow
                  key={folder}
                  name={folderName(folder)}
                  href={prefixToPath(folder)}
                  isFolder
                />
              ))}
              {data.files.map((file) => (
                <FileRow
                  key={file.key}
                  name={fileName(file.key)}
                  href={keyToPath(file.key)}
                  isFolder={false}
                  size={file.size}
                  lastModified={file.lastModified}
                />
              ))}
            </div>
          )}

          {data.cursor && (
            <div className="load-more">
              <button type="button" className="btn" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
