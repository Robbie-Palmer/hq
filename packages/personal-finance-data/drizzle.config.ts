import { defineConfig } from "drizzle-kit";

export default defineConfig({
  out: "./drizzle",
  schema: ["./src/runtime-schema.ts", "./src/project-schema.ts", "./src/planning-schema.ts", "./src/decision-schema.ts", "./src/scenario-schema.ts"],
  dialect: "postgresql",
  casing: "snake_case",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://migration-generation-only",
  },
});
