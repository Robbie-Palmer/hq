#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const bootstrapFile =
  process.env.T3_CONTROLLER_BOOTSTRAP_FILE ?? "/var/run/t3-controller/bootstrap/token";
const tokenDirectory =
  process.env.T3_CONTROLLER_TOKEN_DIRECTORY ?? "/var/run/t3-controller/runtime";
const bootstrapDirectory = dirname(bootstrapFile);
const bootstrapScopes = ["access:write", "orchestration:read", "orchestration:operate"];
const controllerScopes = ["orchestration:read", "orchestration:operate"];
const origin = new URL(process.env.T3_ORIGIN ?? "http://127.0.0.1:3773");

if (
  origin.protocol !== "http:" ||
  origin.hostname !== "127.0.0.1" ||
  origin.username !== "" ||
  origin.password !== "" ||
  origin.pathname !== "/" ||
  origin.search !== "" ||
  origin.hash !== ""
) {
  throw new Error("T3_ORIGIN must be an unauthenticated loopback HTTP origin");
}

const bootstrapToken = (await readFile(bootstrapFile, "utf8")).trim();
if (bootstrapToken === "") {
  throw new Error("The T3 controller bootstrap token is empty");
}

async function checkedJson(response, operation) {
  if (!response.ok) {
    throw new Error(`${operation} failed with HTTP ${response.status}`);
  }
  return response.json();
}

async function issueSession(authority, label, requestedScopes) {
  const pairingResponse = await fetch(new URL("/api/auth/pairing-token", origin), {
    method: "POST",
    headers: {
      authorization: `Bearer ${authority}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ label, scopes: requestedScopes }),
    signal: AbortSignal.timeout(10_000),
  });
  const pairing = await checkedJson(pairingResponse, "T3 pairing credential issuance");
  if (typeof pairing.credential !== "string" || pairing.credential.trim() === "") {
    throw new Error("T3 pairing credential issuance returned an invalid credential");
  }

  const exchangeBody = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token: pairing.credential,
    subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    scope: requestedScopes.join(" "),
    client_label: label,
    client_device_type: "bot",
  });
  const tokenResponse = await fetch(new URL("/oauth/token", origin), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: exchangeBody,
    signal: AbortSignal.timeout(10_000),
  });
  const issued = await checkedJson(tokenResponse, "T3 token exchange");
  const scopes =
    typeof issued.scope === "string" ? issued.scope.split(" ").filter(Boolean).toSorted() : [];
  if (
    typeof issued.access_token !== "string" ||
    issued.access_token.trim() === "" ||
    issued.token_type !== "Bearer" ||
    !Number.isInteger(issued.expires_in) ||
    issued.expires_in <= 60 ||
    JSON.stringify(scopes) !== JSON.stringify(requestedScopes.toSorted())
  ) {
    throw new Error("T3 token exchange returned an invalid scoped session");
  }
  return {
    token: issued.access_token.trim(),
    expiresAt: Math.floor(Date.now() / 1000) + issued.expires_in - 30,
  };
}

async function replaceCredential(directory, credential) {
  const suffix = `${process.pid}-${randomUUID()}`;
  const temporaryToken = join(directory, `.token.${suffix}`);
  const temporaryExpiry = join(directory, `.expires-at.${suffix}`);
  try {
    await writeFile(temporaryToken, `${credential.token}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await writeFile(temporaryExpiry, `${credential.expiresAt}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporaryExpiry, join(directory, "expires-at"));
    await rename(temporaryToken, join(directory, "token"));
  } finally {
    await Promise.all([
      rm(temporaryToken, { force: true }),
      rm(temporaryExpiry, { force: true }),
    ]);
  }
}

const nextBootstrap = await issueSession(
  bootstrapToken,
  "severe-vulnerability-controller-issuer",
  bootstrapScopes,
);
const controller = await issueSession(
  nextBootstrap.token,
  "severe-vulnerability-controller",
  controllerScopes,
);
await replaceCredential(tokenDirectory, controller);
await replaceCredential(bootstrapDirectory, nextBootstrap);
