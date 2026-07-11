// In-memory, process-global (NOT per-IP) login brute-force guard.
// After 5 consecutive failures, lockout escalates: min(2**(failures-5)*30, 900) seconds.

let consecutiveFailures = 0;
let lockedUntilMs = 0;

export function recordFailure(sourceIp?: string): void {
  consecutiveFailures += 1;
  console.log(
    `[ratelimit] login failure #${consecutiveFailures} (x-forwarded-for=${sourceIp ?? "unknown"})`
  );
  if (consecutiveFailures >= 5) {
    const seconds = Math.min(2 ** (consecutiveFailures - 5) * 30, 900);
    lockedUntilMs = Date.now() + seconds * 1000;
  }
}

export function recordSuccess(): void {
  consecutiveFailures = 0;
  lockedUntilMs = 0;
}

// Seconds remaining in the current lockout, or 0 if not locked.
export function lockedFor(): number {
  const remainingMs = lockedUntilMs - Date.now();
  if (remainingMs <= 0) return 0;
  return Math.ceil(remainingMs / 1000);
}
