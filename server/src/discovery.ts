import { Hono } from "hono";
import type { Config } from "./config.js";

export function buildDiscoveryRoutes(config: Config): Hono {
  const app = new Hono();
  const base = config.publicBaseUrl;

  app.get("/llms.txt", (c) => c.text(`# Agentic uploads

This private file service accepts agent uploads through its bearer-authenticated API.

Authentication: set FILES_API_KEY in the agent's secret environment and send Authorization: Bearer $FILES_API_KEY. Never put the key in a URL or published output.

Create an object:
  curl --globoff -sS -X PUT "${base}/api/objects/reports/final-report.pdf" \\
    -H "Authorization: Bearer $FILES_API_KEY" \\
    -H "Content-Type: application/pdf" \\
    --data-binary @final-report.pdf

Content-Length is required (curl supplies it for --data-binary). Maximum size is 100 MiB. Keys must be relative, contain no control characters or '..' path segments, and end in a filename. R2 limits the final stored key to 1024 UTF-8 bytes; because a new upload adds an 11-byte A-XXXXXXXX_ prefix, its requested key may be at most 1013 UTF-8 bytes. An overwrite key may be at most 1024 UTF-8 bytes. PDF, Markdown, TXT, and XML are first-class report formats; other file types are accepted.

The server stores a new upload under a generated agent-prefixed filename, for example reports/A-K7M9Q2DX_final-report.pdf. A successful response is HTTP 201 JSON with agentUploadId, requestedKey, key, size, contentType, and viewUrl. Return viewUrl to the user (and optionally agentUploadId for search).

New uploads are atomic and never overwrite an existing object. A rare generated-ID collision returns retryable HTTP 409. To deliberately replace a prior agent upload, PUT to its exact returned key and send X-Allow-Overwrite: true. Unprefixed or nonexistent overwrite keys are rejected. Replacement uses the object's current ETag, so a concurrent change returns retryable HTTP 409 instead of overwriting stale state.

Humans must sign in to open viewUrl. Human-readable instructions: ${base}/upload
OpenAPI 3.1 contract: ${base}/openapi.json
`, 200, { "Content-Type": "text/plain; charset=utf-8" }));

  app.get("/openapi.json", (c) => c.json(openApiDocument(config)));
  return app;
}

export function openApiDocument(config: Config): Record<string, unknown> {
  const error = { type: "object", required: ["error"], properties: { error: { type: "string" } } };
  const bearer = [{ bearerAuth: [] }];
  return {
    openapi: "3.1.0",
    info: { title: "Agentic Upload API", version: "1.0.0", description: "Upload files and return authenticated human view links." },
    servers: [{ url: config.publicBaseUrl }],
    paths: {
      "/api/objects/{key}": {
        put: {
          summary: "Create or deliberately replace an agent upload",
          security: bearer,
          parameters: [
            { name: "key", in: "path", required: true, allowReserved: true, description: "Slash-delimited requested key for creates; exact previously returned key for overwrites. Encode each path segment. The final key limit is 1024 UTF-8 bytes: create requests are limited to 1013 UTF-8 bytes because the server adds an 11-byte prefix, while overwrite keys may use all 1024 bytes.", schema: { type: "string" } },
            { name: "Content-Length", in: "header", required: true, schema: { type: "integer", minimum: 0, maximum: 104857600 } },
            { name: "Content-Type", in: "header", required: false, schema: { type: "string" } },
            { name: "X-Allow-Overwrite", in: "header", required: false, description: "Set to true only when replacing an existing exact agent-prefixed key. The server conditionally replaces its current ETag; missing keys return 404 and concurrent changes return 409.", schema: { type: "string", const: "true" } },
          ],
          requestBody: { required: true, content: { "application/octet-stream": { schema: { type: "string", format: "binary" } }, "application/pdf": { schema: { type: "string", format: "binary" } }, "text/markdown": { schema: { type: "string" } }, "text/plain": { schema: { type: "string" } }, "application/xml": { schema: { type: "string" } } } },
          responses: {
            "201": { description: "Stored", content: { "application/json": { schema: { $ref: "#/components/schemas/UploadResult" } } } },
            "400": { $ref: "#/components/responses/Error" }, "401": { $ref: "#/components/responses/Error" }, "404": { description: "Overwrite target does not exist", content: { "application/json": { schema: { $ref: "#/components/schemas/KeyError" } } } }, "409": { description: "Create-key collision, unavailable ETag, or concurrent overwrite change", content: { "application/json": { schema: { $ref: "#/components/schemas/ConditionalError" } } } }, "411": { $ref: "#/components/responses/Error" }, "413": { $ref: "#/components/responses/Error" }, "500": { $ref: "#/components/responses/Error" }, "502": { $ref: "#/components/responses/Error" },
          },
        },
        get: {
          summary: "Check an actual object key",
          security: bearer,
          parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": {
              description: "Existence result",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["exists", "size"],
                    properties: {
                      exists: { type: "boolean" },
                      size: { type: ["integer", "null"] },
                    },
                  },
                },
              },
            },
            "401": { $ref: "#/components/responses/Error" },
            "502": { $ref: "#/components/responses/Error" },
          },
        },
      },
      "/api/objects/_index/rebuild": {
        post: {
          summary: "Start search-index reconciliation",
          security: bearer,
          responses: {
            "202": {
              description: "Started or already running",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["status"],
                    properties: { status: { enum: ["started", "already-running"] } },
                  },
                },
              },
            },
            "401": { $ref: "#/components/responses/Error" },
          },
        },
      },
    },
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
      schemas: {
        UploadResult: { type: "object", required: ["agentUploadId", "requestedKey", "key", "size", "contentType", "viewUrl"], properties: { agentUploadId: { type: "string", pattern: "^A-[0-9A-HJKMNP-TV-Z]{8}$" }, requestedKey: { type: "string" }, key: { type: "string" }, size: { type: "integer" }, contentType: { type: "string" }, viewUrl: { type: "string", format: "uri" } } },
        KeyError: { type: "object", required: ["error", "key"], properties: { error: { type: "string" }, key: { type: "string" } } },
        ConditionalError: { type: "object", required: ["error", "key"], properties: { error: { type: "string", enum: ["object already exists", "object cannot be safely overwritten", "object changed during overwrite"] }, key: { type: "string" }, retryable: { type: "boolean" } } },
      },
      responses: { Error: { description: "Error", content: { "application/json": { schema: error } } } },
    },
  };
}
