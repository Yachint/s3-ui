export type RouteKind = "login" | "upload" | "browse" | "history" | "view" | "unknown";

export function routeKind(pathname: string): RouteKind {
  if (pathname === "/login") return "login";
  if (pathname === "/upload") return "upload";
  if (pathname === "/b" || pathname === "/b/" || pathname.startsWith("/b/")) return "browse";
  if (pathname === "/history") return "history";
  if (pathname.startsWith("/view/") && pathname.length > "/view/".length) return "view";
  return "unknown";
}
