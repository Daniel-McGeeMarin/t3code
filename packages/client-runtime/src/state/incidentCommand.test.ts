import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ProductionHealthSnapshot,
  UnifiedIncident,
  UnifiedIncidentFeed,
} from "@t3tools/contracts/factory";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";
import {
  applyOptimisticIncidentOverlay,
  buildIncidentGraphTopology,
  findUnifiedIncident,
  fixPipelineSteps,
  formatDurationSeconds,
  formatIncidentClock,
  formatModelBadge,
  incidentDowntimeMetrics,
  incidentServerNow,
  primaryIncidentChatRef,
  productionOverviewState,
  readIncidentFeed,
  reconcileIncidentRoom,
  replicaParitySummary,
  resolveUnifiedIncidentSelection,
  selectUnifiedIncidents,
  sortAffectedCustomers,
  unifiedIncidentLookupId,
} from "./incidentCommand.ts";
import type { FocusServer } from "./focusServer.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

function sampleProduction(patch: Partial<ProductionHealthSnapshot> = {}): ProductionHealthSnapshot {
  return {
    status: "stalled",
    observedAt: "2026-12-25T07:15:00Z",
    runningVms: 0,
    queuedJobs: 572,
    oldestQueueWaitSeconds: 410,
    stalledRegions: ["us-east-1"],
    slowQueries: [{ name: "claim_next_job", region: "us-east-1", durationSeconds: 28.4, count: 6 }],
    replicas: [
      { name: "prod-a", role: "leader", version: "v1.42.1", ready: true },
      { name: "prod-b", role: "standby", version: "v1.42.0", ready: true },
    ],
    stale: false,
    converged: false,
    ...patch,
  };
}

function sampleIncident(patch: Partial<UnifiedIncident> = {}): UnifiedIncident {
  return {
    id: "task-lead-1",
    title: "Regional job pickup stall",
    incidentKey: "platform:pickup:us-east-1",
    generation: 2,
    platform: true,
    status: "stalled",
    stage: "patching",
    openedAt: "2026-12-25T07:09:00Z",
    startedAt: "2026-12-25T07:09:00Z",
    containedAt: null,
    recoveredAt: null,
    downtimeSeconds: 360,
    alarmState: "firing",
    ringAt: "2026-12-25T07:14:00Z",
    emergencyDismissedAt: null,
    regions: ["us-east-1"],
    alertCount: 31,
    affectedCustomers: [
      {
        customer: "Org Beta",
        status: "green",
        alertCount: 2,
        firstSeenAt: "2026-12-25T07:10:00Z",
        lastSeenAt: "2026-12-25T07:12:00Z",
        detectors: [
          {
            detector: "timeout_spike",
            region: "us-east-1",
            status: "green",
            alertCount: 2,
            firstSeenAt: "2026-12-25T07:10:00Z",
            lastSeenAt: "2026-12-25T07:12:00Z",
          },
        ],
      },
      {
        customer: "Org Alpha",
        status: "stalled",
        alertCount: 14,
        firstSeenAt: "2026-12-25T07:09:00Z",
        lastSeenAt: "2026-12-25T07:15:00Z",
        detectors: [
          {
            detector: "pickup",
            region: "us-east-1",
            status: "stalled",
            alertCount: 14,
            firstSeenAt: "2026-12-25T07:09:00Z",
            lastSeenAt: "2026-12-25T07:15:00Z",
          },
        ],
      },
    ],
    coordination: {
      commander: {
        taskId: "task-lead-1",
        title: "Regional job pickup stall",
        state: "running",
        active: true,
        role: "emergency",
        threadId: ThreadId.make("thread-commander"),
        environmentId: envA,
        model: { provider: "codex", model: "gpt-6.3-astra", serviceTier: "priority" },
        startedAt: "2026-12-25T07:09:10Z",
        endedAt: null,
      },
      supporting: [
        {
          taskId: "task-absorbed-1",
          title: "Org Beta timeout spike",
          state: "done",
          active: false,
          role: "emergency",
          threadId: ThreadId.make("thread-absorbed-1"),
          environmentId: envA,
          model: { provider: "codex", model: "gpt-6.3-astra", serviceTier: "default" },
          startedAt: "2026-12-25T07:10:05Z",
          endedAt: "2026-12-25T07:11:00Z",
        },
      ],
      fixes: [
        {
          taskId: "task-fix-1",
          title: "Add composite index for job pickup query",
          state: "running",
          active: true,
          role: "execute",
          threadId: ThreadId.make("thread-fix-1"),
          environmentId: envA,
          model: { provider: "codex", model: "gpt-6.3-astra", serviceTier: "priority" },
          startedAt: "2026-12-25T07:11:30Z",
          endedAt: null,
          repo: "example/ci-runner",
          stage: "patching",
          sev1FastPath: true,
          review: "post_hoc",
          delivery: {
            phase: "ci_checks",
            prNumber: 748,
            prUrl: "https://github.com/example/ci-runner/pull/748",
          },
          audit: null,
        },
      ],
      activeFixTaskId: "task-fix-1",
      edges: [
        { from: "task-absorbed-1", to: "task-lead-1", kind: "absorbed_into" },
        { from: "task-lead-1", to: "task-fix-1", kind: "repaired_by" },
      ],
    },
    ...patch,
  };
}

describe("incidentCommand", () => {
  it("deduplicates across servers (live before stale) and resolves absorbed/fix task IDs", () => {
    const lead = sampleIncident();
    const recovered = sampleIncident({
      id: "task-old-1",
      incidentKey: "old:key",
      status: "recovered",
      alarmState: "none",
      recoveredAt: "2026-12-25T06:30:00Z",
    });
    const staleFeed: UnifiedIncidentFeed = {
      environmentId: envB,
      serverTime: "2026-12-25T07:15:00Z",
      production: sampleProduction({ stale: true }),
      incidents: [recovered, lead],
    };
    const liveFeed: UnifiedIncidentFeed = {
      environmentId: envA,
      serverTime: "2026-12-25T07:15:10Z",
      production: sampleProduction(),
      incidents: [lead],
    };

    const items = selectUnifiedIncidents([
      { environmentId: envB, status: "stale", feed: staleFeed },
      { environmentId: envA, status: "live", feed: liveFeed },
    ]);
    expect(items.map((item) => [item.incident.id, item.stale])).toEqual([
      ["task-lead-1", false],
      ["task-old-1", true],
    ]);
    expect(findUnifiedIncident(items, "task-absorbed-1")?.incident.id).toBe("task-lead-1");
    expect(findUnifiedIncident(items, "task-fix-1")?.incident.id).toBe("task-lead-1");
    expect(findUnifiedIncident(items, "platform:pickup:us-east-1")?.incident.id).toBe(
      "task-lead-1",
    );
  });

  it("keeps the newest copy of an incident: live, then generation, then server time", () => {
    const copy = (
      environmentId: EnvironmentId,
      status: "live" | "stale",
      generation: number,
      serverTime: string,
    ) => ({
      environmentId,
      status,
      feed: {
        environmentId,
        serverTime,
        production: sampleProduction(),
        incidents: [sampleIncident({ generation })],
      },
    });
    const early = "2026-12-25T07:15:00Z";
    const late = "2026-12-25T07:15:10Z";
    const pick = (...feeds: ReturnType<typeof copy>[]) => {
      const [item] = selectUnifiedIncidents(feeds);
      return [item?.environmentId, item?.incident.generation, item?.serverTime];
    };
    expect(pick(copy(envA, "live", 2, late), copy(envB, "live", 3, early))).toEqual([
      envB,
      3,
      early,
    ]);
    expect(pick(copy(envA, "live", 3, early), copy(envB, "live", 3, late))).toEqual([
      envB,
      3,
      late,
    ]);
    expect(pick(copy(envA, "stale", 4, late), copy(envB, "live", 3, early))).toEqual([
      envB,
      3,
      early,
    ]);
  });

  it("never turns a running clock back when a server repeats its cached answer", () => {
    const room = (fetchedAtMs: number, serverTime = "2026-12-25T07:15:00Z") => ({
      loading: false,
      feeds: [
        {
          environmentId: envA,
          status: "live" as const,
          fetchedAtMs,
          feed: {
            environmentId: envA,
            serverTime,
            production: sampleProduction(),
            incidents: [sampleIncident()],
          },
        },
      ],
    });
    const now = (shown: ReturnType<typeof room>, at: number) => {
      const { feed, fetchedAtMs } = shown.feeds[0]!;
      return incidentServerNow({ serverTime: feed.serverTime, fetchedAtMs }, at);
    };
    const first = room(1_000);
    const before = now(first, 6_000);
    const second = reconcileIncidentRoom(first, room(6_000));
    const third = reconcileIncidentRoom(second, room(11_000));
    expect(now(second, 6_000)).toBe(before);
    expect(now(third, 11_000)).toBe(before + 5_000);
    // A new answer brings its own anchor.
    expect(
      reconcileIncidentRoom(third, room(16_000, "2026-12-25T07:15:15Z")).feeds[0]!.fetchedAtMs,
    ).toBe(16_000);
    // A poll that only toggled its waiting flag hands back the same room.
    expect(reconcileIncidentRoom(third, { ...third, feeds: [...third.feeds] })).toBe(third);
    expect(reconcileIncidentRoom(third, { ...third, loading: true })).not.toBe(third);
  });

  it("opens a merged or pager link on the incident that owns it, and says when none does", () => {
    const [lead] = selectUnifiedIncidents([
      {
        environmentId: envA,
        status: "live",
        feed: {
          environmentId: envA,
          serverTime: "2026-12-25T07:15:00Z",
          production: sampleProduction(),
          incidents: [sampleIncident()],
        },
      },
    ]);
    const items = [lead!];
    const pager = { items, requestedId: "pager-generation", aliasId: "task-lead-1" };
    expect(unifiedIncidentLookupId(pager)).toBeNull();
    expect(resolveUnifiedIncidentSelection(pager).selected).toBe(lead);

    const merged = { items: [], requestedId: "task-merged-away" };
    expect(unifiedIncidentLookupId(merged)).toBe("task-merged-away");
    expect(resolveUnifiedIncidentSelection({ ...merged, lookupItems: items }).selected).toBe(lead);
    expect(resolveUnifiedIncidentSelection({ ...merged, loading: true }).missing).toBe(false);
    expect(resolveUnifiedIncidentSelection({ ...merged, uncovered: true })).toEqual({
      selected: undefined,
      missing: true,
      hasUncoveredGap: true,
    });
    expect(resolveUnifiedIncidentSelection({ items }).selected).toBe(lead);
  });

  it("computes live ticking downtime anchored against serverTime and freezes on recovery", () => {
    const active = sampleIncident({
      startedAt: "2026-12-25T07:09:00Z",
      containedAt: "2026-12-25T07:14:30Z",
      recoveredAt: null,
      downtimeSeconds: 360,
      status: "contained",
    });
    const fetchedAtMs = 1_000_000;
    const live = incidentDowntimeMetrics(active, fetchedAtMs + 15_000, {
      serverTimeIso: "2026-12-25T07:15:00Z",
      fetchedAtMs,
    });
    expect(live.ongoing).toBe(true);
    expect(live.totalSeconds).toBe(375);
    expect(live.timeToContainSeconds).toBe(330);
    expect(live.timeToRecoverSeconds).toBeNull();
    expect(formatIncidentClock(live.totalSeconds)).toBe("06:15");

    const recovered = sampleIncident({
      startedAt: "2026-12-25T07:09:00Z",
      containedAt: "2026-12-25T07:14:30Z",
      recoveredAt: "2026-12-25T07:24:05Z",
      status: "recovered",
    });
    const frozen = incidentDowntimeMetrics(recovered, Date.parse("2026-12-25T09:00:00Z"));
    expect(frozen.ongoing).toBe(false);
    expect(frozen.totalSeconds).toBe(905);
    expect(frozen.timeToRecoverSeconds).toBe(905);
    expect(formatIncidentClock(frozen.totalSeconds)).toBe("15:05");
  });

  it("formats model badges, durations, replica parity, customers, and fix pipeline steps", () => {
    expect(
      formatModelBadge({ provider: "codex", model: "gpt-6.3-astra", serviceTier: "priority" }),
    ).toBe("Astra 6.3 · Priority");
    expect(
      formatModelBadge({
        provider: "claudeAgent",
        model: "claude-opus-5-6",
        serviceTier: "default",
      }),
    ).toBe("Opus 5.6");
    expect(formatDurationSeconds(410)).toBe("6m 50s");
    expect(formatDurationSeconds(null)).toBe("--");

    expect(replicaParitySummary(sampleProduction())).toEqual({
      state: "drifted",
      label: "Drifted",
      detail: "leader v1.42.1 ≠ standby v1.42.0",
    });
    expect(
      replicaParitySummary(
        sampleProduction({
          converged: true,
          replicas: [
            { name: "prod-a", role: "leader", version: "v1.42.1", ready: true },
            { name: "prod-b", role: "standby", version: "v1.42.1", ready: true },
          ],
        }),
      ),
    ).toEqual({
      state: "converged",
      label: "Converged · v1.42.1",
      detail: "2/2 replicas in parity",
    });

    expect(
      replicaParitySummary(
        sampleProduction({
          converged: null,
          replicas: [{ name: "prod-a", role: "leader", version: "v1.42.1" }],
        }),
      ),
    ).toEqual({
      state: "single",
      label: "leader v1.42.1",
      detail: "prod-a (readiness unknown)",
    });

    const healthyFeed: UnifiedIncidentFeed = {
      environmentId: envA,
      serverTime: "2026-12-25T07:20:00Z",
      production: sampleProduction({ status: "healthy", stale: false }),
      incidents: [],
    };
    expect(
      productionOverviewState([{ environmentId: envA, status: "live", feed: healthyFeed }], 0)
        .clear,
    ).toBe(true);
    expect(
      productionOverviewState([{ environmentId: envA, status: "live", feed: healthyFeed }], 1)
        .clear,
    ).toBe(false);
    expect(
      productionOverviewState(
        [
          { environmentId: envA, status: "live", feed: healthyFeed },
          { environmentId: envB, status: "stale", feed: healthyFeed },
        ],
        0,
      ).clear,
    ).toBe(false);
    expect(
      productionOverviewState(
        [
          { environmentId: envA, status: "live", feed: healthyFeed },
          {
            environmentId: envB,
            status: "live",
            feed: { ...healthyFeed, environmentId: envB, production: sampleProduction() },
          },
        ],
        0,
      ).clear,
    ).toBe(false);

    const incident = sampleIncident();
    const sorted = sortAffectedCustomers(incident.affectedCustomers);
    expect(sorted.map((c) => c.customer)).toEqual(["Org Alpha", "Org Beta"]);

    const steps = fixPipelineSteps(incident.coordination.fixes[0]!, incident);
    expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
      "diagnosing:completed",
      "containing:pending",
      "patching:active",
      "deploying:pending",
      "converging:pending",
    ]);

    const topology = buildIncidentGraphTopology(incident);
    expect(topology.activeFix?.taskId).toBe("task-fix-1");
    expect(topology.commanderIsActiveFix).toBe(false);
    expect(primaryIncidentChatRef(incident, envA)).toEqual({
      kind: "fix",
      ref: { environmentId: envA, threadId: ThreadId.make("thread-fix-1") },
    });

    // A closed historical repair is kept as secondary and never promoted as the active fix.
    const closedOnly: UnifiedIncident = {
      ...incident,
      coordination: {
        ...incident.coordination,
        activeFixTaskId: null,
        fixes: [
          {
            ...incident.coordination.fixes[0]!,
            stage: "closed",
            active: false,
          },
        ],
      },
    };
    const closedTopology = buildIncidentGraphTopology(closedOnly);
    expect(closedTopology.activeFix).toBeNull();
    expect(closedTopology.secondaryFixes).toHaveLength(1);
    expect(primaryIncidentChatRef(closedOnly, envA)).toEqual({
      kind: "commander",
      ref: { environmentId: envA, threadId: ThreadId.make("thread-commander") },
    });

    const optimistic = applyOptimisticIncidentOverlay(incident, {
      alarmState: "cancelled",
      ringAt: null,
      status: "contained",
      appliedAtMs: 1000,
    });
    expect(optimistic.alarmState).toBe("cancelled");
    expect(optimistic.status).toBe("contained");
  });

  it("seeds War Room immediately from server.board.incidentFeed while the query is loading", () => {
    const incident = sampleIncident();
    const server = {
      environmentId: envA,
      status: "live",
      board: {
        environmentId: envA,
        updatedAt: "2026-12-25T07:16:00Z",
        incidentFeed: {
          serverTime: "2026-12-25T07:16:00Z",
          production: sampleProduction(),
          incidents: [incident],
        },
      },
    } as unknown as FocusServer;
    const seeded = readIncidentFeed(server, AsyncResult.initial(true));
    expect(seeded).not.toBe("loading");
    expect(seeded).not.toBe("unavailable");
    expect(seeded).not.toBe("unsupported");
    if (typeof seeded === "object") {
      expect(seeded.status).toBe("live");
      expect(seeded.feed.environmentId).toBe(envA);
      expect(seeded.feed.incidents.map((item) => item.id)).toEqual([incident.id]);
    }

    expect(readIncidentFeed(server, AsyncResult.initial(true), { allowBoardSeed: false })).toBe(
      "loading",
    );
  });
});
