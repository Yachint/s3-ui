// Small fetch wrapper around the server API. Same-origin credentials are the
// default for same-origin requests, but we pass `credentials: "same-origin"`
// explicitly for clarity/robustness.

export type FileEntry = { key: string; size: number; lastModified: string };
export type ListResult = {
  prefix: string;
  folders: string[];
  files: FileEntry[];
  cursor: string | null;
};
export type PresignResult = { url: string; expiresAt: string };
export type SearchEntry = FileEntry & { name: string; path: string };
export type SearchResult = {
  query: string;
  total: number;
  results: SearchEntry[];
  indexedAt: string;
  objectCount: number;
};
export type LoginResult = { ok: true } | { error: string; retryAfterSeconds?: number };
export type HistoryAction = "UPLOAD" | "OVERWRITE";
export type HistoryEvent = {
  action: HistoryAction;
  filename: string;
  agentUploadId: string;
  key: string;
  size: number;
  contentType: string;
  occurredAt: string;
  viewUrl: string;
};
export type HistoryResult = {
  events: HistoryEvent[];
  cursor: string | null;
};

// App.tsx registers its `navigate` function here on mount so this module can
// redirect to /login on any 401 without importing the router (avoids a
// circular dependency between api.ts and App.tsx).
let onUnauthorized: ((nextPath: string) => void) | null = null;

export function setUnauthorizedHandler(handler: (nextPath: string) => void): void {
  onUnauthorized = handler;
}

class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown, message?: string) {
    super(message ?? `API error ${status}`);
    this.status = status;
    this.body = body;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  if (res.status === 401) {
    // Auth endpoints legitimately return 401 (e.g. wrong PIN on login) —
    // firing the global redirect there would strand the user on /login and
    // clobber any ?next= deep-link target.
    if (!path.startsWith("/api/auth/")) {
      const current = window.location.pathname + window.location.search;
      if (onUnauthorized) onUnauthorized(current);
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // ignore
    }
    throw new ApiError(401, body, "Unauthorized");
  }

  const isJson = res.headers.get("content-type")?.includes("application/json");
  const body = isJson ? await res.json().catch(() => null) : await res.text();

  if (!res.ok) {
    const message =
      body && typeof body === "object" && "error" in (body as Record<string, unknown>)
        ? String((body as Record<string, unknown>).error)
        : `Request failed (${res.status})`;
    throw new ApiError(res.status, body, message);
  }

  return body as T;
}

export { ApiError };

export function login(username: string, pin: string): Promise<LoginResult> {
  return request<LoginResult>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, pin }),
  }).catch((err) => {
    if (err instanceof ApiError && err.body && typeof err.body === "object") {
      return err.body as LoginResult;
    }
    throw err;
  });
}

export function logout(): Promise<void> {
  // Empty JSON body so the wrapper sends Content-Type: application/json —
  // the server's CSRF gate rejects the POST without it.
  return request<void>("/api/auth/logout", { method: "POST", body: "{}" });
}

const listCache = new Map<string, ListResult>();

function cacheKey(prefix: string, cursor: string | null): string {
  return `${prefix}::${cursor ?? ""}`;
}

export function getCachedList(prefix: string, cursor: string | null = null): ListResult | undefined {
  return listCache.get(cacheKey(prefix, cursor));
}

export async function list(prefix: string, cursor: string | null = null): Promise<ListResult> {
  const params = new URLSearchParams();
  if (prefix) params.set("prefix", prefix);
  if (cursor) params.set("cursor", cursor);
  const result = await request<ListResult>(`/api/list?${params.toString()}`);
  listCache.set(cacheKey(prefix, cursor), result);
  return result;
}

export function search(query: string, signal?: AbortSignal): Promise<SearchResult> {
  const params = new URLSearchParams({ q: query, limit: "50" });
  return request<SearchResult>(`/api/search?${params.toString()}`, { signal });
}

export function history(cursor: string | null = null, limit = 50): Promise<HistoryResult> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set("cursor", cursor);
  return request<HistoryResult>(`/api/history?${params.toString()}`);
}

export type DebouncedSearchCallbacks = {
  onStart: (query: string) => void;
  onSuccess: (result: SearchResult) => void;
  onError: (error: unknown) => void;
};

/**
 * Schedule one global search and return a cleanup function suitable for a
 * React effect. Cleanup suppresses both queued and in-flight responses.
 */
export function scheduleSearch(
  rawQuery: string,
  callbacks: DebouncedSearchCallbacks,
  delayMs = 250,
  execute: typeof search = search,
): () => void {
  const query = rawQuery.trim();
  if (!query) return () => {};

  let active = true;
  let controller: AbortController | null = null;
  const timer = globalThis.setTimeout(() => {
    if (!active) return;
    controller = new AbortController();
    callbacks.onStart(query);
    execute(query, controller.signal).then(
      (result) => {
        if (active) callbacks.onSuccess(result);
      },
      (error) => {
        if (active && !controller?.signal.aborted) callbacks.onError(error);
      },
    );
  }, delayMs);

  return () => {
    active = false;
    globalThis.clearTimeout(timer);
    controller?.abort();
  };
}

export function presign(key: string, disposition: "inline" | "attachment"): Promise<PresignResult> {
  const params = new URLSearchParams({ key, disposition });
  return request<PresignResult>(`/api/presign?${params.toString()}`);
}

export async function raw(key: string): Promise<string> {
  const res = await fetch(`/api/raw/${key.split("/").map(encodeURIComponent).join("/")}`, {
    credentials: "same-origin",
  });
  if (res.status === 401) {
    const current = window.location.pathname + window.location.search;
    if (onUnauthorized) onUnauthorized(current);
    throw new ApiError(401, null, "Unauthorized");
  }
  if (res.status === 413) {
    const body = await res.json().catch(() => ({ error: "too large" }));
    throw new ApiError(413, body, "too large");
  }
  if (!res.ok) {
    throw new ApiError(res.status, null, `Request failed (${res.status})`);
  }
  return res.text();
}
