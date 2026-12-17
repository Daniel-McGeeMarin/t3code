import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

// Bound only around openSession. A shared provider instance can open many threads.
export class FactorySession extends Context.Reference<Record<string, string> | undefined>(
  "t3/FactorySession",
  { defaultValue: () => undefined },
) {}

export const sessionEnvironment = Effect.fn("Factory.sessionEnvironment")(function* (
  env: NodeJS.ProcessEnv,
) {
  const vars = yield* FactorySession;
  // gcb-ship reads both the URL and the worker credential from the local CLI
  // process. The credential never belongs in the order, transcript or SQLite.
  const { GRAPHIDE_FACTORY_OPERATOR_TOKEN: _operator, ...workerEnv } = env;
  if (vars) return { ...workerEnv, ...vars };
  if (!env.GRAPHIDE_FACTORY_URL) return _operator === undefined ? env : workerEnv;
  const { GRAPHIDE_FACTORY_TOKEN: _secret, GRAPHIDE_FACTORY_URL: _url, ...rest } = workerEnv;
  return rest;
});
