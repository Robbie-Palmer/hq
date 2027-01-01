import { maxPlanBytes } from "wedding-planner-contracts";
import { readFile, writeFile } from "node:fs/promises";
import { createRuntime } from "../src/runtime";

const path = new URL("../openapi.json", import.meta.url);
const app = createRuntime();
app.openAPIRegistry.registerComponent("securitySchemes", "sessionCookie", {
  type: "apiKey",
  in: "cookie",
  name: "__Secure-wedding-planner.session_token",
});
app.openAPIRegistry.registerComponent("securitySchemes", "playlistToken", {
  type: "http",
  scheme: "bearer",
  description: "Guest invite or private moderation token.",
});
const spec = app.getOpenAPI31Document({
  openapi: "3.1.0",
  servers: [{ url: "https://robbiepalmer.me", "x-internal": false }],
  info: {
    contact: {
      name: "Wedding Planner",
      url: "https://robbiepalmer.me/projects/wedding-planner",
    },
    title: "Wedding Planner API",
    version: "1.0.0",
    description: "Private wedding plans scoped to the authenticated owner.",
  },
  tags: [
    { name: "plans", description: "Versioned plan snapshots." },
    { name: "playlists", description: "Guest requests and owner moderation." },
  ],
});
// Hono omits the transport ceiling and Zod's implicit safe-integer bounds.
// Tuple lengths come from Zod's fixed prefix, not an unbounded rest element.
function documentLimits(_key: string, value: unknown) {
  if (!value || typeof value !== "object" || !("type" in value)) return value;
  const schema = value as Record<string, unknown>;
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === "string") schema.maxLength ??= maxPlanBytes;
  if (type === "integer") {
    if (typeof schema.exclusiveMinimum === "number") {
      schema.minimum = Math.floor(schema.exclusiveMinimum) + 1;
      delete schema.exclusiveMinimum;
    }
    schema.format ??= "int64";
    schema.minimum ??= Number.MIN_SAFE_INTEGER;
    schema.maximum ??= Number.MAX_SAFE_INTEGER;
  }
  if (schema.type === "array") {
    if (Array.isArray(schema.prefixItems) && !schema.items) {
      schema.items = {};
      schema.minItems = schema.maxItems = schema.prefixItems.length;
    }
    schema.maxItems ??= maxPlanBytes;
  }
  return schema;
}
const generated = `${JSON.stringify(spec, documentLimits, 2)}\n`;
if (process.argv.includes("--check")) {
  if (generated !== (await readFile(path, "utf8")))
    throw new Error("Run mise //workers/wedding-planner-api:openapi:generate");
} else await writeFile(path, generated);
