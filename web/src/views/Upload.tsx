import { useEffect, useMemo, useState } from "react";
import { ThemeToggle } from "../components/ThemeToggle";
import { UPLOAD_RESOURCES, copyLabel, uploadExamples } from "../uploadContract";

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

      <h1>Automated upload instructions</h1>
      <p className="upload-lede">
        Agents can upload reports through the bearer-authenticated API and return a private view link to the user.
      </p>

      <section>
        <h2>Create an upload</h2>
        <p>
          Provide the API key through the agent's secret environment as <code>FILES_API_KEY</code>. Never put it in a URL or published output.
        </p>
        <CodeExample label="PDF example" code={examples.create} />
        <p>
          Curl supplies the required <code>Content-Length</code>. Files may be up to 100 MiB. PDF, Markdown, TXT, and XML have first-class preview support; other file types are accepted too.
        </p>
      </section>

      <section>
        <h2>Use the returned link</h2>
        <p>
          The server adds a short agent ID to the filename, for example <code>reports/A-K7M9Q2DX_final-report.pdf</code>. A successful response includes <code>agentUploadId</code>, <code>requestedKey</code>, <code>key</code>, <code>size</code>, <code>contentType</code>, and <code>viewUrl</code>.
        </p>
        <p>
          Return <code>viewUrl</code> to the user. You may also mention <code>agentUploadId</code> so the upload is easy to search for. Humans must sign in before opening the private view link.
        </p>
      </section>

      <section>
        <h2>Collision-safe by default</h2>
        <p>
          New uploads never replace existing objects. A rare generated-ID collision returns HTTP 409 and is safe to retry. Only replace a prior agent upload deliberately, using its exact returned <code>key</code> and the overwrite header:
        </p>
        <CodeExample label="Deliberate overwrite" code={examples.overwrite} />
      </section>

      <section>
        <h2>Key rules</h2>
        <p>
          Use a relative slash-delimited key ending in a filename. Do not use control characters or <code>..</code> path segments. Encode each path segment. Requested keys may be at most 1013 UTF-8 bytes; exact overwrite keys may be at most 1024 bytes.
        </p>
      </section>

      <nav className="upload-resources" aria-label="Upload API resources">
        <a href={UPLOAD_RESOURCES[0]}>Agent instructions (llms.txt)</a>
        <a href={UPLOAD_RESOURCES[1]}>OpenAPI 3.1 contract</a>
        <a href={UPLOAD_RESOURCES[2]}>Human login</a>
      </nav>
    </main>
  );
}
