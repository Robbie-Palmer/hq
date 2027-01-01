import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { authPath, planPath } from "wedding-planner-contracts";
import contract from "../../openapi.json";

declare global {
  namespace Cloudflare {
    interface Env {
      BETTER_AUTH_URL: string;
      HYPERDRIVE: Hyperdrive;
    }
    interface GlobalProps {
      mainModule: typeof import("../../src/index");
    }
  }
}

export function request(
  cookie = "",
  method = "GET",
  body?: object,
  path: string = planPath,
  origin = env.BETTER_AUTH_URL,
) {
  return exports.default.fetch(new URL(path, env.BETTER_AUTH_URL), {
    method,
    headers: {
      cookie,
      origin,
      "content-type": "application/json",
      "cf-connecting-ip": "192.0.2.12",
    },
    body: JSON.stringify(body),
  });
}

export async function signUp() {
  const response = await request(
    "",
    "POST",
    {
      email: `${crypto.randomUUID()}@example.test`,
      name: "Test owner",
      password: "preview-password-123",
    },
    `${authPath}/sign-up/email`,
  );
  expect(response.status).toBe(200);
  const header = response.headers.get("set-cookie") ?? "";
  expect(header).toContain(
    contract.components.securitySchemes.sessionCookie.name,
  );
  expect(header).toMatch(/HttpOnly/i);
  expect(header).toMatch(/Secure;/i);
  const cookie = header.split(";")[0] ?? "";
  const missing = await request(cookie);
  expect(missing.status).toBe(404);
  const { ownerEmail } = await missing.json<{ ownerEmail: string }>();
  expect(ownerEmail).toMatch(/@example.test$/);
  return { cookie, ownerEmail };
}
