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
export type LoginResult = { ok: true } | { error: string; retryAfterSeconds?: number };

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
