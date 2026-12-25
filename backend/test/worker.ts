// Test-only entry point: same app, but trusting a throwaway CA. Never deployed (see src/index.ts).
import { createApp, type Env } from "../src/app.ts";

export default {
  fetch: (request: Request, env: Env & { TEST_ROOT_PEM: string }) =>
    createApp(atob(env.TEST_ROOT_PEM)).fetch(request, env),
};
