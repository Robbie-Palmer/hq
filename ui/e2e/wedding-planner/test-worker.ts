// Only trusted test code runs on the preview runner. The deployed UI talks to
// this disposable Worker through the narrow transport in sample-session.ts.
export const weddingTestWorker = {
  command:
    "env -u CF_ACCESS_CLIENT_ID -u CF_ACCESS_CLIENT_SECRET -u CF_ACCESS_SERVICE_TOKEN_ID mise //workers/wedding-planner-api:test:browser:worker",
  url: "http://127.0.0.1:8797/health",
  reuseExistingServer: false,
  timeout: 45_000,
};
