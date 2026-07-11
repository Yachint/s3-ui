import { useEffect, useState } from "react";
import { setUnauthorizedHandler } from "./api";
import { setNavigateImpl } from "./nav";
import { Login } from "./views/Login";
import { Browse } from "./views/Browse";
import { Viewer } from "./views/Viewer";

/** Decode a `/prefix/of/segments` style path tail into a decoded string, joined by "/". */
function decodeTail(tail: string): string {
  return tail
    .split("/")
    .filter(Boolean)
    .map(decodeURIComponent)
    .join("/");
}

export default function App() {
  const [path, setPath] = useState(() => window.location.pathname + window.location.search);

  function navigate(next: string) {
    const url = new URL(next, window.location.origin);
    window.history.pushState({}, "", url);
    setPath(url.pathname + url.search);
  }

  useEffect(() => {
    setNavigateImpl(navigate);
    setUnauthorizedHandler((nextPath) => navigate(`/login?next=${encodeURIComponent(nextPath)}`));

    const onPopState = () => setPath(window.location.pathname + window.location.search);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const pathname = path.split("?")[0];
  const isBrowseRoute = pathname === "/b" || pathname === "/b/" || pathname.startsWith("/b/");
  const isViewRoute = pathname.startsWith("/view/") && pathname.length > "/view/".length;
  const isKnownRoute = pathname === "/login" || isBrowseRoute || isViewRoute;

  useEffect(() => {
    if (!isKnownRoute) navigate("/b/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isKnownRoute, pathname]);

  if (pathname === "/login") {
    return <Login />;
  }

  if (isBrowseRoute) {
    const prefix = decodeTail(pathname.slice(pathname === "/b" ? 2 : 3));
    const fullPrefix = prefix ? `${prefix}/` : "";
    return <Browse prefix={fullPrefix} />;
  }

  if (isViewRoute) {
    const key = decodeTail(pathname.slice("/view/".length));
    return <Viewer objectKey={key} />;
  }

  return null;
}
