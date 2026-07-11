import type { MouseEvent } from "react";

// The hand-rolled router lives in App.tsx (owns history state + re-render).
// Components elsewhere (FileRow, Breadcrumbs, api.ts's 401 handler) need to
// trigger navigation without prop-drilling through every view, so App.tsx
// registers its `navigate` implementation here on mount.
type NavigateFn = (path: string) => void;

let impl: NavigateFn = (path) => {
  window.location.href = path;
};

export function setNavigateImpl(fn: NavigateFn): void {
  impl = fn;
}

export function navigate(path: string): void {
  impl(path);
}

/** Attach to onClick of an internal `<a href>` to route via pushState instead of a full reload. */
export function linkClick(e: MouseEvent<HTMLAnchorElement>, href: string): void {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
    return;
  }
  e.preventDefault();
  navigate(href);
}
