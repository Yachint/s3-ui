import { Hono } from "hono";
import type { Context, MiddlewareHandler, Next } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.js";
import { lockedFor, recordFailure, recordSuccess } from "./ratelimit.js";

const SESSION_COOKIE = "session";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(input: string): Buffer {
  return createHash("sha256").update(input, "utf8").digest();
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = sha256(a);
  const bufB = sha256(b);
  // Both are fixed-length sha256 digests, so lengths always match — this
  // keeps the comparison itself constant-time regardless of input length.
  return timingSafeEqual(bufA, bufB);
}

async function readSession(
  c: Context,
  sessionSecret: string
): Promise<{ exp: number } | null> {
  const raw = await getSignedCookie(c, sessionSecret, SESSION_COOKIE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.exp !== "number") return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function requireSession(config: Config): MiddlewareHandler {
  return async (c: Context, next: Next) => {
    const session = await readSession(c, config.sessionSecret);
    if (!session) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  };
}

export function buildAuthRoutes(config: Config): Hono {
  const app = new Hono();

  app.post("/login", async (c) => {
    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return c.json({ error: "content-type must be application/json" }, 403);
    }

    const locked = lockedFor();
    if (locked > 0) {
      await sleep(250);
      return c.json({ error: "locked", retryAfterSeconds: locked }, 429);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const username =
      typeof (body as any)?.username === "string" ? (body as any).username : "";
    const pin = typeof (body as any)?.pin === "string" ? (body as any).pin : "";

    const valid = constantTimeEquals(
      `${username}\0${pin}`,
      `${config.authUsername}\0${config.authPin}`
    );

    // Fixed delay regardless of outcome, to blunt timing-based enumeration.
    await sleep(250);

    if (!valid) {
      const ip = c.req.header("x-forwarded-for") ?? undefined;
      recordFailure(ip);
      return c.json({ error: "invalid credentials" }, 401);
    }

    recordSuccess();
    const exp = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
    await setSignedCookie(c, SESSION_COOKIE, JSON.stringify({ exp }), config.sessionSecret, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/",
      maxAge: 2592000,
      secure: config.nodeEnv === "production",
    });
    return c.json({ ok: true });
  });

  app.post("/logout", (c) => {
    // Same CSRF-hardening gate as login: cross-origin form posts can't send
    // an application/json content type.
    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return c.json({ error: "content-type must be application/json" }, 403);
    }
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  app.get("/session", async (c) => {
    const session = await readSession(c, config.sessionSecret);
    if (!session) {
      return c.json({ authenticated: false }, 401);
    }
    return c.json({ authenticated: true });
  });

  return app;
}
