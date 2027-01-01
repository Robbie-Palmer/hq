import { createRuntime } from "./runtime";

export * from "./guest-access";
export const app = createRuntime();
export default { fetch: app.fetch };
