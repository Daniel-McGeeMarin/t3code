import type {
  FactoryAgentEntry,
  FactoryAgentRetryPolicy,
  FactoryAgentRoleConfig,
  FactoryAgentRoutingConfig,
  FactoryProviderHealth,
} from "@t3tools/contracts/factory";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { normalizeSearchText } from "../../lib/utils";

export type FactoryRoleGroup = FactoryAgentRoleConfig["group"];
export type FactoryRoleFilter = FactoryRoleGroup | "all";
export type FactoryProviderQuickAction = "reset" | "pause" | "resume";

// These limits are the Factory's own; it rejects a save outside them.
export const FACTORY_BACKOFF_MIN_SECONDS = 5;
export const FACTORY_BACKOFF_MAX_SECONDS = 3600;
export const FACTORY_BACKOFF_MAX_STEPS = 5;
export const FACTORY_BREAKER_THRESHOLD_MIN = 1;
export const FACTORY_BREAKER_THRESHOLD_MAX = 20;
const FACTORY_BREAKER_COOLDOWN_MIN_SECONDS = 30;
const FACTORY_BREAKER_COOLDOWN_MAX_SECONDS = 86_400;
export const FACTORY_LADDER_MAX_AGENTS = 10;
const FACTORY_REQUIRED_ROLES: ReadonlyArray<string> = ["factory.execute", "factory.emergency"];
export const FACTORY_ROLE_GROUPS: ReadonlyArray<FactoryRoleGroup> = [
  "factory",
  "review",
  "workflow",
  "specialist",
];
export const FACTORY_SKIP_BACKOFF_CLASSES = [
  "usage_limit",
  "permission_error",
  "validation_error",
  "content_refusal",
] as const;

const DURATION_UNIT = "hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s";
const DURATION_TEXT = new RegExp(`^(?:\\s*\\d+(?:\\.\\d+)?\\s*(?:${DURATION_UNIT})\\s*)+$`, "u");
const DURATION_PART = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${DURATION_UNIT})`, "gu");

/** Seconds in `30s`, `5m`, `1h 30m` or a bare number of seconds; null for anything else. */
export function parseDurationSeconds(text: string): number | null {
  const input = text.trim().toLowerCase();
  if (/^\d+(?:\.\d+)?$/u.test(input)) return Math.round(Number(input));
  if (!DURATION_TEXT.test(input)) return null;
  let total = 0;
  for (const [, amount, unit] of input.matchAll(DURATION_PART)) {
    total += Number(amount) * (unit!.startsWith("h") ? 3600 : unit!.startsWith("m") ? 60 : 1);
  }
  return Math.round(total);
}

/** The shortest text `parseDurationSeconds` reads back to the same value. */
export function formatDurationSeconds(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const parts = [
    [Math.floor(total / 3600), "h"],
    [Math.floor((total % 3600) / 60), "m"],
    [total % 60, "s"],
  ] as const;
  return (
    parts
      .filter(([amount]) => amount > 0)
      .map(([amount, unit]) => `${amount}${unit}`)
      .join(" ") || "0s"
  );
}

/** A provider health row is keyed `provider:model`; older rows name the provider alone. */
export function splitFactoryProviderKey(providerId: string) {
  const separator = providerId.indexOf(":");
  return separator < 0
    ? { provider: providerId, model: null }
    : { provider: providerId.slice(0, separator), model: providerId.slice(separator + 1) };
}

const PROVIDER_STATUS_ORDER: Readonly<Record<FactoryProviderHealth["status"], number>> = {
  exhausted: 0,
  throttled: 1,
  paused: 2,
  healthy: 3,
};

/** Providers that need attention first, then by name. */
export function sortFactoryProviders(providers: ReadonlyArray<FactoryProviderHealth>) {
  return providers.toSorted(
    (left, right) =>
      PROVIDER_STATUS_ORDER[left.status] - PROVIDER_STATUS_ORDER[right.status] ||
      left.provider_id.localeCompare(right.provider_id),
  );
}

/** Milliseconds until a tripped provider recovers by itself, or null when nothing is counting down. */
export function factoryProviderCooldownMs(
  health: Pick<FactoryProviderHealth, "status" | "resets_at">,
  nowMs: number,
): number | null {
  if (health.status === "healthy" || health.resets_at === null) return null;
  const remaining = Date.parse(health.resets_at) - nowMs;
  return Number.isFinite(remaining) && remaining > 0 ? remaining : null;
}

export function factoryProviderQuickActions(
  health: Pick<FactoryProviderHealth, "status" | "consecutive_failures">,
): ReadonlyArray<FactoryProviderQuickAction> {
  if (health.status === "paused") return ["resume"];
  if (health.status === "healthy") {
    return (health.consecutive_failures ?? 0) > 0 ? ["reset", "pause"] : ["pause"];
  }
  return ["reset", "pause"];
}

/** The status a quick action leaves the provider in, shown while the Factory confirms it. */
export function factoryProviderStatusAfter(
  action: FactoryProviderQuickAction,
): FactoryProviderHealth["status"] {
  return action === "pause" ? "paused" : "healthy";
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameValue(item, right[index]))
    );
  }
  const leftKeys = Object.keys(left);
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        sameValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
}

// An agent with no options and one with an empty options map are the same choice.
function comparableRole(role: FactoryAgentRoleConfig | undefined) {
  return (
    role && {
      ...role,
      chain: role.chain.map((agent) => ({
        provider: agent.provider,
        model: agent.model,
        options: agent.options ?? {},
      })),
    }
  );
}

function comparableRetryPolicy(policy: FactoryAgentRetryPolicy) {
  // Which failure classes skip the wait matters; their order does not.
  return { ...policy, skip_backoff_on: policy.skip_backoff_on.toSorted() };
}

/** How many settings differ: one per retry policy field and one per role. */
export function countFactoryConfigChanges(
  saved: FactoryAgentRoutingConfig,
  draft: FactoryAgentRoutingConfig,
): number {
  const savedPolicy = comparableRetryPolicy(saved.retry_policy);
  const draftPolicy = comparableRetryPolicy(draft.retry_policy);
  const policyChanges = (Object.keys(draftPolicy) as Array<keyof FactoryAgentRetryPolicy>).filter(
    (field) => !sameValue(savedPolicy[field], draftPolicy[field]),
  ).length;
  const roleKeys = new Set([...Object.keys(saved.roles), ...Object.keys(draft.roles)]);
  const roleChanges = [...roleKeys].filter(
    (key) => !sameValue(comparableRole(saved.roles[key]), comparableRole(draft.roles[key])),
  ).length;
  return policyChanges + roleChanges;
}

export interface FactoryConfigIssues {
  readonly backoff: string | null;
  readonly threshold: string | null;
  readonly cooldown: string | null;
  /** Keyed by role. A role without a problem has no entry. */
  readonly roles: Readonly<Record<string, string>>;
  readonly count: number;
}

function ladderIssue(chain: ReadonlyArray<FactoryAgentEntry>, resolve: MessageResolver) {
  if (chain.length === 0) return resolve(msg("Add at least one agent."));
  if (chain.length > FACTORY_LADDER_MAX_AGENTS) {
    return resolve(msg`Keep at most ${{ max: FACTORY_LADDER_MAX_AGENTS }} agents.`);
  }
  return chain.some(
    (agent) => agent.provider === "" || /[\s:]/u.test(agent.provider) || agent.model.trim() === "",
  )
    ? resolve(msg("Choose a provider and model for every agent."))
    : null;
}

/** The problems the Factory would reject the config for, found before it is sent. */
export function validateFactoryConfig(
  config: FactoryAgentRoutingConfig,
  resolve: MessageResolver = mSource,
): FactoryConfigIssues {
  const policy = config.retry_policy;
  const range = {
    min: formatDurationSeconds(FACTORY_BACKOFF_MIN_SECONDS),
    max: formatDurationSeconds(FACTORY_BACKOFF_MAX_SECONDS),
  };
  const backoff =
    policy.backoff_seconds.length > FACTORY_BACKOFF_MAX_STEPS
      ? resolve(msg`Keep at most ${{ max: FACTORY_BACKOFF_MAX_STEPS }} retry waits.`)
      : policy.backoff_seconds.some(
            (seconds) =>
              !Number.isInteger(seconds) ||
              seconds < FACTORY_BACKOFF_MIN_SECONDS ||
              seconds > FACTORY_BACKOFF_MAX_SECONDS,
          )
        ? resolve(
            msg`Each retry wait must be between ${{ min: range.min }} and ${{ max: range.max }}.`,
          )
        : null;
  const threshold =
    Number.isInteger(policy.circuit_breaker_threshold) &&
    policy.circuit_breaker_threshold >= FACTORY_BREAKER_THRESHOLD_MIN &&
    policy.circuit_breaker_threshold <= FACTORY_BREAKER_THRESHOLD_MAX
      ? null
      : resolve(
          msg`Choose between ${{ min: FACTORY_BREAKER_THRESHOLD_MIN }} and ${{ max: FACTORY_BREAKER_THRESHOLD_MAX }} failures.`,
        );
  const cooldown =
    Number.isInteger(policy.circuit_breaker_cooldown_seconds) &&
    policy.circuit_breaker_cooldown_seconds >= FACTORY_BREAKER_COOLDOWN_MIN_SECONDS &&
    policy.circuit_breaker_cooldown_seconds <= FACTORY_BREAKER_COOLDOWN_MAX_SECONDS
      ? null
      : resolve(
          msg`The cooldown must be between ${{ min: formatDurationSeconds(FACTORY_BREAKER_COOLDOWN_MIN_SECONDS) }} and ${{ max: formatDurationSeconds(FACTORY_BREAKER_COOLDOWN_MAX_SECONDS) }}.`,
        );
  const roles: Record<string, string> = {};
  for (const key of new Set([...FACTORY_REQUIRED_ROLES, ...Object.keys(config.roles)])) {
    const issue = ladderIssue(config.roles[key]?.chain ?? [], resolve);
    if (issue !== null) roles[key] = issue;
  }
  return {
    backoff,
    threshold,
    cooldown,
    roles,
    count:
      [backoff, threshold, cooldown].filter((issue) => issue !== null).length +
      Object.keys(roles).length,
  };
}

export interface FactoryRoleEntry {
  readonly key: string;
  readonly role: FactoryAgentRoleConfig;
}

/** Roles in a group that match the search, in group then key order. */
export function filterFactoryRoles(
  roles: FactoryAgentRoutingConfig["roles"],
  filter: FactoryRoleFilter,
  query: string,
): ReadonlyArray<FactoryRoleEntry> {
  const tokens = normalizeSearchText(query).split(" ").filter(Boolean);
  return Object.entries(roles)
    .map(([key, role]) => ({ key, role }))
    .filter(({ key, role }) => {
      if (filter !== "all" && role.group !== filter) return false;
      const haystack = normalizeSearchText(
        [
          key,
          role.label,
          role.description ?? "",
          ...role.chain.flatMap((agent) => [agent.provider, agent.model]),
        ].join(" "),
      );
      return tokens.every((token) => haystack.includes(token));
    })
    .toSorted(
      (left, right) =>
        FACTORY_ROLE_GROUPS.indexOf(left.role.group) -
          FACTORY_ROLE_GROUPS.indexOf(right.role.group) || left.key.localeCompare(right.key),
    );
}

export function moveFactoryAgent(
  chain: ReadonlyArray<FactoryAgentEntry>,
  index: number,
  direction: -1 | 1,
): ReadonlyArray<FactoryAgentEntry> {
  const target = index + direction;
  if (index < 0 || index >= chain.length || target < 0 || target >= chain.length) return chain;
  const next = [...chain];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

/** A role always keeps one agent, so the last one stays. */
export function removeFactoryAgent(
  chain: ReadonlyArray<FactoryAgentEntry>,
  index: number,
): ReadonlyArray<FactoryAgentEntry> {
  return chain.length <= 1 ? chain : chain.filter((_, position) => position !== index);
}

export interface FactoryAgentCandidate {
  readonly provider: string;
  readonly models: ReadonlyArray<string>;
}

/**
 * The agent a new fallback starts as: a provider the ladder does not use yet, else another model
 * of one it does. Null when every candidate is already on the ladder.
 */
export function nextFactoryFallback(
  chain: ReadonlyArray<FactoryAgentEntry>,
  candidates: ReadonlyArray<FactoryAgentCandidate>,
): FactoryAgentEntry | null {
  const used = new Set(chain.map((agent) => `${agent.provider}:${agent.model}`));
  const usedProviders = new Set(chain.map((agent) => agent.provider));
  const pairs = candidates.flatMap(({ provider, models }) =>
    models.map((model) => ({ provider, model })),
  );
  return (
    pairs.find((pair) => !usedProviders.has(pair.provider)) ??
    pairs.find((pair) => !used.has(`${pair.provider}:${pair.model}`)) ??
    null
  );
}

/** Picking the same model again keeps its options; another model starts with its defaults. */
export function pickFactoryAgent(
  current: FactoryAgentEntry,
  provider: string,
  model: string,
): FactoryAgentEntry {
  return current.provider === provider && current.model === model ? current : { provider, model };
}

export function factoryAgentOptionSelections(
  agent: FactoryAgentEntry,
): ReadonlyArray<ProviderOptionSelection> {
  return Object.entries(agent.options ?? {}).map(([id, value]) => ({ id, value }));
}

export function withFactoryAgentOptions(
  agent: FactoryAgentEntry,
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
): FactoryAgentEntry {
  const options = Object.fromEntries((selections ?? []).map(({ id, value }) => [id, value]));
  return Object.keys(options).length === 0
    ? { provider: agent.provider, model: agent.model }
    : { provider: agent.provider, model: agent.model, options };
}

export function withFactoryRoleChain(
  config: FactoryAgentRoutingConfig,
  roleKey: string,
  chain: ReadonlyArray<FactoryAgentEntry>,
): FactoryAgentRoutingConfig {
  const role = config.roles[roleKey];
  return role === undefined
    ? config
    : { ...config, roles: { ...config.roles, [roleKey]: { ...role, chain } } };
}

export function withFactoryRetryPolicy(
  config: FactoryAgentRoutingConfig,
  patch: Partial<FactoryAgentRetryPolicy>,
): FactoryAgentRoutingConfig {
  return { ...config, retry_policy: { ...config.retry_policy, ...patch } };
}

/** Classes the Factory already skips but this panel does not name stay as they are. */
export function toggleFactorySkipBackoffClass(
  classes: ReadonlyArray<string>,
  failureClass: string,
  skip: boolean,
): ReadonlyArray<string> {
  const without = classes.filter((entry) => entry !== failureClass);
  return skip ? [...without, failureClass] : without;
}
