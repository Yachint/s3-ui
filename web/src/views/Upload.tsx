import { useEffect, useMemo, useState } from "react";
import { ThemeToggle } from "../components/ThemeToggle";
import {
  RETRY_POLICY,
  UNICODE_FILENAME_EXAMPLE,
  UPLOAD_RESOURCES,
  copyLabel,
  uploadExamples,
} from "../uploadContract";

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button type="button" className="btn upload-copy" onClick={copy} aria-live="polite">
      {copyLabel(copied)}
    </button>
  );
}

function CodeExample({ label, code }: { label: string; code: string }) {
  return (
    <div className="upload-example">
      <div className="upload-example-head">
        <span>{label}</span>
        <CopyButton value={code} />
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

export function Upload() {
  const base = window.location.origin;
  const examples = useMemo(() => uploadExamples(base), [base]);

  useEffect(() => {
    document.title = "s3-ui — Automated uploads";
  }, []);

  return (
    <main className="page upload-page">
      <header className="upload-header">
        <a className="mono upload-wordmark" href="/login">discord-storage</a>
        <ThemeToggle />
      </header>

      <h1>Upload with an AI agent</h1>
      <p className="upload-lede">
        Give the agent a file and this site's URL. The server chooses the storage path and returns a private link—there is no folder to guess.
      </p>

      <section>
        <h2>One-step upload</h2>
        <p>
          Supply <code>FILES_API_KEY</code> through the agent platform's secure secret or environment mechanism. Never put it in a URL, publish it, or include it in the agent's returned answer.
        </p>
        <CodeExample label="Recommended upload" code={examples.automatic} />
        <p>
          Use an ordinary ASCII basename such as <code>final-report.pdf</code> whenever possible. Curl supplies the required <code>Content-Length</code>. Files may be up to 100 MiB. PDF, Markdown, TXT, and XML have first-class preview support; other file types are accepted too.
        </p>
      </section>

      <section>
        <h2>Use the returned link</h2>
        <p>
          The server stores the file automatically, for example <code>agent-uploads/2026/07/A-K7M9Q2DX_final-report.pdf</code>. A successful response includes the searchable <code>agentUploadId</code>, actual <code>key</code>, and private <code>viewUrl</code>.
        </p>
        <p>
          Return <code>viewUrl</code> to the user. You may also mention <code>agentUploadId</code> so the upload is easy to search for. Humans must sign in before opening the private view link.
        </p>
      </section>

      <section>
        <h2>If an upload fails</h2>
        <p>
          Read the JSON response. Filename errors include a structured <code>code</code> and <code>hint</code> explaining how to correct the filename. Do not retry authentication, filename validation, or file-size errors.
        </p>
        <p>
          Retry only when the response contains <code>{`${RETRY_POLICY.retryableField}: true`}</code>. Use exponential backoff with at most {RETRY_POLICY.maximumRetries} retries after the initial attempt, and upload multiple files sequentially unless the user explicitly requests otherwise.
        </p>
      </section>

      <details className="upload-advanced">
        <summary>Advanced: unusual filenames, custom paths, and replacement</summary>
        <p>
          For Unicode or reserved characters, percent-encode the filename once as UTF-8 before placing it in <code>X-Filename</code>. For example: <code>{UNICODE_FILENAME_EXAMPLE}</code>. Do not encode an already encoded value again.
        </p>
        <p>
          When working from this project's repository, the local <code>scripts/upload.sh</code> helper performs this encoding automatically. It is not installed on, or provided by, the public website.
        </p>
        <p>
          Use keyed PUT only when you explicitly need a custom folder. The server still adds the agent ID and never replaces an existing object.
        </p>
        <CodeExample label="Create at a custom path" code={examples.keyed} />
        <p>Replace a prior agent upload only with its exact returned <code>key</code> and the overwrite header:</p>
        <CodeExample label="Deliberate overwrite" code={examples.overwrite} />
        <p>
          Use a relative slash-delimited key ending in a filename. Do not use control characters or <code>..</code> path segments. Encode each path segment. Requested keys may be at most 1013 UTF-8 bytes; exact overwrite keys may be at most 1024 bytes.
        </p>
      </details>

      <nav className="upload-resources" aria-label="Upload API resources">
        <a href={UPLOAD_RESOURCES[0]}>Agent instructions (llms.txt)</a>
        <a href={UPLOAD_RESOURCES[1]}>OpenAPI 3.1 contract</a>
        <a href={UPLOAD_RESOURCES[2]}>Human login</a>
      </nav>
    </main>
  );
}
