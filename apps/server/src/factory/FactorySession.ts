import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

// Bound only around openSession. A shared provider instance can open many threads.
export class FactorySession extends Context.Reference<Record<string, string> | undefined>(
  "t3/FactorySession",
  { defaultValue: () => undefined },
) {}

export const sessionEnvironment = (env: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const vars = yield* FactorySession;
    // gcb-ship reads both the URL and the worker credential from the local CLI
    // process. The credential never belongs in the order, transcript or SQLite.
    if (vars) return { ...env, ...vars };
    if (!env.GRAPHIDE_FACTORY_URL) return env;
    const { GRAPHIDE_FACTORY_TOKEN: _secret, GRAPHIDE_FACTORY_URL: _url, ...rest } = env;
    return rest;
  });
