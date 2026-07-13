import { useEffect, useRef, useState } from "react";
import { history, type HistoryResult } from "../api";
import { AppTabs } from "../components/AppTabs";
import { Badge, humanizeSize } from "../components/FileRow";
import { LogoutButton } from "../components/LogoutButton";
import { ThemeToggle } from "../components/ThemeToggle";
import { linkClick } from "../nav";
import { formatHistoryTimestamp, historyEventIdentity, mergeHistoryResults } from "../historyModel";

function viewerPath(viewUrl: string): string | null {
  try {
    const url = new URL(viewUrl, window.location.origin);
    if (url.origin === window.location.origin && url.pathname.startsWith("/view/")) {
      return `${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    // A malformed link remains a normal anchor and lets the browser handle it.
  }
  return null;
}

export function History() {
  const [data, setData] = useState<HistoryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const requestGeneration = useRef(0);

  useEffect(() => {
    document.title = "s3-ui — History";
  }, []);

  async function loadInitial() {
    const generation = ++requestGeneration.current;
    setLoading(true);
    setError("");
    try {
      const result = await history();
      if (requestGeneration.current === generation) setData(result);
    } catch (err) {
      if (requestGeneration.current === generation) {
        setError(err instanceof Error ? err.message : "Failed to load History");
      }
    } finally {
      if (requestGeneration.current === generation) setLoading(false);
    }
  }

  useEffect(() => {
    void loadInitial();
    return () => {
      requestGeneration.current += 1;
    };
    // The initial request is intentionally tied to mounting this route.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadMore() {
    if (!data?.cursor || loadingMore) return;
    const generation = requestGeneration.current;
    setLoadingMore(true);
    setError("");
    try {
      const result = await history(data.cursor);
      if (requestGeneration.current === generation) {
        setData((current) => (current ? mergeHistoryResults(current, result) : result));
      }
    } catch (err) {
      if (requestGeneration.current === generation) {
        setError(err instanceof Error ? err.message : "Failed to load more History");
      }
    } finally {
      if (requestGeneration.current === generation) setLoadingMore(false);
    }
  }

  return (
    <div className="page">
      <div className="top-bar">
        <div className="breadcrumbs"><span className="current">discord-storage</span><span className="sep">/</span></div>
        <div className="top-bar-actions">
          <a className="btn btn-quiet upload-nav-link" href="/upload">Automated uploads</a>
          <ThemeToggle />
          <LogoutButton />
        </div>
      </div>

      <AppTabs active="history" />

      <div className="history-heading">
        <div>
          <h1>Agent upload history</h1>
          <p>Successful uploads and overwrites recorded by this service.</p>
        </div>
      </div>

      {loading && <p className="loading-state" role="status">Loading History…</p>}

      {!loading && error && !data && (
        <div className="history-error" role="alert">
          <p>Could not load History. {error}</p>
          <button type="button" className="btn" onClick={() => void loadInitial()}>Retry</button>
        </div>
      )}

      {!loading && data?.events.length === 0 && !error && (
        <p className="empty-state">No agent uploads have been recorded since History was enabled.</p>
      )}

      {data && data.events.length > 0 && (
        <div className="history-list" aria-label="Agent upload history">
          <div className="history-row history-row--header" aria-hidden="true">
            <span>Action</span>
            <span>File</span>
            <span>Upload ID</span>
            <span>Timestamp</span>
          </div>
          {data.events.map((event, index) => {
            const localPath = viewerPath(event.viewUrl);
            return (
              <dl className="history-row" key={`${historyEventIdentity(event)}-${index}`}>
                <div className="history-field history-field--action">
                  <dt className="sr-only">Action</dt>
                  <dd className={`history-action history-action--${event.action.toLowerCase()}`}>{event.action}</dd>
                </div>
                <div className="history-field history-field--file">
                  <dt className="sr-only">File</dt>
                  <dd className="history-file-name">
                    <span className="history-file-icon"><Badge name={event.filename} /></span>
                    <a
                      className="history-filename"
                      href={event.viewUrl}
                      onClick={localPath ? (click) => linkClick(click, localPath) : undefined}
                    >
                      {event.filename}
                    </a>
                  </dd>
                  <dt className="sr-only">Object key</dt>
                  <dd className="history-key mono" title={event.key}>{event.key}</dd>
                  <dt className="sr-only">File details</dt>
                  <dd className="history-meta">{humanizeSize(event.size)} · {event.contentType}</dd>
                </div>
                <div className="history-field history-field--upload-id">
                  <dt className="sr-only">Upload ID</dt>
                  <dd className="history-upload-id mono">{event.agentUploadId}</dd>
                </div>
                <div className="history-field history-field--timestamp">
                  <dt className="sr-only">Timestamp</dt>
                  <dd>
                    <time className="history-time mono" dateTime={event.occurredAt} title={event.occurredAt}>
                      {formatHistoryTimestamp(event.occurredAt)}
                    </time>
                  </dd>
                </div>
              </dl>
            );
          })}
        </div>
      )}

      {data && error && (
        <p className="error-line history-pagination-error" role="alert">Could not load more History. {error}</p>
      )}

      {data?.cursor && (
        <div className="load-more">
          <button type="button" className="btn" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </div>
  );
}
