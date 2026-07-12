import { Hono } from "hono";
import type { Config } from "./config.js";

export function buildDiscoveryRoutes(config: Config): Hono {
  const app = new Hono();
  const base = config.publicBaseUrl;

  app.get("/api", (c) => c.json({
    name: "Agentic Upload Service",
    preferredUploadEndpoint: "/api/uploads",
    instructions: "/llms.txt",
    openapi: "/openapi.json",
    humanGuide: "/upload",
    authentication: "bearer",
  }));

  app.get("/llms.txt", (c) => c.text(`# Uploading a file

Preferred workflow: POST the file to /api/uploads. Do not choose or invent a bucket path; the server assigns one.

Authentication: set FILES_API_KEY in the agent's secret environment and send Authorization: Bearer $FILES_API_KEY. Never put the key in a URL or published output.

Upload a file:
  curl --globoff -sS -X POST "${base}/api/uploads" \\
    -H "Authorization: Bearer $FILES_API_KEY" \\
    -H "X-Filename: final-report.pdf" \\
    -H "Content-Type: application/pdf" \\
    --data-binary @final-report.pdf

X-Filename is required and must be a filename, not a path. Percent-encode Unicode or reserved characters. Content-Length is required (curl supplies it for --data-binary). Maximum size is 100 MiB. PDF, Markdown, TXT, and XML are first-class report formats; other file types are accepted.

The server chooses a UTC monthly path such as agent-uploads/2026/07/A-K7M9Q2DX_final-report.pdf. A successful response is HTTP 201 JSON with agentUploadId, originalFilename, requestedKey, key, size, contentType, and viewUrl. Return viewUrl to the user (and optionally agentUploadId for search).

Automatic uploads are atomic and never overwrite existing content. A rare generated-ID collision returns retryable HTTP 409. Advanced callers may choose a path with PUT /api/objects/{key}. To deliberately replace a prior agent upload, PUT to its exact returned key and send X-Allow-Overwrite: true. Replacement uses the current ETag so concurrent changes return retryable HTTP 409.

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
      "/api/uploads": {
        post: {
          summary: "Upload a file without choosing a storage path (preferred)",
          description: "The server assigns an agent-uploads/YYYY/MM path and creates the object atomically. Do not send X-Allow-Overwrite.",
          security: bearer,
          parameters: [
            { name: "X-Filename", in: "header", required: true, description: "A single filename, not a path. Percent-encode UTF-8 or reserved characters.", schema: { type: "string" } },
            { name: "Content-Length", in: "header", required: true, schema: { type: "integer", minimum: 0, maximum: 104857600 } },
            { name: "Content-Type", in: "header", required: false, schema: { type: "string" } },
          ],
          requestBody: { required: true, content: { "application/octet-stream": { schema: { type: "string", format: "binary" } }, "application/pdf": { schema: { type: "string", format: "binary" } }, "text/markdown": { schema: { type: "string" } }, "text/plain": { schema: { type: "string" } }, "application/xml": { schema: { type: "string" } } } },
          responses: {
            "201": { description: "Stored in the server-assigned namespace", content: { "application/json": { schema: { $ref: "#/components/schemas/AutomaticUploadResult" } } } },
            "400": { $ref: "#/components/responses/Error" }, "401": { $ref: "#/components/responses/Error" }, "409": { description: "Generated-key collision; retry the request", content: { "application/json": { schema: { $ref: "#/components/schemas/ConditionalError" } } } }, "411": { $ref: "#/components/responses/Error" }, "413": { $ref: "#/components/responses/Error" }, "500": { $ref: "#/components/responses/Error" }, "502": { $ref: "#/components/responses/Error" },
          },
        },
      },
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
        AutomaticUploadResult: { allOf: [{ $ref: "#/components/schemas/UploadResult" }, { type: "object", required: ["originalFilename"], properties: { originalFilename: { type: "string" } } }] },
        KeyError: { type: "object", required: ["error", "key"], properties: { error: { type: "string" }, key: { type: "string" } } },
        ConditionalError: { type: "object", required: ["error", "key"], properties: { error: { type: "string", enum: ["object already exists", "object cannot be safely overwritten", "object changed during overwrite"] }, key: { type: "string" }, retryable: { type: "boolean" } } },
      },
      responses: { Error: { description: "Error", content: { "application/json": { schema: error } } } },
    },
  };
}
