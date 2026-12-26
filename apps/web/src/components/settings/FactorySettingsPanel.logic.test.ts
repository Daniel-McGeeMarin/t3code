import type { FactoryAgentRoutingConfig } from "@t3tools/contracts/factory";
import { describe, expect, it } from "vite-plus/test";

import {
  countFactoryConfigChanges,
  factoryAgentOptionSelections,
  factoryProviderCooldownMs,
  factoryProviderQuickActions,
  filterFactoryRoles,
  formatDurationSeconds,
  moveFactoryAgent,
  nextFactoryFallback,
  parseDurationSeconds,
  pickFactoryAgent,
  removeFactoryAgent,
  sortFactoryProviders,
  splitFactoryProviderKey,
  toggleFactorySkipBackoffClass,
  validateFactoryConfig,
  withFactoryAgentOptions,
  withFactoryRetryPolicy,
  withFactoryRoleChain,
} from "./FactorySettingsPanel.logic";

const primary = { provider: "alpha", model: "large", options: { effort: "high" } };
const fallback = { provider: "beta", model: "medium" };

const config: FactoryAgentRoutingConfig = {
  version: 1,
  retry_policy: {
    backoff_seconds: [30, 300],
    skip_backoff_on: ["usage_limit", "permission_error"],
    downgrade_priority_on_speed_unavailable: true,
    circuit_breaker_threshold: 2,
    circuit_breaker_cooldown_seconds: 600,
  },
  roles: {
    "review.pre_merge_fast": {
      label: "Review · Pre-Merge Fast",
      group: "review",
      description: "Standard-risk audit",
      chain: [fallback],
    },
    "factory.execute": { label: "Factory · Execute", group: "factory", chain: [primary, fallback] },
    "factory.emergency": { label: "Factory · Emergency", group: "factory", chain: [primary] },
  },
};

describe("backoff durations", () => {
  it.each([
    ["30s", 30],
    ["5m", 300],
    ["1h", 3600],
    ["1m 30s", 90],
    ["1m30s", 90],
    ["2 min", 120],
    ["45 seconds", 45],
    ["90", 90],
    ["1.5m", 90],
  ])("reads %s as %i seconds", (text, seconds) => {
    expect(parseDurationSeconds(text)).toBe(seconds);
  });

  it.each(["", "soon", "5ms", "m", "5 x", "-5s"])("rejects %j", (text) => {
    expect(parseDurationSeconds(text)).toBeNull();
  });

  it.each([5, 30, 90, 300, 3600, 3725])("round-trips %i seconds through its label", (seconds) => {
    expect(parseDurationSeconds(formatDurationSeconds(seconds))).toBe(seconds);
  });

  it("labels durations with the largest whole units", () => {
    expect([30, 300, 90, 3600, 3725, 0].map(formatDurationSeconds)).toEqual([
      "30s",
      "5m",
      "1m 30s",
      "1h",
      "1h 2m 5s",
      "0s",
    ]);
  });
});

describe("provider health", () => {
  it("splits a provider key at its first colon only", () => {
    expect(splitFactoryProviderKey("alpha:vendor:large")).toEqual({
      provider: "alpha",
      model: "vendor:large",
    });
    expect(splitFactoryProviderKey("alpha")).toEqual({ provider: "alpha", model: null });
  });

  it("lists providers that need attention before healthy ones", () => {
    const row = (
      provider_id: string,
      status: "healthy" | "throttled" | "exhausted" | "paused",
    ) => ({
      provider_id,
      status,
      resets_at: null,
      last_error: null,
      alert_sent_at: null,
      updated_at: "2026-01-01T00:00:00Z",
    });
    expect(
      sortFactoryProviders([
        row("b:1", "healthy"),
        row("a:1", "healthy"),
        row("d:1", "paused"),
        row("c:1", "throttled"),
        row("e:1", "exhausted"),
      ]).map((provider) => provider.provider_id),
    ).toEqual(["e:1", "c:1", "d:1", "a:1", "b:1"]);
  });

  it("counts down only while a tripped provider has a future reset", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const resets_at = "2026-01-01T00:04:12Z";
    expect(factoryProviderCooldownMs({ status: "throttled", resets_at }, now)).toBe(252_000);
    expect(factoryProviderCooldownMs({ status: "healthy", resets_at }, now)).toBeNull();
    expect(factoryProviderCooldownMs({ status: "exhausted", resets_at: null }, now)).toBeNull();
    expect(factoryProviderCooldownMs({ status: "throttled", resets_at }, now + 300_000)).toBeNull();
    expect(factoryProviderCooldownMs({ status: "throttled", resets_at: "later" }, now)).toBeNull();
  });

  it("offers the actions that change a provider's state", () => {
    expect(factoryProviderQuickActions({ status: "healthy" })).toEqual(["pause"]);
    expect(factoryProviderQuickActions({ status: "healthy", consecutive_failures: 1 })).toEqual([
      "reset",
      "pause",
    ]);
    expect(factoryProviderQuickActions({ status: "throttled" })).toEqual(["reset", "pause"]);
    expect(factoryProviderQuickActions({ status: "exhausted" })).toEqual(["reset", "pause"]);
    expect(factoryProviderQuickActions({ status: "paused" })).toEqual(["resume"]);
  });
});

describe("unsaved changes", () => {
  it("counts one change per retry field and per role", () => {
    expect(countFactoryConfigChanges(config, config)).toBe(0);
    const edited = withFactoryRoleChain(
      withFactoryRetryPolicy(config, { backoff_seconds: [30], circuit_breaker_threshold: 3 }),
      "factory.execute",
      [fallback, primary],
    );
    expect(countFactoryConfigChanges(config, edited)).toBe(3);
  });

  it("ignores differences the Factory does not act on", () => {
    const reordered = withFactoryRetryPolicy(config, {
      skip_backoff_on: ["permission_error", "usage_limit"],
    });
    const emptyOptions = withFactoryRoleChain(config, "review.pre_merge_fast", [
      { ...fallback, options: {} },
    ]);
    expect(countFactoryConfigChanges(config, reordered)).toBe(0);
    expect(countFactoryConfigChanges(config, emptyOptions)).toBe(0);
  });

  it("returns to clean when an edit is undone", () => {
    const moved = moveFactoryAgent(config.roles["factory.execute"]!.chain, 0, 1);
    const restored = withFactoryRoleChain(
      config,
      "factory.execute",
      moveFactoryAgent(moved, 1, -1),
    );
    expect(countFactoryConfigChanges(config, restored)).toBe(0);
  });
});

describe("validation", () => {
  it("accepts the limits the Factory accepts", () => {
    const atLimits = withFactoryRetryPolicy(config, {
      backoff_seconds: [5, 3600, 5, 3600, 5],
      circuit_breaker_threshold: 20,
      circuit_breaker_cooldown_seconds: 86_400,
    });
    expect(validateFactoryConfig(atLimits).count).toBe(0);
    expect(
      validateFactoryConfig(withFactoryRetryPolicy(config, { backoff_seconds: [] })).count,
    ).toBe(0);
  });

  it("names each retry setting outside the Factory's limits", () => {
    const issues = validateFactoryConfig(
      withFactoryRetryPolicy(config, {
        backoff_seconds: [4],
        circuit_breaker_threshold: 0,
        circuit_breaker_cooldown_seconds: 10,
      }),
    );
    expect(issues).toMatchObject({
      backoff: "Each retry wait must be between 5s and 1h.",
      threshold: "Choose between 1 and 20 failures.",
      cooldown: "The cooldown must be between 30s and 24h.",
      count: 3,
    });
    expect(
      validateFactoryConfig(withFactoryRetryPolicy(config, { backoff_seconds: [5, 5, 5, 5, 5, 5] }))
        .backoff,
    ).toBe("Keep at most 5 retry waits.");
    expect(
      validateFactoryConfig(withFactoryRetryPolicy(config, { backoff_seconds: [3601] })).backoff,
    ).toBe("Each retry wait must be between 5s and 1h.");
  });

  it("flags a role whose ladder the Factory would reject", () => {
    const eleven = Array.from({ length: 11 }, () => fallback);
    expect(
      validateFactoryConfig(withFactoryRoleChain(config, "factory.execute", [])).roles,
    ).toEqual({ "factory.execute": "Add at least one agent." });
    expect(
      validateFactoryConfig(withFactoryRoleChain(config, "factory.execute", eleven)).roles,
    ).toEqual({ "factory.execute": "Keep at most 10 agents." });
    expect(
      validateFactoryConfig(
        withFactoryRoleChain(config, "review.pre_merge_fast", [{ provider: "a:b", model: "x" }]),
      ).roles,
    ).toEqual({ "review.pre_merge_fast": "Choose a provider and model for every agent." });
  });

  it("requires the roles every Factory turn falls back to", () => {
    const { "factory.emergency": _removed, ...roles } = config.roles;
    expect(validateFactoryConfig({ ...config, roles })).toMatchObject({
      roles: { "factory.emergency": "Add at least one agent." },
      count: 1,
    });
  });
});

describe("role filter", () => {
  it("orders roles by group, then key", () => {
    expect(filterFactoryRoles(config.roles, "all", "").map((entry) => entry.key)).toEqual([
      "factory.emergency",
      "factory.execute",
      "review.pre_merge_fast",
    ]);
  });

  it("narrows by group and by words in the label, key, description or agents", () => {
    const keys = (filter: Parameters<typeof filterFactoryRoles>[1], query: string) =>
      filterFactoryRoles(config.roles, filter, query).map((entry) => entry.key);
    expect(keys("review", "")).toEqual(["review.pre_merge_fast"]);
    expect(keys("workflow", "")).toEqual([]);
    expect(keys("all", "pre_merge")).toEqual(["review.pre_merge_fast"]);
    expect(keys("all", "audit")).toEqual(["review.pre_merge_fast"]);
    expect(keys("all", "ALPHA large")).toEqual(["factory.emergency", "factory.execute"]);
    expect(keys("factory", "medium")).toEqual(["factory.execute"]);
  });
});

describe("fallback ladder", () => {
  const chain = [primary, fallback];

  it("reorders within the ladder and leaves the ends in place", () => {
    expect(moveFactoryAgent(chain, 0, 1)).toEqual([fallback, primary]);
    expect(moveFactoryAgent(chain, 1, -1)).toEqual([fallback, primary]);
    expect(moveFactoryAgent(chain, 0, -1)).toBe(chain);
    expect(moveFactoryAgent(chain, 1, 1)).toBe(chain);
  });

  it("removes a fallback but never the last agent", () => {
    expect(removeFactoryAgent(chain, 0)).toEqual([fallback]);
    expect(removeFactoryAgent([primary], 0)).toEqual([primary]);
  });

  it("starts a new fallback on a provider the ladder lacks, then on an unused model", () => {
    const candidates = [
      { provider: "alpha", models: ["large", "small"] },
      { provider: "beta", models: ["medium"] },
      { provider: "gamma", models: ["tiny"] },
    ];
    expect(nextFactoryFallback(chain, candidates)).toEqual({ provider: "gamma", model: "tiny" });
    expect(nextFactoryFallback(chain, candidates.slice(0, 2))).toEqual({
      provider: "alpha",
      model: "small",
    });
    expect(nextFactoryFallback(chain, [{ provider: "beta", models: ["medium"] }])).toBeNull();
    expect(nextFactoryFallback(chain, [])).toBeNull();
  });

  it("keeps options on the same model and drops them on another", () => {
    expect(pickFactoryAgent(primary, "alpha", "large")).toBe(primary);
    expect(pickFactoryAgent(primary, "alpha", "small")).toEqual({
      provider: "alpha",
      model: "small",
    });
  });

  it("round-trips options between the Factory's map and the picker's list", () => {
    const agent = { provider: "alpha", model: "large", options: { effort: "high", fast: true } };
    const selections = factoryAgentOptionSelections(agent);
    expect(selections).toEqual([
      { id: "effort", value: "high" },
      { id: "fast", value: true },
    ]);
    expect(withFactoryAgentOptions(agent, selections)).toEqual(agent);
    expect(withFactoryAgentOptions(agent, undefined)).toEqual({
      provider: "alpha",
      model: "large",
    });
  });

  it("keeps failure classes it does not name when toggling one", () => {
    expect(toggleFactorySkipBackoffClass(["custom", "usage_limit"], "usage_limit", false)).toEqual([
      "custom",
    ]);
    expect(toggleFactorySkipBackoffClass(["custom"], "usage_limit", true)).toEqual([
      "custom",
      "usage_limit",
    ]);
    expect(toggleFactorySkipBackoffClass(["usage_limit"], "usage_limit", true)).toEqual([
      "usage_limit",
    ]);
  });
});
