import { SessionEnvironment } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

export const sessionEnvironment = Effect.fn("Factory.sessionEnvironment")(function* (
  env: NodeJS.ProcessEnv,
) {
  const vars = yield* SessionEnvironment;
  // gcb-ship reads both the URL and the worker credential from the local CLI
  // process. The credential never belongs in the order, transcript or SQLite.
  const { GRAPHIDE_FACTORY_OPERATOR_TOKEN: _operator, ...workerEnv } = env;
  for (const key of Object.keys(workerEnv)) {
    if (key.toUpperCase().startsWith("FACTORY_")) delete workerEnv[key];
  }
  if (vars) return { ...workerEnv, ...vars };
  const { GRAPHIDE_FACTORY_TOKEN: _secret, GRAPHIDE_FACTORY_URL: _url, ...rest } = workerEnv;
  return rest;
});
