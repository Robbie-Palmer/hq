import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { app } from "../src/index";

const outputPath = fileURLToPath(new URL("../openapi.json", import.meta.url));
app.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  description: "Preview-only token for the synthetic canary routes.",
});
app.openAPIRegistry.registerComponent("securitySchemes", "sessionCookie", {
  type: "apiKey",
  in: "cookie",
  name: "__Secure-personal-finance.session_token",
  description: "Better Auth session on HTTPS. Local HTTP uses personal-finance.session_token.",
});
const document = app.getOpenAPI31Document({
  openapi: "3.1.0",
  info: {
    title: "Personal Finance App API",
    version: "1.0.0",
  },
  tags: [
    { name: "health", description: "Worker process health." },
    { name: "canary", description: "Synthetic authenticated runtime proof." },
    { name: "households", description: "Household authorization boundaries." },
    { name: "accounts", description: "Versioned household account plans." },
    { name: "balances", description: "Immutable account balance observations and corrections." },
    { name: "settings", description: "Versioned household planning and valuation settings." },
    { name: "planning", description: "Commitments, decisions, checklists, and versioned emergency-fund plans." },
    { name: "transfers", description: "Recorded money movements and their derived balance observations." },
    { name: "recurring flows", description: "Versioned recurring income, saving, and payment plans." },
    { name: "income history", description: "Correction-aware portfolio income observations." },
    { name: "capital flow history", description: "Correction-aware classified account contributions and withdrawals." },
    { name: "salary history", description: "Immutable salary, payroll, and workplace-pension facts and corrections." },
    { name: "HMRC employment", description: "Reviewed HMRC employment observations, labels, and normalized provenance." },
  ],
});
const generated = `${JSON.stringify(document, null, 2)}\n`;

if (process.argv.includes("--check")) {
  const committed = await readFile(outputPath, "utf8").catch(() => "");
  if (committed !== generated) {
    console.error(
      "workers/personal-finance-api/openapi.json is stale. Run mise //workers/personal-finance-api:openapi:generate.",
    );
    process.exitCode = 1;
  }
} else {
  await writeFile(outputPath, generated);
}
