import { linkClick } from "../nav";

export function AppTabs({ active }: { active: "browse" | "history" }) {
  return (
    <nav className="app-tabs" aria-label="Main navigation">
      <a
        className="app-tab"
        href="/b/"
        aria-current={active === "browse" ? "page" : undefined}
        onClick={(event) => linkClick(event, "/b/")}
      >
        Browse
      </a>
      <a
        className="app-tab"
        href="/history"
        aria-current={active === "history" ? "page" : undefined}
        onClick={(event) => linkClick(event, "/history")}
      >
        History
      </a>
    </nav>
  );
}
