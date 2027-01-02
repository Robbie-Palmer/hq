// Only the local workerd harness controls the clock and fault injection.
// None of these controls are reachable through an incoming request.
import { contentService, type Bindings } from "../scripts/rehearsal/content-worker";

type TestBindings = Bindings & { CLOCK: number; LOSE_ACK: boolean };

export default {
  fetch(request: Request, env: TestBindings) {
    return contentService(() => env.CLOCK).fetch(request, env);
  },
  async scheduled(event: unknown, env: TestBindings) {
    const service = contentService(() => env.CLOCK);
    if (!env.LOSE_ACK) return service.scheduled(event, env);
    const archive = env.SYNTHETIC_ARCHIVE;
    let deleted = false;
    try {
      await service.scheduled(event, {
        ...env,
        SYNTHETIC_ARCHIVE: {
          get: (key) => archive.get(key),
          put: (key, value, options) => archive.put(key, value, options),
          list: (options) => archive.list(options),
          async delete(key) {
            await archive.delete(key);
            deleted = true;
            throw new Error("Lost acknowledgement");
          },
        },
      });
    } catch {
      if (deleted) return;
    }
    throw new Error("Expected an interrupted recovery");
  },
};
