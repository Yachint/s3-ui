export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "theme";

function systemTheme(): "light" | "dark" {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function getPreference(): ThemePreference {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === "light" || stored === "dark") return stored;
  return "system";
}

function applyResolved(theme: "light" | "dark") {
  document.documentElement.dataset.theme = theme;
  window.dispatchEvent(new CustomEvent("s3-ui-theme-change", { detail: theme }));
}

export function getResolvedTheme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function setPreference(pref: ThemePreference): void {
  if (pref === "system") {
    localStorage.removeItem(STORAGE_KEY);
    applyResolved(systemTheme());
  } else {
    localStorage.setItem(STORAGE_KEY, pref);
    applyResolved(pref);
  }
}

/**
 * Keep the resolved theme in sync with the OS when the user's preference is
 * "system". Returns an unsubscribe function.
 */
export function watchSystem(): () => void {
  const mql = window.matchMedia("(prefers-color-scheme: dark)");
  const handler = () => {
    if (getPreference() === "system") applyResolved(systemTheme());
  };
  mql.addEventListener("change", handler);
  return () => mql.removeEventListener("change", handler);
}
