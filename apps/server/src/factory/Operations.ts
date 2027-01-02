import {
  canDismissIncident,
  incidentVerdict,
  isIncidentClosed,
  type FactoryDigest,
  type FocusIncident,
  type FactoryGraphActionResult,
  type FactoryGraphAction,
  type FactoryOpsAction,
  type FocusItem,
  type FocusSource,
  FactoryIncidentFeed,
  type UnifiedIncidentFeed,
} from "@t3tools/contracts/factory";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import type { GraphAction } from "./GraphActions.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { AgentAwarenessRelay } from "../relay/AgentAwarenessRelay.ts";
import { forkParked } from "../serverActivation.ts";
import * as Workflows from "../workflows/Workflows.ts";
import {
  entries,
  type Entry,
  type Feed,
  type Feeds,
  projectBoard,
  withFactory,
} from "./BoardProjection.ts";
import * as CheckIn from "./CheckInSource.ts";
import * as Commands from "./Commands.ts";
import * as Graph from "./Graph.ts";
import * as Pager from "./PagerSource.ts";
import { FactoryAuthority } from "./FactoryAuthority.ts";
import * as FactoryProjection from "./FactoryProjection.ts";
import * as PipelineHealth from "./PipelineHealth.ts";
import * as SourceIO from "./SourceIO.ts";
import { compact, encodeJson, FactoryError, nowIso } from "./ThreadLedger.ts";
import * as WorkflowSource from "./WorkflowSource.ts";

const isFactoryError = Schema.is(FactoryError);

const patchTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  dateStyle: "medium",
  timeStyle: "short",
});

// Keep pager and workflow strings inert inside the Markdown shown in chat.
// A long one ends on a whole word and says it was cut, never mid-word.
function evidence(value: string) {
  const limit = 480;
  const flat = compact(value, limit + 1);
  const text =
    Array.from(flat).length > limit
      ? compact(flat, limit)
          .replace(/\s+\S*$/u, "")
          .replace(/[\s.,;:]+$/u, "") + "…"
      : flat;
  return text.replace(/[\\`*_{}[\]()<>!|~]/g, "\\$&");
}

function incidentBrief(incident: FocusIncident, requests: readonly FocusItem[]) {
  const verdict = incidentVerdict(incident);
  const labels = {
    needs_human: "Needs you",
    diagnosing: "Diagnosing",
    mitigated: "Mitigated",
    false_alarm: "False alarm",
    resolved: "Resolved",
  };
  const closed = verdict === "resolved" || verdict === "false_alarm";
  const decision =
    !closed &&
    requests.find(
      (item) =>
        !item.staleEvidence &&
        item.options.length &&
        ((item.source === "workflows" && item.incidentId === incident.id) ||
          (item.kind === "needs_human" && item.threadId === incident.threadId)),
    );
  const canDismiss = canDismissIncident(incident);
  const action = incident.decision
    ? [
        evidence(incident.decision.note),
        ...incident.decision.options.map((option) => "  - " + evidence(option)),
      ].join("\n")
    : decision
      ? evidence(
          decision.kind === "needs_human"
            ? decision.recommendation.trim() || decision.title
            : decision.title,
        )
      : verdict === "needs_human"
        ? canDismiss
          ? "Confirm whether the impact is ongoing. If it is, request mitigation here. If the alert is incorrect, mark it as a false alarm in the War Room."
          : "Confirm whether the impact is ongoing and decide whether to continue the current mitigation or request a change."
        : closed
          ? "None. This incident is closed."
          : "None right now. Monitor the War Room for a change.";
  const patch = incident.hotpatch;
  const expiry = patch?.expiresAt ? Date.parse(patch.expiresAt) : NaN;
  const hotpatch = patch?.active
    ? evidence(patch.summary) +
      (Number.isFinite(expiry)
        ? " · expires " + patchTime.format(expiry) + " PT"
        : " · no expiry reported")
    : "None";
  // One short labeled row per fact, so the brief scans as a list instead of four paragraphs.
  const row = (label: string, value: string) => "- **" + label + ":** " + value;
  return [
    "### " + evidence(incident.title),
    [
      row(
        "Verdict",
        labels[verdict] +
          (closed || incident.activeAlarms === undefined
            ? ""
            : " · Active alarms " + incident.activeAlarms),
      ),
      row("Customer impact", evidence(incident.impact || incident.whatBroke)),
      row("Active hotpatch", hotpatch),
      row("Action needed", action),
    ].join("\n"),
  ].join("\n\n");
}

export const make = Effect.gen(function* () {
  const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  const sql = yield* SqlClient.SqlClient;
  const factory = yield* FactoryAuthority;
  const io = yield* SourceIO.make;
  const workflows = yield* Workflows.Workflows;
  const submit = yield* Commands.make;
  const resolveLinks = Effect.fn("Focus.resolveLinks")(function* (
    rows: readonly Entry[],
    pagerFeed: Feed,
  ) {
    const resolved = new Map<string, ThreadId>();
    if (pagerFeed.incidentRunKeys?.size) {
      const chats = yield* sql<{ generation: string; thread_id: string }>`
        SELECT fire.key AS generation, step.thread_id
        FROM json_each(${encodeJson(Object.fromEntries(pagerFeed.incidentRunKeys))}) AS fire
        CROSS JOIN workflow_runs AS run
          ON run.workflow = 'incident' AND run.idempotency_key = fire.value
        JOIN workflow_steps AS step ON step.rowid = (
          SELECT rowid FROM workflow_steps
          WHERE run_id = run.run_id AND kind = 'agent' AND thread_id GLOB 'workflow:*'
            AND name NOT GLOB 'stage1-*' AND name NOT GLOB 'repair-*'
            AND name NOT GLOB 'fix-*' AND name NOT GLOB 'root-cause-pr*'
          ORDER BY started_at DESC, rowid DESC LIMIT 1
        )
        JOIN orchestration_v2_projection_threads t ON t.thread_id = step.thread_id
        WHERE (step.environment_id IS NULL OR step.environment_id = ${environmentId})
          AND t.deleted_at IS NULL AND t.archived_at IS NULL`;
      for (const chat of chats)
        resolved.set("incident:" + chat.generation, ThreadId.make(chat.thread_id));
    }
    const candidates = new Map<string, string[]>();
    for (const row of rows) {
      const ids = candidates.get(row.ref) ?? [];
      for (const link of row.links ?? []) {
        if (link.environmentId && link.environmentId !== environmentId) continue;
        if (row.source === "workflows") ids.unshift(link.threadId);
        else ids.push(link.threadId);
      }
      candidates.set(row.ref, ids);
    }
    for (const [generation, chats] of pagerFeed.incidentThreadIds ?? []) {
      const ref = "incident:" + generation;
      candidates.set(ref, [...(candidates.get(ref) ?? []), ...chats]);
    }
    const ids = [...new Set([...candidates.values()].flat())];
    if (!ids.length) return resolved;
    const active = yield* sql<{ thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND archived_at IS NULL AND thread_id IN (SELECT value FROM json_each(${encodeJson(ids)}))`;
    const available = new Set(active.map((t) => t.thread_id));
    for (const [ref, candidateIds] of candidates) {
      const id = candidateIds.find((candidate) => available.has(candidate));
      if (id && !resolved.has(ref)) resolved.set(ref, ThreadId.make(id));
    }
    return resolved;
  });
  const dependencyGraph = yield* Graph.make(io, environmentId);
  const pipeline = yield* PipelineHealth.make;
  const lock = yield* Semaphore.make(1);
  const threadFeed = WorkflowSource.local.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const pager = Effect.fnUntraced(function* (now: string) {
    const pending = yield* sql<{
      mitigation_id: string;
    }>`SELECT mitigation_id FROM focus_undo_receipts WHERE confirmed_at IS NULL`;
    return yield* Pager.read(io, new Set(pending.map((row) => row.mitigation_id)), now);
  });
  let feeds: Feeds | undefined;
  let externalReadAt = -Infinity;
  let externalFeedGeneration = 0;

  // One external snapshot per server, regardless of the number of connected devices.
  // Local submissions re-read their owning sources even during a background HTTP refresh.
  const load = Effect.fn("Focus.load")(function* (mode: "read" | "submit" | "local") {
    if (mode === "submit") yield* io.clearBoard;
    const at = yield* nowIso;
    const previous = feeds;
    const readExternal =
      mode === "submit" ||
      (mode === "read" && (!previous || Date.parse(at) - externalReadAt >= 30_000));
    if (readExternal) externalFeedGeneration += 1;
    const read = <E>(key: FocusSource, source: Effect.Effect<Feed, E>) => {
      const last = previous?.[key];
      if (!readExternal && key !== "threads" && key !== "workflows")
        return Effect.succeed<Feed>(last ?? { rows: [], status: "offline", asOf: null });
      return source.pipe(
        Effect.map((feed): Feed => ({ status: "fresh", asOf: at, ...feed })),
        Effect.catch((error) =>
          Effect.succeed<Feed>({
            ...last,
            rows: last?.rows ?? [],
            asOf: last?.asOf ?? null,
            status:
              isFactoryError(error) && error.status === 401
                ? "unauthorized"
                : last?.asOf
                  ? "stale"
                  : "offline",
          }),
        ),
      );
    };
    const current = yield* Effect.all(
      {
        pager: read("pager", pager(at)),
        checkin: read("checkin", CheckIn.read(io, at, dependencyGraph.factoryEnabled)),
        handoffs: read("handoffs", CheckIn.handoffs(io)),
        outgoing: read("outgoing", CheckIn.waiting(io)),
        workflows: read(
          "workflows",
          workflows.questions.pipe(
            Effect.map((questions) => ({ rows: questions.map(WorkflowSource.question) })),
          ),
        ),
        threads: read("threads", threadFeed),
      },
      { concurrency: 6 },
    );
    if (mode !== "local") {
      feeds =
        readExternal || !feeds
          ? current
          : { ...feeds, workflows: current.workflows, threads: current.threads };
    }
    if (readExternal) externalReadAt = Date.parse(at);
    const rows = entries(current, environmentId);
    const links = yield* resolveLinks(rows, current.pager);
    return {
      ...projectBoard(environmentId, current, rows, links, at),
      workflows: current.workflows.rows,
      dismissals: current.pager.dismissals,
      silences: current.pager.silences,
      generationBySource: current.pager.generationBySource,
    };
  });
  const refresh = (mode: "read" | "submit") => lock.withPermits(1)(load(mode));

  const INCIDENTS_CACHE_TTL_MS = 15_000;
  const INCIDENTS_SYNTHETIC_TTL_MS = 5_000;
  const INCIDENTS_STALE_GRACE_MS = 60_000;
  const INCIDENTS_UPSTREAM_TIMEOUT_MS = 6_000;
  const INCIDENTS_MAINTENANCE_TIMEOUT_MS = 10_000;
  const INCIDENTS_UPSTREAM_BACKOFF_MS = 60_000;
  const DIGEST_CACHE_TTL_MS = 30_000;
  const MAX_INCIDENTS_CACHE_ENTRIES = 16;
  const MAX_DIGEST_CACHE_ENTRIES = 8;
  const DEFAULT_INCIDENTS_KEY = "24:20";
  const decodeFactoryIncidentFeed = Schema.decodeUnknownOption(FactoryIncidentFeed);
  const EXTERNAL_PREWARM_AGE_MS = 20_000;
  let incidentsUpstreamBackoffUntil = -Infinity;

  let externalPrewarmInflight = false;
  const refreshExternalFeedsBackground = Effect.fn("Focus.refreshExternalFeedsBackground")(
    function* () {
      const at = yield* nowIso;
      if (
        externalPrewarmInflight ||
        !feeds ||
        Date.parse(at) - externalReadAt < EXTERNAL_PREWARM_AGE_MS
      ) {
        return;
      }
      externalPrewarmInflight = true;
      const startGeneration = externalFeedGeneration;
      return yield* Effect.ensuring(
        Effect.gen(function* () {
          const previous = feeds;
          const read = <E>(key: FocusSource, source: Effect.Effect<Feed, E>) =>
            source.pipe(
              Effect.map((feed): Feed => ({ status: "fresh", asOf: at, ...feed })),
              Effect.catch((error) => {
                const last = previous?.[key];
                return Effect.succeed<Feed>({
                  ...last,
                  rows: last?.rows ?? [],
                  asOf: last?.asOf ?? null,
                  status:
                    isFactoryError(error) && error.status === 401
                      ? "unauthorized"
                      : last?.asOf
                        ? "stale"
                        : "offline",
                });
              }),
            );
          const refreshed = yield* Effect.all(
            {
              pager: read("pager", pager(at)),
              checkin: read("checkin", CheckIn.read(io, at, dependencyGraph.factoryEnabled)),
              handoffs: read("handoffs", CheckIn.handoffs(io)),
              outgoing: read("outgoing", CheckIn.waiting(io)),
            },
            { concurrency: 4 },
          );
          if (feeds && startGeneration === externalFeedGeneration) {
            feeds = { ...feeds, ...refreshed };
            externalReadAt = Date.parse(at);
          }
        }),
        Effect.sync(() => {
          externalPrewarmInflight = false;
        }),
      );
    },
  );

  let auxCacheGeneration = 0;
  interface CachedIncidentEntry {
    readonly generation: number;
    readonly expiresAt: number;
    readonly synthetic: boolean;
    /** Every open incident Factory knows about is in it. */
    readonly complete: boolean;
    readonly value: UnifiedIncidentFeed;
  }
  const incidentsCache = new Map<string, CachedIncidentEntry>();
  const incidentsInflight = new Map<
    string,
    {
      readonly generation: number;
      readonly deferred: Deferred.Deferred<UnifiedIncidentFeed, FactoryError>;
    }
  >();
  const digestCache = new Map<
    string,
    { readonly generation: number; readonly expiresAt: number; readonly value: FactoryDigest }
  >();
  const digestInflight = new Map<
    string,
    {
      readonly generation: number;
      readonly deferred: Deferred.Deferred<FactoryDigest, FactoryError>;
    }
  >();

  const pruneBoundedCache = <V extends { readonly generation: number; readonly expiresAt: number }>(
    map: Map<string, V>,
    maxEntries: number,
    now: number,
    graceMs: number,
  ) => {
    for (const [k, entry] of map) {
      if (entry.generation !== auxCacheGeneration || now >= entry.expiresAt + graceMs) {
        map.delete(k);
      }
    }
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  const clearAuxCaches = Effect.sync(() => {
    auxCacheGeneration += 1;
    externalFeedGeneration += 1;
    incidentsCache.clear();
    incidentsInflight.clear();
    digestCache.clear();
    digestInflight.clear();
  });

  const clearAll = dependencyGraph.clear.pipe(Effect.andThen(clearAuxCaches));

  // Past its TTL an entry is served only because no newer read succeeded, so it is no longer live.
  const servedIncidents = ({ value, expiresAt }: CachedIncidentEntry, now: number) =>
    now < expiresAt || value.production.stale
      ? value
      : { ...value, production: { ...value.production, stale: true } };

  const fetchIncidents = Effect.fnUntraced(function* (
    key: string,
    params?: {
      recentHours?: number;
      limit?: number;
      timeoutMs?: number;
      bypassBackoff?: boolean;
    },
  ): Effect.fn.Return<UnifiedIncidentFeed, FactoryError> {
    if (!factory)
      return yield* new FactoryError({ status: 404, message: "Factory is unavailable." });
    const existing = incidentsInflight.get(key);
    if (existing && existing.generation === auxCacheGeneration) {
      return yield* Deferred.await(existing.deferred);
    }
    const generation = auxCacheGeneration;
    const deferred = yield* Deferred.make<UnifiedIncidentFeed, FactoryError>();
    const flight = { generation, deferred };
    incidentsInflight.set(key, flight);
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const cachedSnap = yield* dependencyGraph.peekSnapshot;
        const serverTime = yield* nowIso;
        const startedAt = yield* Clock.currentTimeMillis;
        const previousEntry = incidentsCache.get(key);
        const hasFreshComplete =
          previousEntry !== undefined &&
          previousEntry.generation === auxCacheGeneration &&
          !previousEntry.synthetic &&
          startedAt < previousEntry.expiresAt + INCIDENTS_STALE_GRACE_MS;
        const skipUpstream =
          params?.bypassBackoff !== true && startedAt < incidentsUpstreamBackoffUntil;
        if (skipUpstream && hasFreshComplete) {
          if (incidentsInflight.get(key) === flight) incidentsInflight.delete(key);
          const served = servedIncidents(previousEntry, startedAt);
          yield* Deferred.succeed(deferred, served);
          return served;
        }
        const allowFallback = !hasFreshComplete && Boolean(cachedSnap?.factory);
        let usedFallback = skipUpstream && allowFallback;
        let hasGap = false;
        const exit = yield* Effect.exit(
          restore(
            FactoryProjection.readUnifiedIncidents(factory.client, environmentId, {
              ...(params?.recentHours !== undefined ? { recentHours: params.recentHours } : {}),
              ...(params?.limit !== undefined ? { limit: params.limit } : {}),
              timeoutMs: params?.timeoutMs ?? INCIDENTS_UPSTREAM_TIMEOUT_MS,
              skipUpstream,
              allowFallback,
              onUpstreamFailure: () => {
                incidentsUpstreamBackoffUntil = startedAt + INCIDENTS_UPSTREAM_BACKOFF_MS;
                if (allowFallback) usedFallback = true;
              },
              onUpstreamSuccess: () => {
                incidentsUpstreamBackoffUntil = -Infinity;
              },
              onGap: () => {
                hasGap = true;
              },
              // Always pass snapshot coverage for missing-emergency backfill, independent of synthetic fallback eligibility.
              ...(cachedSnap?.factory
                ? {
                    coverage: {
                      board: cachedSnap.factory.board,
                      nodes: cachedSnap.factory.nodes,
                      serverTime,
                    },
                  }
                : {}),
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
          ),
        );
        const completedAt = yield* Clock.currentTimeMillis;
        if (incidentsInflight.get(key) === flight) incidentsInflight.delete(key);
        if (exit._tag === "Success" && generation === auxCacheGeneration) {
          const ttl = usedFallback ? INCIDENTS_SYNTHETIC_TTL_MS : INCIDENTS_CACHE_TTL_MS;
          incidentsCache.delete(key);
          incidentsCache.set(key, {
            generation,
            expiresAt: completedAt + ttl,
            synthetic: usedFallback,
            complete: !usedFallback && !hasGap && Boolean(cachedSnap?.factory),
            value: exit.value,
          });
          pruneBoundedCache(
            incidentsCache,
            MAX_INCIDENTS_CACHE_ENTRIES,
            completedAt,
            INCIDENTS_STALE_GRACE_MS,
          );
          yield* Deferred.done(deferred, exit);
          return exit.value;
        }
        const failure = exit._tag === "Failure" ? Cause.squash(exit.cause) : null;
        const transientFailure =
          !isFactoryError(failure) || failure.status >= 500 || failure.status === 429;
        if (
          exit._tag === "Failure" &&
          transientFailure &&
          hasFreshComplete &&
          completedAt < previousEntry.expiresAt + INCIDENTS_STALE_GRACE_MS
        ) {
          const served = servedIncidents(previousEntry, completedAt);
          yield* Deferred.succeed(deferred, served);
          return served;
        }
        yield* Deferred.done(deferred, exit);
        return yield* exit;
      }),
    );
  });

  const incidents = Effect.fn("Focus.incidents")(function* (params?: {
    recentHours?: number;
    limit?: number;
  }) {
    if (!factory)
      return yield* new FactoryError({ status: 404, message: "Factory is unavailable." });
    const key = `${params?.recentHours ?? ""}:${params?.limit ?? ""}`;
    const now = yield* Clock.currentTimeMillis;
    const cached = incidentsCache.get(key);
    if (cached && cached.generation === auxCacheGeneration && now < cached.expiresAt) {
      return cached.value;
    }
    return yield* fetchIncidents(key, params);
  });

  const peekIncidentFeed = (now: number): FactoryIncidentFeed | undefined => {
    const entry = incidentsCache.get(DEFAULT_INCIDENTS_KEY) ?? incidentsCache.values().next().value;
    if (
      !entry ||
      entry.generation !== auxCacheGeneration ||
      now >= entry.expiresAt + INCIDENTS_STALE_GRACE_MS
    )
      return undefined;
    const { environmentId: _env, ...feed } = servedIncidents(entry, now);
    return Option.getOrUndefined(decodeFactoryIncidentFeed(feed));
  };

  const fetchDigest = Effect.fnUntraced(function* (
    key: string,
    windowHours?: number,
  ): Effect.fn.Return<FactoryDigest, FactoryError> {
    if (!factory)
      return yield* new FactoryError({ status: 404, message: "Factory is unavailable." });
    const existing = digestInflight.get(key);
    if (existing && existing.generation === auxCacheGeneration) {
      return yield* Deferred.await(existing.deferred);
    }
    const generation = auxCacheGeneration;
    const deferred = yield* Deferred.make<FactoryDigest, FactoryError>();
    const flight = { generation, deferred };
    digestInflight.set(key, flight);
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          restore(
            factory.client
              .digest(windowHours)
              .pipe(Effect.map((wire) => FactoryProjection.projectDigest(wire, environmentId))),
          ),
        );
        const completedAt = yield* Clock.currentTimeMillis;
        if (digestInflight.get(key) === flight) digestInflight.delete(key);
        if (exit._tag === "Success" && generation === auxCacheGeneration) {
          digestCache.delete(key);
          digestCache.set(key, {
            generation,
            expiresAt: completedAt + DIGEST_CACHE_TTL_MS,
            value: exit.value,
          });
          pruneBoundedCache(digestCache, MAX_DIGEST_CACHE_ENTRIES, completedAt, 0);
        }
        yield* Deferred.done(deferred, exit);
        return yield* exit;
      }),
    );
  });

  const digest = Effect.fn("Focus.digest")(function* (windowHours?: number) {
    if (!factory)
      return yield* new FactoryError({ status: 404, message: "Factory is unavailable." });
    const key = String(windowHours ?? 24);
    const now = yield* Clock.currentTimeMillis;
    const cached = digestCache.get(key);
    if (cached && cached.generation === auxCacheGeneration && now < cached.expiresAt) {
      return cached.value;
    }
    return yield* fetchDigest(key, windowHours);
  });

  const strip = Effect.fn("Focus.strip")(function* () {
    const [{ board: base, generationBySource }, { fixes, factorySnapshot, ...details }] =
      yield* Effect.all([refresh("read"), dependencyGraph.focus()], { concurrency: 2 });
    const board = factorySnapshot
      ? withFactory(base, factorySnapshot, feeds?.handoffs.intakeCount ?? 0)
      : base;
    const pipelineHealth = yield* pipeline.read(board.updatedAt);
    const fixByGeneration = new Map<string, string>();
    for (const [source, todoId] of fixes)
      fixByGeneration.set(generationBySource?.get(source) ?? source, todoId);
    const attachContext = (incident: FocusIncident) => {
      const wave2TodoId = fixByGeneration.get(incident.generation);
      return {
        ...incident,
        ...(incident.hotpatch && wave2TodoId
          ? { hotpatch: { ...incident.hotpatch, wave2TodoId } }
          : {}),
        ...(incident.threadId ? { brief: incidentBrief(incident, board.needsYou) } : {}),
      };
    };
    const nowMs = yield* Clock.currentTimeMillis;
    const cachedIncidentFeed =
      board.incidentFeed ?? (factory ? peekIncidentFeed(nowMs) : undefined);
    return {
      ...board,
      ...details,
      ...(cachedIncidentFeed ? { incidentFeed: cachedIncidentFeed } : {}),
      planning: details.stages.filter((s) => s.stage === "plan").map((s) => s.threadId),
      shipping: details.stages.filter((s) => s.stage === "shipping").map((s) => s.threadId),
      incidents: board.incidents.map(attachContext),
      customerWatchHistory: (board.customerWatchHistory ?? []).map(attachContext),
      ...(pipelineHealth.ok && !pipelineHealth.stale ? {} : { pipelineHealth }),
    };
  });
  /**
   * Threads Focus, an open task or an open incident still needs. `complete` is false when Factory
   * or the pager left gaps, since some of those threads are known only to them.
   */
  const protectedThreads = Effect.fn("Focus.protectedThreads")(function* () {
    const board = yield* strip();
    const open = yield* dependencyGraph
      .openTaskThreads()
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Unable to read open task threads", { cause }).pipe(
            Effect.as({ threadIds: [], complete: !dependencyGraph.factoryEnabled }),
          ),
        ),
      );
    // After the tasks, since a feed is complete only when checked against their open emergencies.
    const liveIncidents = Effect.map(Clock.currentTimeMillis, (now) => {
      const entry = incidentsCache.get(DEFAULT_INCIDENTS_KEY);
      return entry?.generation === auxCacheGeneration && entry.complete && now < entry.expiresAt;
    });
    if (factory && !(yield* liveIncidents))
      yield* fetchIncidents(DEFAULT_INCIDENTS_KEY, {
        recentHours: 24,
        limit: 20,
        timeoutMs: INCIDENTS_MAINTENANCE_TIMEOUT_MS,
        bypassBackoff: true,
      }).pipe(Effect.ignore({ log: true }));
    const incidentsComplete = !factory || (yield* liveIncidents);
    // A server without a pager reports it offline too, so only Factory makes that a gap.
    const pager = board.sources.pager.status;
    const pagerComplete = pager === "fresh" || (pager === "offline" && !factory);
    const incidentChats = (incidentsCache.get(DEFAULT_INCIDENTS_KEY)?.value.incidents ?? [])
      .filter((incident) => incident.status !== "recovered")
      .flatMap(({ coordination: { commander, supporting, fixes } }) => [
        commander,
        ...supporting,
        ...fixes.flatMap((fix) => (fix.audit ? [fix, fix.audit] : [fix])),
      ]);
    const surfaced = [
      ...board.needsYou,
      ...board.activeSlots.items,
      ...board.incidents,
      ...(board.reviews ?? []),
      ...incidentChats,
    ].flatMap(({ threadId }) => (threadId ? [threadId] : []));
    // The board names one chat for each pager incident; the pager can know several.
    const pagerChats = board.incidents.flatMap(({ generation }) =>
      (feeds?.pager.incidentThreadIds?.get(generation) ?? []).map((id) => ThreadId.make(id)),
    );
    return {
      threadIds: new Set([...surfaced, ...pagerChats, ...open.threadIds]),
      complete: open.complete && incidentsComplete && pagerComplete,
    };
  });
  const hasLiveLease = Effect.fn("Focus.hasLiveLease")(function* (threadId: ThreadId) {
    const rows = yield* sql`SELECT 1 FROM factory_leases
      WHERE thread_id=${threadId} AND state IN ('launching','active','cancelling')`;
    return rows.length > 0;
  });
  const action = Effect.fn("Focus.action")(function* (input: FactoryOpsAction, sessionId?: string) {
    if (environmentId !== input.environmentId) {
      return yield* new FactoryError({
        status: 409,
        message: "This request belongs to another server.",
      });
    }
    if (input.id.startsWith("factory:")) {
      const board = yield* strip();
      const item = board.needsYou.find((i) => i.id === input.id && i.threadId === input.threadId);
      if (
        !item ||
        item.revision !== input.revision ||
        !item.options.some((o) => o.id === input.optionId)
      )
        return yield* new FactoryError({
          status: 409,
          message: "Factory question changed. Refresh before answering.",
        });
      const note = input.note?.trim() || input.reason?.trim();
      yield* dependencyGraph.action({
        action: "reply_task",
        environmentId,
        taskId: item.id.slice("factory:".length),
        message: note || input.optionId,
        options: [input.optionId],
      });
      return { environmentId, threadId: item.threadId };
    }
    const local = yield* load("local");
    // Guard the question's live binding, never a choice name supplied by the client.
    // Ordinary workflows may share a thread with a mitigation request.
    const requiresPager =
      Pager.isPagerAction(input.id) ||
      local.targets.get(input.id)?.type === "undo" ||
      local.workflows.some((q) => q.id === input.id && q.requiresIncident);
    if (!requiresPager)
      return yield* submit(environmentId, io, local, input, sessionId).pipe(
        Effect.ensuring(dependencyGraph.factoryEnabled ? dependencyGraph.clear : Effect.void),
      );
    const current = yield* refresh("submit");
    return yield* submit(environmentId, io, current, input, sessionId).pipe(
      Effect.ensuring(io.clearBoard),
      Effect.ensuring(
        Effect.sync(() => {
          externalReadAt = -Infinity;
          externalFeedGeneration += 1;
        }),
      ),
    );
  });
  const sync = Effect.fn("Focus.sync")(function* () {
    const board = yield* strip();
    yield* dependencyGraph.sync(board).pipe(Effect.ignore);
    return board;
  });
  const graph = Effect.fn("Focus.graph")(function* (includeParked: boolean) {
    // Read warm local state without waiting on the external-refresh semaphore; refresh in background if aging.
    const boardEffect = feeds
      ? load("local").pipe(
          Effect.tap(() => Effect.forkDetach(refreshExternalFeedsBackground().pipe(Effect.ignore))),
        )
      : refresh("read");
    const [{ board }] = yield* Effect.all([boardEffect, dependencyGraph.warmSnapshot], {
      concurrency: 2,
    });
    return yield* dependencyGraph.read(board, feeds?.handoffs.intakeCount ?? 0, includeParked);
  });
  const incidentLock = yield* Semaphore.make(1);
  const incidentAction = Effect.fn("Focus.incidentAction")(function* (
    input: Extract<FactoryGraphAction, { generation: string }>,
  ): Effect.fn.Return<
    FactoryGraphActionResult,
    FactoryError | import("effect/sql/SqlError").SqlError
  > {
    const { board, dismissals, silences } = yield* refresh("submit");
    const incident = [...board.incidents, ...(board.customerWatchHistory ?? [])].find(
      (i) => i.generation === input.generation,
    );
    // Silencing quiets a siren on an OPEN incident generation only — never let a
    // historical card silence a newer generation of the same key.
    if (input.action === "silence_incident") {
      const openIncident = board.incidents.find((i) => i.generation === input.generation);
      const silenceAction = openIncident ? silences?.get(openIncident.generation) : undefined;
      if (!openIncident || !silenceAction)
        return yield* new FactoryError({
          status: 409,
          message: "Only an open incident generation can be silenced. Refresh the War Room.",
        });
      yield* silenceAction;
      return { environmentId, nodeId: null };
    }
    if (
      board.sources.pager.status !== "fresh" ||
      !incident ||
      incident.evidenceRev !== input.evidenceRev
    )
      return yield* new FactoryError({
        status: 409,
        message: "The incident changed. Refresh the War Room.",
      });
    if (input.action === "dismiss_incident") {
      const dismiss = dismissals?.get(incident.generation);
      if (!dismiss)
        return yield* new FactoryError({
          status: 409,
          message: "Only an open incident without a pending or active mitigation can be dismissed.",
        });
      yield* dismiss;
      return { environmentId, nodeId: null };
    }
    if (incident.threadId)
      return {
        environmentId: incident.environmentId ?? environmentId,
        nodeId: null,
        threadId: incident.threadId,
      };
    return yield* new FactoryError({
      status: 409,
      message: isIncidentClosed(incident)
        ? "No responder thread was recorded for this incident."
        : // oxlint-disable-next-line t3code/no-em-dash-copy -- Keep the requested War Room startup message verbatim.
          "Responder is still starting up — try again in a second.",
    });
  }, incidentLock.withPermits(1));
  const graphAction = Effect.fn("Focus.graphAction")(function* (
    input: GraphAction | Extract<FactoryGraphAction, { generation: string }>,
  ) {
    if (environmentId !== input.environmentId)
      return yield* new FactoryError({
        status: 409,
        message: "This request belongs to another server.",
      });
    const apply = "generation" in input ? incidentAction(input) : dependencyGraph.action(input);
    return yield* apply.pipe(
      Effect.ensuring(clearAuxCaches),
      Effect.ensuring(
        Effect.sync(() => {
          externalReadAt = -Infinity;
        }),
      ),
    );
  });
  const incident = Effect.fn("Focus.incident")(function* (incidentId: string) {
    if (!factory)
      return yield* new FactoryError({ status: 404, message: "Factory is unavailable." });
    if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(incidentId))
      return yield* new FactoryError({ status: 400, message: "Invalid incident id." });
    const feed = yield* factory.client.incident(incidentId).pipe(
      Effect.timeout(INCIDENTS_UPSTREAM_TIMEOUT_MS),
      Effect.map((wire) => FactoryProjection.projectIncidentFeed(wire, environmentId)),
      Effect.catch((error) =>
        Effect.gen(function* () {
          const transient = !isFactoryError(error) || error.status >= 500 || error.status === 429;
          const now = yield* Clock.currentTimeMillis;
          const cached = transient ? incidentsCache.get(DEFAULT_INCIDENTS_KEY) : undefined;
          if (
            cached &&
            cached.generation === auxCacheGeneration &&
            now < cached.expiresAt + INCIDENTS_STALE_GRACE_MS
          ) {
            const matched = cached.value.incidents.filter(
              (item) =>
                item.id === incidentId ||
                item.incidentKey === incidentId ||
                item.coordination.commander.taskId === incidentId ||
                item.coordination.supporting.some((chat) => chat.taskId === incidentId) ||
                item.coordination.fixes.some(
                  (fix) => fix.taskId === incidentId || fix.audit?.taskId === incidentId,
                ),
            );
            if (matched.length > 0) {
              return { ...servedIncidents(cached, now), incidents: matched };
            }
          }
          return yield* isFactoryError(error)
            ? error
            : new FactoryError({
                status: 503,
                message: "Factory incident timed out",
                cause: error,
              });
        }),
      ),
    );
    return feed;
  });
  const warmBackground = Effect.fn("Focus.warmBackground")(function* (force = true) {
    yield* Effect.all(
      [dependencyGraph.refreshBackground(force), refreshExternalFeedsBackground()],
      { concurrency: 2 },
    );
  });
  const warmIncidentsAndDigest = Effect.fn("Focus.warmIncidentsAndDigest")(function* () {
    if (!factory) return;
    yield* fetchIncidents(DEFAULT_INCIDENTS_KEY, { recentHours: 24, limit: 20 }).pipe(
      Effect.ignore,
    );
    const now = yield* Clock.currentTimeMillis;
    const cachedDigest = digestCache.get("24");
    if (
      !cachedDigest ||
      cachedDigest.generation !== auxCacheGeneration ||
      now >= cachedDigest.expiresAt - 5_000
    ) {
      yield* fetchDigest("24", 24).pipe(Effect.ignore);
    }
  });
  return {
    strip,
    protectedThreads,
    hasLiveLease,
    clear: clearAll,
    warmBackground,
    warmIncidentsAndDigest,
    action,
    sync,
    graph,
    graphAction,
    incidents,
    incident,
    digest,
    lineup: dependencyGraph.lineup,
    interveneTask: dependencyGraph.interveneTask,
    linkedTaskId: dependencyGraph.linkedTaskId,
    searchTasks: dependencyGraph.searchTasks,
    getTask: (input: import("@t3tools/contracts/factory").FactoryGetTaskInput) =>
      input.environmentId === environmentId
        ? dependencyGraph.getTask(input.nodeId)
        : Effect.fail(
            new FactoryError({ status: 409, message: "This request belongs to another server." }),
          ),
    graphReport: dependencyGraph.report,
    taskLinks: dependencyGraph.taskLinks,
  };
});

export const makeScoped = Effect.gen(function* () {
  const ops = yield* make;
  const relay = yield* AgentAwarenessRelay;
  const changed = (yield* FactoryAuthority)?.client.boardChanged;
  yield* forkParked(
    Effect.forever(
      ops.sync().pipe(
        Effect.flatMap((board) => relay.syncFocus(board)),
        Effect.catch(() => Effect.logWarning("Unable to refresh Focus")),
        Effect.andThen(
          changed
            ? changed.await.pipe(
                Effect.timeoutOption("5 seconds"),
                Effect.flatMap(() => changed.close),
                // Swap a fresh snapshot in place instead of evicting the warm cache under concurrent readers.
                Effect.flatMap((dirty) => ops.warmBackground(dirty)),
              )
            : Effect.sleep("5 seconds").pipe(Effect.andThen(ops.warmBackground(false))),
        ),
      ),
    ),
  );
  // Keep War Room incidents and Factory daily digest warm on an independent loop so slow upstream
  // incident queries never stall board sync or graph loads.
  yield* forkParked(
    Effect.forever(ops.warmIncidentsAndDigest().pipe(Effect.andThen(Effect.sleep("6 seconds")))),
  );
  return ops;
});
