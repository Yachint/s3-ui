import { useEffect, useRef, useState } from "react";
import { getCachedList, list, scheduleSearch, type ListResult, type SearchResult } from "../api";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { ThemeToggle } from "../components/ThemeToggle";
import { LogoutButton } from "../components/LogoutButton";
import { FileRow } from "../components/FileRow";
import { AppTabs } from "../components/AppTabs";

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

function mergeListResults(current: ListResult, next: ListResult): ListResult {
  const folders = [...current.folders];
  const knownFolders = new Set(folders);
  for (const folder of next.folders) {
    if (!knownFolders.has(folder)) {
      knownFolders.add(folder);
      folders.push(folder);
    }
  }

  const files = [...current.files];
  const knownFiles = new Set(files.map((file) => file.key));
  for (const file of next.files) {
    if (!knownFiles.has(file.key)) {
      knownFiles.add(file.key);
      files.push(file);
    }
  }

  return { prefix: next.prefix, folders, files, cursor: next.cursor };
}

export function Browse({ prefix }: { prefix: string }) {
  const [data, setData] = useState<ListResult | null>(() => getCachedList(prefix) ?? null);
  const [loading, setLoading] = useState(!getCachedList(prefix));
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);
  const [searchingAll, setSearchingAll] = useState(false);
  const [searchError, setSearchError] = useState("");
  const generationRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    generationRef.current += 1;
    const cached = getCachedList(prefix);
    setData(cached ?? null);
    setLoading(!cached);
    setLoadingMore(false);
    setError("");
    setQuery("");
    setDebouncedQuery("");
    setSearchResult(null);
    setSearchingAll(false);
    setSearchError("");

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
    setSearchResult(null);
    setSearchError("");
    setSearchingAll(false);
    const generation = generationRef.current;
    if (!query.trim()) setDebouncedQuery("");
    return scheduleSearch(query, {
      onStart: (trimmedQuery) => {
        if (generationRef.current === generation) {
          setDebouncedQuery(trimmedQuery);
          setSearchingAll(true);
        }
      },
      onSuccess: (result) => {
        if (generationRef.current === generation) {
          setSearchResult(result);
          setSearchingAll(false);
        }
      },
      onError: (err) => {
        if (generationRef.current === generation) {
          setSearchError(err instanceof Error ? err.message : "Search failed");
          setSearchingAll(false);
        }
      },
    });
  }, [query, prefix]);

  useEffect(() => {
    const rootLabel = prefix ? folderName(prefix) : "discord-storage";
    document.title = `s3-ui — ${rootLabel}`;
  }, [prefix]);

  async function loadMore() {
    if (!data?.cursor) return;
    const generation = generationRef.current;
    setLoadingMore(true);
    try {
      const more = await list(prefix, data.cursor);
      if (generationRef.current !== generation) return;
      setData((prev) => (prev ? mergeListResults(prev, more) : more));
    } catch (err) {
      if (generationRef.current === generation) {
        setError(err instanceof Error ? err.message : "Failed to load more");
      }
    } finally {
      if (generationRef.current === generation) setLoadingMore(false);
    }
  }

  const searchActive = query.trim().length > 0;
  const normalizedQuery = query.trim();
  const searchPending = searchActive
    && !searchError
    && (searchingAll || searchResult?.query !== normalizedQuery);
  const isEmpty = data && data.folders.length === 0 && data.files.length === 0;
  const noResults = Boolean(debouncedQuery && searchResult && searchResult.total === 0);

  return (
    <div className="page">
      <div className="top-bar">
        <Breadcrumbs prefix={prefix} />
        <div className="top-bar-actions">
          <a className="btn btn-quiet upload-nav-link" href="/upload">Automated uploads</a>
          <ThemeToggle />
          <LogoutButton />
        </div>
      </div>

      <AppTabs active="browse" />

      <div className="browse-search" role="search">
        <label className="sr-only" htmlFor="browse-search-input">Search all files</label>
        <input
          id="browse-search-input"
          className="browse-search-input"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search all files…"
          autoComplete="off"
        />
        {query && (
          <button type="button" className="browse-search-clear" onClick={() => setQuery("")} aria-label="Clear search">
            Clear
          </button>
        )}
      </div>

      <div className="search-status" role="status" aria-live="polite" aria-busy={searchPending}>
        {searchPending
          ? <><span className="search-spinner" aria-hidden="true" />{searchingAll ? `Searching all files for “${debouncedQuery}”…` : "Preparing search…"}</>
          : searchResult
            ? `${searchResult.total} result${searchResult.total === 1 ? "" : "s"} for “${searchResult.query}”${searchResult.total > searchResult.results.length ? `; showing first ${searchResult.results.length}` : ""}`
            : ""}
      </div>
      {searchError && <p className="error-line search-error" role="alert">Could not search the bucket. {searchError}</p>}

      {!searchActive && loading && <p className="loading-state">Loading…</p>}
      {!searchActive && !loading && error && <p className="error-line">{error}</p>}

      {searchActive ? (
        <>
          {noResults && <p className="empty-state">No files match “{searchResult?.query}”.</p>}
          {searchResult && searchResult.results.length > 0 && (
            <div className="listing search-listing">
              {searchResult.results.map((file) => (
                <FileRow
                  key={file.key}
                  name={file.name}
                  detail={file.path}
                  href={keyToPath(file.key)}
                  isFolder={false}
                  size={file.size}
                  lastModified={file.lastModified}
                />
              ))}
            </div>
          )}
        </>
      ) : !loading && data && (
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

          {data.cursor && !searchActive && (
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
