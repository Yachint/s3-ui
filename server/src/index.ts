import { serve } from "@hono/node-server";
import { Hono } from "hono";

// Minimal stub — B1 will rewrite/wire this file with the real routes.
const app = new Hono();

app.get("/healthz", (c) => c.text("ok"));

const port = Number(process.env.PORT) || 8787;

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Server running at http://localhost:${info.port}`);
});
