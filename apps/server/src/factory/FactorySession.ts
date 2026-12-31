import * as HostProcess from "@t3tools/shared/HostProcess";
import { SessionEnvironment } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import { gitConfigEntriesEnv } from "../vcs/VcsProcess.ts";
import { FACTORY_ENV_PREFIX, reviewSessionVariables } from "./FactoryAuthority.ts";

const PUSH_CREDENTIALS = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GH_CONFIG_DIR",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
]);

// Checkouts share the user's Git login, so pushes also need somewhere harmless to go.
const NO_PUSH_CONFIG = [
  ["remote.origin.pushurl", "no_push"],
  ["url.no_push:.pushInsteadOf", "git@github.com:"],
  ["url.no_push:.pushInsteadOf", "https://github.com/"],
  ["url.no_push:.pushInsteadOf", "ssh://git@github.com/"],
] as const;

const isReviewSession = (vars: Record<string, string>) =>
  Object.keys(reviewSessionVariables).every((name) => Object.hasOwn(vars, name));

export const withoutPushCredentials = <A>(env: Readonly<Record<string, A>>): Record<string, A> =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => !PUSH_CREDENTIALS.has(name.toUpperCase())),
  );

export const sessionEnvironment = Effect.fn("Factory.sessionEnvironment")(function* (
  env: NodeJS.ProcessEnv,
): Effect.fn.Return<NodeJS.ProcessEnv> {
  const vars = yield* SessionEnvironment;
  // gcb-ship reads both the URL and the worker credential from the local CLI
  // process. The credential never belongs in the order, transcript or SQLite.
  const { GRAPHIDE_FACTORY_OPERATOR_TOKEN: _operator, ...workerEnv } = env;
  for (const key of Object.keys(workerEnv)) {
    if (key.toUpperCase().startsWith("FACTORY_")) delete workerEnv[key];
  }
  if (vars && isReviewSession(vars)) {
    const reviewEnv = Object.fromEntries(
      Object.entries(withoutPushCredentials(workerEnv)).filter(
        ([name]) => !name.toUpperCase().startsWith(FACTORY_ENV_PREFIX),
      ),
    );
    const platform = yield* HostProcess.Platform;
    return {
      ...reviewEnv,
      ...gitConfigEntriesEnv(reviewEnv, NO_PUSH_CONFIG, platform),
      // Point gh away from saved disk credentials so review shells cannot merge or approve PRs.
      GH_CONFIG_DIR: platform === "win32" ? "NUL" : "/nonexistent/t3-review-readonly",
      ...vars,
    };
  }
  if (vars) return { ...workerEnv, ...vars };
  const { GRAPHIDE_FACTORY_TOKEN: _secret, GRAPHIDE_FACTORY_URL: _url, ...rest } = workerEnv;
  return rest;
});

/**
 * What an agent that filters inherited names must set again for its tool shells. Codex drops names
 * like *TOKEN* and *KEY*, and Git fails outright on a GIT_CONFIG_COUNT without its keys.
 */
export const toolShellEnvironment = (
  vars: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv,
): Record<string, string> | undefined => {
  if (vars === undefined) return undefined;
  const review = isReviewSession(vars);
  const kept = (name: string) =>
    review
      ? /^(?:GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)|GH_CONFIG_DIR)$/iu.test(name)
      : name === `${FACTORY_ENV_PREFIX}TOKEN`;
  const inherited = Object.entries(env).filter(
    (entry): entry is [string, string] => kept(entry[0]) && entry[1] !== undefined,
  );
  return { ...vars, ...Object.fromEntries(inherited) };
};
