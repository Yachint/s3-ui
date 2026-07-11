import { useEffect, useRef, useState } from "react";
import { login } from "../api";
import { navigate } from "../nav";
import { UPLOAD_LINK_LABEL, UPLOAD_PATH } from "../uploadContract";

const PIN_LENGTH = 4;

function nextPath(): string {
  const params = new URLSearchParams(window.location.search);
  const next = params.get("next");
  if (
    next &&
    next.startsWith("/") &&
    !next.startsWith("//") &&
    !next.startsWith("/login")
  ) {
    return next;
  }
  return "/b/";
}

export function Login() {
  const [username, setUsername] = useState("");
  const [pin, setPin] = useState<string[]>(Array(PIN_LENGTH).fill(""));
  const [error, setError] = useState("");
  const [retryAfter, setRetryAfter] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const usernameRef = useRef<HTMLInputElement>(null);
  const pinRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    document.title = "s3-ui — Log in";
    usernameRef.current?.focus();
  }, []);

  useEffect(() => {
    if (retryAfter === null) return;
    if (retryAfter <= 0) {
      setRetryAfter(null);
      return;
    }
    const t = setTimeout(() => setRetryAfter((r) => (r === null ? null : r - 1)), 1000);
    return () => clearTimeout(t);
  }, [retryAfter]);

  async function submit(fullPin: string) {
    if (submitting || retryAfter !== null) return;
    if (!username.trim()) {
      setError("Enter a username");
      usernameRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const result = await login(username.trim(), fullPin);
      if ("ok" in result && result.ok) {
        navigate(nextPath());
        return;
      }
      if ("retryAfterSeconds" in result && result.retryAfterSeconds) {
        setRetryAfter(result.retryAfterSeconds);
        setError("Locked — try again shortly");
      } else {
        setError("Wrong username or PIN");
        setPin(Array(PIN_LENGTH).fill(""));
        pinRefs.current[0]?.focus();
      }
    } catch {
      setError("Network error — try again");
    } finally {
      setSubmitting(false);
    }
  }

  function handlePinChange(index: number, raw: string) {
    const digit = raw.replace(/\D/g, "").slice(-1);
    const next = [...pin];
    next[index] = digit;
    setPin(next);
    if (digit && index < PIN_LENGTH - 1) {
      pinRefs.current[index + 1]?.focus();
    }
    if (digit && index === PIN_LENGTH - 1) {
      const full = next.join("");
      if (full.length === PIN_LENGTH) submit(full);
    }
  }

  function handlePinKeyDown(index: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace" && !pin[index] && index > 0) {
      pinRefs.current[index - 1]?.focus();
    }
    if (e.key === "Enter") {
      const full = pin.join("");
      if (full.length === PIN_LENGTH) submit(full);
    }
  }

  function handlePinPaste(index: number, e: React.ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData("text").replace(/\D/g, "");
    if (text.length >= PIN_LENGTH) {
      e.preventDefault();
      const digits = text.slice(0, PIN_LENGTH).split("");
      setPin(digits);
      pinRefs.current[PIN_LENGTH - 1]?.focus();
      submit(digits.join(""));
    }
  }

  const locked = retryAfter !== null;

  return (
    <div className="login-wrap">
      <div className="login-card">
        <p className="login-wordmark mono">discord-storage</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const full = pin.join("");
            if (full.length === PIN_LENGTH) submit(full);
          }}
        >
          <div className="field">
            <label htmlFor="username">Username</label>
            <input
              id="username"
              ref={usernameRef}
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={locked}
            />
          </div>
          <div className="field">
            <label>PIN</label>
            <div className="pin-row">
              {pin.map((digit, i) => (
                <input
                  key={i}
                  ref={(el) => {
                    pinRefs.current[i] = el;
                  }}
                  className="pin-box mono"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={1}
                  value={digit}
                  disabled={locked}
                  onChange={(e) => handlePinChange(i, e.target.value)}
                  onKeyDown={(e) => handlePinKeyDown(i, e)}
                  onPaste={(e) => handlePinPaste(i, e)}
                  aria-label={`PIN digit ${i + 1}`}
                />
              ))}
            </div>
          </div>
          <div className="error-line" role="alert">
            {locked && retryAfter !== null
              ? `Locked — try again in ${retryAfter}s`
              : error}
          </div>
          <button type="submit" className="btn btn-primary login-submit" disabled={submitting || locked}>
            Log in
          </button>
        </form>
        <a className="login-upload-link" href={UPLOAD_PATH}>{UPLOAD_LINK_LABEL}</a>
      </div>
    </div>
  );
}
