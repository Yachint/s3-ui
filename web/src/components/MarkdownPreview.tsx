import { useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { Marked, type Tokens } from "marked";
import { getResolvedTheme } from "../theme";

type RenderedMarkdown = {
  html: string;
  diagrams: string[];
};

let renderSequence = 0;

function parseMarkdown(source: string): RenderedMarkdown {
  const diagrams: string[] = [];
  const parser = new Marked({
    renderer: {
      code(token: Tokens.Code) {
        if (token.lang?.trim().split(/\s+/, 1)[0].toLowerCase() !== "mermaid") return false;
        const index = diagrams.push(token.text) - 1;
        return `<div class="mermaid-placeholder" data-mermaid-index="${index}"></div>`;
      },
    },
  });

  const parsed = parser.parse(source, { async: false });
  return { html: DOMPurify.sanitize(parsed), diagrams };
}

function showFallback(target: HTMLElement, source: string, error: unknown): void {
  console.error("Could not render Mermaid diagram.", error);
  target.replaceChildren();
  target.className = "mermaid-fallback";

  const message = document.createElement("p");
  message.textContent = "Could not render Mermaid diagram.";
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  code.textContent = source;
  pre.append(code);
  target.append(message, pre);
}

export function MarkdownPreview({ source }: { source: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const lightboxRef = useRef<HTMLElement>(null);
  const rendered = useMemo(() => parseMarkdown(source), [source]);
  const [theme, setTheme] = useState(getResolvedTheme);
  const [expandedSvg, setExpandedSvg] = useState<string | null>(null);

  useEffect(() => {
    const onThemeChange = (event: Event) => {
      const next = (event as CustomEvent<"light" | "dark">).detail;
      setTheme(next === "dark" ? "dark" : "light");
    };
    window.addEventListener("s3-ui-theme-change", onThemeChange);
    return () => window.removeEventListener("s3-ui-theme-change", onThemeChange);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    const removeActivationListeners: Array<() => void> = [];

    // Restore the sanitized placeholders before every render (including theme changes).
    setExpandedSvg(null);
    container.innerHTML = rendered.html;
    const placeholders = Array.from(
      container.querySelectorAll<HTMLElement>(".mermaid-placeholder[data-mermaid-index]"),
    );

    async function renderDiagrams() {
      if (placeholders.length === 0) return;
      let mermaid: (typeof import("mermaid"))["default"];
      try {
        ({ default: mermaid } = await import("mermaid"));
        if (cancelled) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: theme === "dark" ? "dark" : "default",
          suppressErrorRendering: true,
          flowchart: { htmlLabels: false },
        });
      } catch (error) {
        if (cancelled) return;
        for (const target of placeholders) {
          const index = Number(target.dataset.mermaidIndex);
          const diagram = rendered.diagrams[index];
          if (diagram !== undefined) showFallback(target, diagram, error);
        }
        return;
      }

      for (const target of placeholders) {
        if (cancelled) return;
        const index = Number(target.dataset.mermaidIndex);
        const diagram = rendered.diagrams[index];
        if (diagram === undefined) continue;

        try {
          if (!diagram.trim()) throw new Error("Empty Mermaid diagram");
          const id = `mermaid-${Date.now()}-${renderSequence++}`;
          const { svg } = await mermaid.render(id, diagram);
          if (cancelled) return;
          const sanitizedSvg = DOMPurify.sanitize(svg, {
            // Mermaid uses foreignObject + HTML for some node labels. Keep both
            // safe HTML and SVG profiles enabled so sanitization preserves labels.
            USE_PROFILES: { html: true, svg: true, svgFilters: true },
            ADD_TAGS: ["foreignObject"],
            // DOMPurify 3.4+ also requires explicitly marking foreignObject as
            // the namespace bridge before it will retain its sanitized HTML children.
            HTML_INTEGRATION_POINTS: { foreignobject: true },
          });
          const wrapper = document.createElement("div");
          wrapper.className = "mermaid-diagram";
          wrapper.innerHTML = sanitizedSvg;
          if (!wrapper.querySelector("svg")) throw new Error("Mermaid returned no safe SVG");
          wrapper.tabIndex = 0;
          wrapper.setAttribute("role", "button");
          wrapper.setAttribute("aria-haspopup", "dialog");
          wrapper.setAttribute("aria-label", "Enlarge Mermaid diagram");
          wrapper.title = "Click to enlarge diagram";
          const openDiagram = () => setExpandedSvg(sanitizedSvg);
          const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              openDiagram();
            }
          };
          wrapper.addEventListener("click", openDiagram);
          wrapper.addEventListener("keydown", onKeyDown);
          removeActivationListeners.push(() => {
            wrapper.removeEventListener("click", openDiagram);
            wrapper.removeEventListener("keydown", onKeyDown);
          });
          target.replaceWith(wrapper);
        } catch (error) {
          if (!cancelled) showFallback(target, diagram, error);
        }
      }
    }

    void renderDiagrams();
    return () => {
      cancelled = true;
      removeActivationListeners.forEach((remove) => remove());
    };
  }, [rendered, theme]);

  useEffect(() => {
    if (!expandedSvg) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setExpandedSvg(null);
        return;
      }
      if (event.key === "Tab") {
        const focusable = Array.from(
          lightboxRef.current?.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ) ?? [],
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [expandedSvg]);

  return (
    <>
      <div ref={containerRef} className="prose" />
      {expandedSvg && (
        <div
          className="mermaid-lightbox-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setExpandedSvg(null);
          }}
        >
          <section
            ref={lightboxRef}
            className="mermaid-lightbox"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mermaid-lightbox-title"
          >
            <header className="mermaid-lightbox-header">
              <h2 id="mermaid-lightbox-title">Mermaid diagram</h2>
              <button
                ref={closeButtonRef}
                type="button"
                className="btn"
                onClick={() => setExpandedSvg(null)}
              >
                Close
              </button>
            </header>
            <div
              className="mermaid-lightbox-diagram"
              dangerouslySetInnerHTML={{ __html: expandedSvg }}
            />
          </section>
        </div>
      )}
    </>
  );
}
