import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  taskDomain,
  type FactoryGraphNode,
  type FactorySearchTasksInput,
  type FactorySearchTasksResult,
  type FactoryTaskSearchMatch,
  type LedgerEntry,
  type FactoryGraphReport,
  type FactoryGraphResponse,
  type FactoryOpsStrip,
  type FocusOverview,
  type FocusTask,
} from "@t3tools/contracts/factory";
import { type FactoryRosterSettings } from "@t3tools/contracts/settings";
import {
  addToRoster,
  readdToRoster,
  removeFromRoster,
  setRosterSize,
  taskRosterKey,
} from "@t3tools/shared/factoryRoster";
import { splitFactoryTaskSearchResults } from "@t3tools/shared/factorySearch";
import {
  foldSearchQuery,
  messageMatcher,
  messageSearchTokens,
  scoreSearchTerms,
} from "@t3tools/shared/paletteSearch";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { searchableThreadCondition } from "../orchestration-v2/messageSearchIndex.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { FactoryAuthority } from "./FactoryAuthority.ts";
import * as FactoryProjection from "./FactoryProjection.ts";
import * as GraphActions from "./GraphActions.ts";
import { makeIntervention } from "./Intervention.ts";
import {
  load,
  byThread,
  searchPage,
  type Source,
  project,
  receipt,
  primaryTaskThread,
  settlementTask,
  taskLinks,
  tasks,
  type LocalThread,
  type Todo,
} from "./GraphSource.ts";
import * as ThreadStages from "./ThreadStages.ts";
import { decode, type SourceIO } from "./SourceIO.ts";
import { encodeJson, FactoryError, invalid, nowIso } from "./ThreadLedger.ts";

const reportReceipt = decode(
  "Check-In report",
  Schema.Struct({
    ok: Schema.Literal(true),
    report_ref: Schema.optional(Schema.String),
    report: Schema.Struct({
      tier: Schema.Literals(["1m", "5m", "15m"]),
      summary: Schema.String,
      body: Schema.String,
      verified_status: Schema.optional(Schema.NullOr(Schema.String)),
      safe_to_close: Schema.optional(Schema.NullOr(Schema.Boolean)),
    }),
  }),
);

const ledgerLabels: Record<LedgerEntry["kind"], string> = {
  charter: "Charter",
  decision: "Decision",
  constraint: "Constraint",
  artifact: "Artifact",
  rejected: "Rejected",
  want: "Want",
  open: "Open loop",
};

function betterHit(next: FactoryTaskSearchMatch, previous: FactoryTaskSearchMatch) {
  const priority = { user: 2, ledger: 1, assistant: 0, field: 0 };
  return (
    ((next.quality ?? 1) - (previous.quality ?? 1) ||
      priority[next.source] - priority[previous.source] ||
      (next.messageCreatedAt ?? "").localeCompare(previous.messageCreatedAt ?? "")) > 0
  );
}

// Graph actions and agent tools construct separate graphs in the same server.
const withLineupLock = Semaphore.makeUnsafe(1).withPermits(1);

const INITIAL_GRAPH_COMPLETED_LIMIT = 50;

export const make = Effect.fn("FactoryGraph.make")(function* (
  io: SourceIO,
  environmentId: EnvironmentId,
) {
  const sql = yield* SqlClient.SqlClient;
  const factory = yield* FactoryAuthority;
  const threads = yield* ThreadManagementService;
  const threadSearch = yield* Effect.serviceOption(ThreadSearch.ThreadSearch);
  const stageStore = yield* ThreadStages.make;
  const lock = yield* Semaphore.make(1);
  const settings = yield* ServerSettingsService;
  const loadSnapshot = Effect.fnUntraced(function* (includeTelemetry: boolean) {
    const [source, primaryOwner]: readonly [Source, string | null] = factory
      ? yield* Effect.all(
          [
            load(io).pipe(Effect.orElseSucceed((): Source => ({ ok: true, nodes: [], edges: [] }))),
            FactoryProjection.read(factory.client, environmentId, {
              includeTelemetry,
              // Unified incidents refresh on their own cache so a slow incident query never stalls the board or graph.
              includeIncidents: false,
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
            io.primaryOwner.pipe(Effect.orElseSucceed(() => factory.actor)),
          ],
          { concurrency: 3 },
        ).pipe(
          Effect.map(([personal, engineering, owner]): readonly [Source, string | null] => [
            FactoryProjection.join(personal, engineering),
            owner,
          ]),
        )
      : ([yield* load(io), null] as const);
    const remoteLineup = source.factory?.board?.lineup;
    return {
      ...source,
      primaryOwner,
      lockedIds: new Set(remoteLineup?.task_ids),
      pinnedIds: new Set(remoteLineup?.queue_pinned ?? source.factory?.board?.queue_pinned),
    };
  });
  type SnapshotValue = Effect.Success<ReturnType<typeof loadSnapshot>>;
  type SnapshotError = Effect.Error<ReturnType<typeof loadSnapshot>>;
  // Generation-fenced TTL cache: an invalidation detaches any in-flight load so
  // pre-mutation reads cannot satisfy post-mutation polls or repopulate the cache.
  let snapshotGeneration = 0;
  interface SnapshotSlot {
    readonly includeTelemetry: boolean;
    cached: {
      readonly generation: number;
      readonly expiresAt: number;
      readonly value: SnapshotValue;
    } | null;
    inflight: {
      readonly generation: number;
      readonly deferred: Deferred.Deferred<SnapshotValue, SnapshotError>;
    } | null;
  }
  const workSlot: SnapshotSlot = { includeTelemetry: false, cached: null, inflight: null };
  // Glances stay out of the shared snapshot, so only a search that asks for them can list one.
  const telemetrySlot: SnapshotSlot = { includeTelemetry: true, cached: null, inflight: null };
  const clear = Effect.sync(() => {
    snapshotGeneration += 1;
    for (const slot of [workSlot, telemetrySlot]) {
      slot.cached = null;
      slot.inflight = null;
    }
  });
  const fetchIntoSlot = Effect.fnUntraced(function* (
    slot: SnapshotSlot,
  ): Effect.fn.Return<SnapshotValue, SnapshotError> {
    const existing = slot.inflight;
    if (existing && existing.generation === snapshotGeneration) {
      return yield* Deferred.await(existing.deferred);
    }
    const generation = snapshotGeneration;
    const deferred = yield* Deferred.make<SnapshotValue, SnapshotError>();
    const flight = { generation, deferred };
    slot.inflight = flight;
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(restore(loadSnapshot(slot.includeTelemetry)));
        const completedAt = yield* Clock.currentTimeMillis;
        if (slot.inflight === flight) slot.inflight = null;
        if (exit._tag === "Success" && generation === snapshotGeneration) {
          slot.cached = { generation, expiresAt: completedAt + 15_000, value: exit.value };
        }
        yield* Deferred.done(deferred, exit);
        return yield* exit;
      }),
    );
  });
  const readSnapshot = Effect.fn("FactoryGraph.snapshot")(function* (
    slot: SnapshotSlot,
  ): Effect.fn.Return<SnapshotValue, SnapshotError> {
    const now = yield* Clock.currentTimeMillis;
    const { cached } = slot;
    if (cached && cached.generation === snapshotGeneration && now < cached.expiresAt) {
      return cached.value;
    }
    return yield* fetchIntoSlot(slot);
  });
  /** Atomically swaps a fresh snapshot into workSlot without evicting the warm cached value while loading. */
  const refreshBackground = Effect.fn("FactoryGraph.refreshBackground")(function* (force = true) {
    if (!force) {
      const now = yield* Clock.currentTimeMillis;
      const cached = workSlot.cached;
      if (cached && cached.generation === snapshotGeneration && now < cached.expiresAt - 5_000) {
        return;
      }
    }
    yield* fetchIntoSlot(workSlot).pipe(Effect.ignore);
  });
  const peekSnapshot = Effect.sync(() =>
    workSlot.cached && workSlot.cached.generation === snapshotGeneration
      ? workSlot.cached.value
      : null,
  );
  const snapshot = readSnapshot(workSlot);
  const lineup = Effect.fn("FactoryGraph.lineup")(
    function* (
      change: ((current: FactoryRosterSettings) => FactoryRosterSettings | string) | undefined,
    ) {
      if (!factory) return yield* invalid("Factory is unavailable.");
      const remoteBoard = yield* factory.client.board();
      const { task_ids } = remoteBoard.lineup;
      const queuePinnedIds = remoteBoard.lineup.queue_pinned ?? remoteBoard.queue_pinned ?? [];
      const remoteSize = remoteBoard.lineup.lineup_size ?? remoteBoard.lineup_size;
      const preferences = (yield* settings.getSettings).factoryRoster;
      const current: FactoryRosterSettings = {
        ...preferences,
        size: Math.max(remoteSize ?? preferences.size, task_ids.length),
        locked: task_ids.map(taskRosterKey),
        queuePinned: queuePinnedIds.map(taskRosterKey),
      };
      if (!change) return current;
      const next = change(current);
      if (typeof next === "string") return yield* invalid(next);
      const nextPins = next.queuePinned ?? [];
      const currentPins = current.queuePinned ?? [];
      const lockedChanged = !Equal.equals(next.locked, current.locked);
      const pinsChanged = !Equal.equals(nextPins, currentPins);
      const sizeChanged = next.size !== current.size;
      let confirmed = next;
      if (lockedChanged || pinsChanged || sizeChanged) {
        if (lockedChanged && next.locked.some((key) => !/^node:[a-zA-Z0-9_-]{1,128}$/.test(key)))
          return yield* invalid("Only Factory tasks can hold a seat.");
        if (pinsChanged && nextPins.some((key) => !/^node:[a-zA-Z0-9_-]{1,128}$/.test(key)))
          return yield* invalid("Only Factory tasks can be pinned to Queue.");
        const taskIds = lockedChanged
          ? next.locked.map((key) => key.slice("node:".length))
          : undefined;
        const queuePinned = pinsChanged
          ? nextPins.map((key) => key.slice("node:".length))
          : undefined;
        const lineupSize = sizeChanged ? next.size : undefined;
        const operator = yield* factory.operator;
        const saved =
          taskIds !== undefined && queuePinned === undefined && lineupSize === undefined
            ? yield* operator.setLineup(taskIds)
            : yield* operator.updateRoster({
                ...(taskIds !== undefined ? { task_ids: taskIds } : {}),
                ...(queuePinned !== undefined ? { queue_pinned: queuePinned } : {}),
                ...(lineupSize !== undefined ? { lineup_size: lineupSize } : {}),
              });
        if (taskIds !== undefined && !Equal.equals(saved.task_ids, taskIds))
          return yield* invalid("Factory did not confirm the lineup.");
        if (queuePinned !== undefined && !Equal.equals(saved.queue_pinned, queuePinned))
          return yield* invalid("Factory did not confirm queue pins.");
        if (lineupSize !== undefined && saved.lineup_size !== lineupSize)
          return yield* invalid("Factory did not confirm lineup size.");
        const savedLocked = saved.task_ids.map(taskRosterKey);
        const savedPins = (saved.queue_pinned ?? queuePinned ?? queuePinnedIds).map(taskRosterKey);
        const savedSize = Math.max(saved.lineup_size ?? next.size, savedLocked.length);
        confirmed = {
          ...next,
          locked: savedLocked,
          queuePinned: savedPins,
          size: savedSize,
        };
      }
      const factoryRoster = {
        ...preferences,
        benched: confirmed.benched,
        emptySlots: confirmed.emptySlots,
        locked: [],
        queuePinned: [],
      };
      if (!Equal.equals(factoryRoster, preferences))
        yield* settings.updateSettings({ factoryRoster });
      return confirmed;
    },
    (effect, change) => withLineupLock(change ? effect.pipe(Effect.ensuring(clear)) : effect),
  );
  const intervene = yield* makeIntervention;
  const interveneTask: typeof intervene = (client, id, body) =>
    intervene(client, id, body).pipe(Effect.ensuring(clear), Effect.ensuring(io.clearBoard));
  const apply = yield* GraphActions.make(
    io,
    snapshot.pipe(
      Effect.map(tasks),
      Effect.orElseSucceed(() => []),
    ),
  );
  const reports = new Map<string, FactoryGraphReport>();
  const localIds = (task: Todo) =>
    taskLinks(task)
      .filter((l) => !l.environment_id || l.environment_id === environmentId)
      .map((l) => l.thread_id);
  const storedReport = Effect.fn("FactoryGraph.storedReport")(function* (
    nodeId: string,
    ref?: string | null,
  ) {
    const prior = ref ? reports.get(ref) : null;
    if (prior?.nodeId === nodeId) return prior;
    const { report, report_ref } = yield* io
      .todo("GET", "/" + nodeId + "/report")
      .pipe(Effect.flatMap(reportReceipt));
    const response: FactoryGraphReport = {
      environmentId,
      nodeId,
      source: "checkin",
      tier: report.tier,
      summary: report.summary.trim(),
      body: report.body.trim(),
      verifiedStatus: report.verified_status ?? null,
      safeToClose: report.safe_to_close ?? null,
    };
    if (report_ref) {
      if (reports.size >= 100) reports.delete(reports.keys().next().value!);
      reports.set(report_ref, response);
    }
    return response;
  });
  const report = Effect.fn("FactoryGraph.report")(function* (nodeId: string) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(nodeId)) return yield* invalid("Choose a task.");
    if (factory) {
      const row = tasks(yield* snapshot).find((t) => t.id === nodeId);
      if (row?.factoryTask)
        return yield* new FactoryError({
          status: 404,
          message: "No report has been recorded for this task.",
        });
    }
    return yield* storedReport(nodeId).pipe(
      Effect.catchIf(
        (error) => error.status !== 401,
        () =>
          Effect.fail(
            new FactoryError({
              status: 404,
              message: "No report has been recorded for this task.",
            }),
          ),
      ),
    );
  });

  const localThreads = Effect.fn("FactoryGraph.localThreads")(function* (
    data: Source,
    now: string,
    onlyNodeId?: string,
  ) {
    const items = onlyNodeId ? tasks(data).filter((t) => t.id === onlyNodeId) : tasks(data);
    const ids = [...new Set(items.flatMap(localIds))];
    const rows = ids.length
      ? yield* sql<LocalThread>`
      SELECT t.thread_id id,t.title title,p.title project,t.updated_at updatedAt,s.stage,t.is_factory isFactory,
        CASE WHEN t.archived_at IS NOT NULL THEN 'archived'
          WHEN json_extract(t.payload_json,'$.settledOverride')='settled' OR json_extract(t.payload_json,'$.settledAt') IS NOT NULL THEN 'settled'
          WHEN EXISTS (SELECT 1 FROM thread_alerts a WHERE a.thread_id=t.thread_id AND a.source='agent'
            AND NOT EXISTS (SELECT 1 FROM factory_leases l WHERE l.thread_id=t.thread_id)) THEN 'needs_human'
          WHEN json_extract(t.payload_json,'$.snoozedUntil')>${now} THEN 'snoozed'
          ELSE coalesce((SELECT r.status FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1),'idle') END status
      FROM orchestration_v2_projection_threads t LEFT JOIN projection_projects p ON t.project_id=p.project_id
      LEFT JOIN thread_stages s ON s.thread_id=t.thread_id
      WHERE t.deleted_at IS NULL AND t.thread_id IN (SELECT value FROM json_each(${encodeJson(ids)}))`
      : [];
    return new Map(rows.map((t) => [t.id, t]));
  });
  const enrich = Effect.fn("FactoryGraph.enrich")(function* (
    data: Source,
    includeParked = true,
    neighborhood = false,
    options?: { readonly summary?: boolean; readonly onlyNodeId?: string },
  ) {
    const now = yield* nowIso;
    const local = yield* localThreads(data, now, options?.onlyNodeId);
    return project(data, environmentId, now, local, includeParked, neighborhood, options);
  });
  const getTask = Effect.fn("FactoryGraph.getTask")(function* (nodeId: string) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(nodeId)) return yield* invalid("Choose a task.");
    if (factory) {
      const data = yield* snapshot;
      const remote = data.factory;
      if (remote && (remote.nodes.has(nodeId) || !tasks(data).some((t) => t.id === nodeId))) {
        if (
          [...remote.nodes.values()].some(
            (n) => n.task.source_kind === "t3.personal" && n.task.source_key === nodeId,
          )
        )
          return yield* invalid("This task moved to Factory. Refresh the graph.");
        const task = yield* factory.inspectTask(nodeId, "full").pipe(
          Effect.catchIf(
            (e) => e.status === 404 && !remote.nodes.has(nodeId),
            () => Effect.succeed(null),
          ),
        );
        const targetNode = task
          ? FactoryProjection.detail(
              { ...remote.nodes.get(nodeId)?.task, ...task },
              remote.nodes.get(nodeId),
            )
          : remote.nodes.get(nodeId);
        if (targetNode) {
          // Preserve full adjacency and node membership while enriching and querying SQLite for only the requested node.
          const updatedNodes = new Map(remote.nodes);
          updatedNodes.set(nodeId, targetNode);
          const mergedSource = FactoryProjection.join(
            {
              ok: true,
              generated_at: data.generated_at,
              nodes: data.nodes.filter((t) => !remote.nodes.has(t.id) && t.id !== nodeId),
              completed: (data.completed ?? data.completed_nodes ?? []).filter(
                (t) => !remote.nodes.has(t.id) && t.id !== nodeId,
              ),
              trashed: data.trashed,
              edges: data.edges,
              open_cursor: data.open_cursor,
              completed_cursor: data.completed_cursor,
            },
            { ...remote, nodes: updatedNodes },
          );
          const view = yield* enrich(mergedSource, true, true, { onlyNodeId: nodeId });
          const node = [...view.nodes, ...view.completedNodes].find((n) => n.id === nodeId)!;
          return {
            environmentId,
            node,
            edges: view.edges.filter((e) => e.from === nodeId || e.to === nodeId),
          };
        }
      }
    }
    const { todo } = yield* io.todo("GET", "/" + nodeId).pipe(Effect.flatMap(receipt));
    if (factory && !FactoryProjection.fromCheckIn(todo))
      return yield* new FactoryError({ status: 404, message: "Factory task not found." });
    if (todo.id !== nodeId) return yield* invalid("Unexpected task identity.");
    const view = yield* enrich(
      {
        ok: true,
        nodes: [{ ...(factory ? FactoryProjection.asPersonal(todo) : todo), detail_loaded: true }],
        edges: [],
      },
      true,
      true,
    );
    return { environmentId, node: (view.nodes[0] ?? view.completedNodes[0])!, edges: view.edges };
  });
  const searchContent = Effect.fn("FactoryGraph.searchContent")(function* (
    source: Source,
    candidates: readonly FactoryGraphNode[],
    query: string,
  ) {
    const linked = new Map<string, Set<string>>();
    const raw = new Map(tasks(source).map((task) => [task.id, task]));
    for (const node of candidates) {
      const add = (id?: string | null, environment?: string | null) => {
        if (!id || (environment && environment !== environmentId)) return;
        const ids = linked.get(id) ?? new Set<string>();
        ids.add(node.id);
        linked.set(id, ids);
      };
      for (const link of [
        node,
        node.execution,
        node.activeAgent,
        node.origin,
        ...(node.turns ?? []),
      ])
        add(link?.threadId, link?.environmentId);
      const todo = raw.get(node.id);
      if (todo) for (const id of localIds(todo)) add(id);
    }
    const hits = new Map<string, FactoryTaskSearchMatch>();
    if (!linked.size) return {};
    const remember = (threadId: ThreadId, hit: FactoryTaskSearchMatch) => {
      for (const id of linked.get(threadId) ?? []) {
        const previous = hits.get(id);
        if (!previous || betterHit(hit, previous)) hits.set(id, hit);
      }
    };
    const tokens = messageSearchTokens(query);
    const hasLongToken = tokens.long.length > 0;
    const linkedThreadIds = [...linked.keys()].map((id) => ThreadId.make(id));
    if (Option.isSome(threadSearch) && hasLongToken) {
      const result = yield* threadSearch.value
        .search({ query, threadIds: linkedThreadIds, limit: 250 })
        .pipe(Effect.orElseSucceed(() => ({ matches: [] })));
      for (const { projectId: _project, ...match } of result.matches)
        remember(match.threadId, {
          ...match,
          environmentId,
          label: match.source === "user" ? "You" : "Assistant",
        });
    }
    if (query.length >= 2) {
      const ledgerFilters = ThreadSearch.latinSubstringFilters(
        (hasLongToken ? tokens.long : tokens.words).filter((token) => token.length >= 2),
      );
      const ledgerAccentedSql = ThreadSearch.holdsAccentedLatinSql("l.text");
      const entries = yield* sql<
        Pick<LedgerEntry, "kind" | "text" | "createdAt" | "evidenceMessageId"> & {
          threadId: ThreadId;
        }
      >`
        SELECT l.thread_id AS threadId,l.kind,l.text,l.created_at AS createdAt,l.evidence_message_id AS evidenceMessageId
        FROM current_thread_ledger AS l
        INNER JOIN orchestration_v2_projection_threads AS threads
          ON threads.thread_id = l.thread_id
        INNER JOIN projection_projects AS projects
          ON projects.project_id = threads.project_id
        WHERE l.status = 'active'
          AND l.thread_id IN (SELECT value FROM json_each(${encodeJson(linkedThreadIds)}))
          AND ${searchableThreadCondition(sql, "threads")}
          AND projects.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM json_each(${encodeJson(ledgerFilters)}) AS substring
            WHERE instr(lower(l.text), json_extract(substring.value, '$.token')) = 0
              AND NOT (
                (json_extract(substring.value, '$.accented') OR ${sql.literal(ledgerAccentedSql)})
                AND l.text GLOB json_extract(substring.value, '$.accentInsensitive')
              )
          )
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT 500`;
      const normalized = foldSearchQuery(query);
      const grade = hasLongToken
        ? messageMatcher(query)
        : (text: string) => {
            const match = scoreSearchTerms(normalized, [text]);
            return match && { quality: match.quality, offset: match.ranges[0]!.start };
          };
      for (const entry of entries) {
        const match = grade(entry.text);
        if (!match) continue;
        remember(entry.threadId, {
          source: "ledger",
          label: ledgerLabels[entry.kind],
          snippet: ThreadSearch.buildSearchSnippet(entry.text, match.offset),
          threadId: entry.threadId,
          environmentId,
          ...(entry.evidenceMessageId ? { messageId: entry.evidenceMessageId } : {}),
          messageCreatedAt: entry.createdAt,
          quality: match.quality,
          hits: 1,
        });
      }
    }
    return Object.fromEntries(hits);
  });

  const searchTasks = Effect.fn("FactoryGraph.searchTasks")(function* (
    input: FactorySearchTasksInput,
  ) {
    if (input.environmentId !== environmentId) return yield* invalid("Choose this server.");
    const { q = "", status = "all", domain = "all", cluster, limit = 50, cursor } = input;
    const offset = /^local:(\d+)$/.exec(cursor ?? "");
    const search = (scope: string, size: number, after?: string) => {
      const params = new URLSearchParams({
        q,
        status,
        domain: scope,
        limit: String(size),
        summary: "1",
      });
      if (cluster) params.set("cluster", cluster);
      if (after) params.set("cursor", after);
      return io.todo("GET", "/search?" + params).pipe(
        Effect.flatMap(searchPage),
        Effect.catchIf(
          (error) => (factory ? error.status !== 401 : error.status === 404),
          () => Effect.succeed(null),
        ),
      );
    };
    const page = factory ? null : yield* search(domain, limit, cursor);
    // Older servers offered opaque completed cursors before they supported search.
    const source: Source = page
      ? { ok: true, nodes: page.items, edges: [] }
      : !factory && status === "done" && !offset && (cursor || limit !== 50)
        ? yield* load(io, [], cursor, limit)
        : yield* factory && input.includeTelemetry ? readSnapshot(telemetrySlot) : snapshot;
    const view = yield* enrich(source, true, true);
    const nodes = [...view.nodes, ...view.completedNodes];
    if (page) {
      const index = new Map(nodes.map((node) => [node.id, node]));
      return {
        environmentId,
        items: page.items.map((t) => index.get(t.id)!),
        total: page.total,
        nextCursor: page.next_cursor,
        query: page.query,
      } satisfies FactorySearchTasksResult;
    }
    const query = q.trim();
    const candidates = nodes.filter(
      (node) =>
        node.status !== "trashed" &&
        (domain === "all" || taskDomain(node) === domain) &&
        (!cluster || cluster.toLowerCase() === node.project?.toLowerCase()) &&
        (status === "all" ||
          (status === "done"
            ? node.status === "done"
            : node.status !== "done" && (status === "open" || node.triageState === "parked"))),
    );
    const newestFactoryFirst = (a: FactoryGraphNode, b: FactoryGraphNode) =>
      (Date.parse(b.doneAt ?? b.updatedAt) || 0) - (Date.parse(a.doneAt ?? a.updatedAt) || 0) ||
      a.id.localeCompare(b.id);
    let orderedMatches = candidates;
    const details = new Map<string, () => FactoryTaskSearchMatch | undefined>();
    if (query) {
      const content = yield* searchContent(source, candidates, query);
      const { directMatches, contentMatches } = splitFactoryTaskSearchResults(
        candidates,
        query,
        content,
        yield* Clock.currentTimeMillis,
      );
      orderedMatches = [];
      for (const row of directMatches) {
        orderedMatches.push(row.item);
        if (row.ranges.length) continue;
        details.set(row.item.id, () => {
          const hint = row.hint;
          if (!hint || hint.field === row.serverMatch?.source) return row.serverMatch;
          return { source: "field", field: hint.field, label: hint.label, snippet: hint.text };
        });
      }
      for (const { item, serverMatch } of contentMatches) {
        orderedMatches.push(item);
        details.set(item.id, () => serverMatch);
      }
    } else if (source.factory && domain === "factory") {
      orderedMatches.sort(newestFactoryFirst);
    }
    const pageMatches = (
      items: readonly FactoryGraphNode[],
    ): Pick<FactorySearchTasksResult, "matches"> => {
      if (!query) return {};
      const entries: Array<[string, FactoryTaskSearchMatch]> = [];
      for (const { id } of items) {
        const match = details.get(id)?.();
        if (match) entries.push([id, match]);
      }
      return { matches: Object.fromEntries(entries) };
    };
    const start = Number(offset?.[1] ?? 0);
    if (source.factory && domain !== "factory") {
      // Emit Factory results first, then paginate Check-In with its own opaque cursor.
      const engineering = orderedMatches.filter(
        (n) => source.factory?.nodes.has(n.id) || n.kind === "incident",
      );
      if (!query) engineering.sort(newestFactoryFirst);
      const after = cursor && !offset ? cursor : undefined;
      const items = after ? [] : engineering.slice(start, start + limit);
      const remaining = limit - items.length;
      const personalFallback = orderedMatches.filter(
        (n) => !source.factory?.nodes.has(n.id) && n.kind !== "incident",
      );
      if (remaining === 0 && !after && !query && start + limit < engineering.length) {
        return {
          environmentId,
          items,
          ...pageMatches(items),
          total: engineering.length + (source.completed_total ?? personalFallback.length),
          query: q,
          nextCursor: "local:" + (start + limit),
        };
      }
      const personal = yield* search(
        "personal",
        Math.max(1, remaining),
        after === "personal:" ? undefined : after,
      );
      if (personal) {
        if (remaining) {
          const moved = new Set(
            [...source.factory.nodes.values()]
              .filter(({ task }) => task.source_kind === "t3.personal")
              .map(({ task }) => task.source_key),
          );
          const rows = personal.items.filter(
            (t) =>
              FactoryProjection.personal(t) && !source.factory?.nodes.has(t.id) && !moved.has(t.id),
          );
          const result = yield* enrich(
            { ok: true, nodes: rows.map(FactoryProjection.asPersonal), edges: [] },
            true,
            true,
          );
          const byId = new Map([...result.nodes, ...result.completedNodes].map((n) => [n.id, n]));
          items.push(...rows.map((t) => byId.get(t.id)!));
        }
        return {
          environmentId,
          items,
          ...pageMatches(items),
          total: engineering.length + personal.total,
          query: q,
          nextCursor: remaining
            ? personal.next_cursor
            : start + limit < engineering.length
              ? "local:" + (start + limit)
              : personal.total
                ? "personal:"
                : null,
        };
      }
      // Keep Factory-first newest order even when Check-In search is unavailable so local:<offset> never skips.
      orderedMatches = [...engineering, ...personalFallback];
    }
    const items = orderedMatches.slice(start, start + limit);
    return {
      environmentId,
      items,
      ...pageMatches(items),
      total:
        status === "done" && !query && domain === "all" && !cluster
          ? (source.completed_total ?? orderedMatches.length)
          : orderedMatches.length,
      nextCursor:
        start + limit < orderedMatches.length
          ? "local:" + (start + limit)
          : status === "done" && !source.factory
            ? (source.completed_cursor ?? null)
            : null,
      query: q,
    };
  });
  const linkedTaskId = Effect.fn("FactoryGraph.linkedTaskId")(function* (thread: ThreadId) {
    if (factory) {
      const data = yield* snapshot;
      const owned = tasks(data).filter(
        (t) =>
          t.factoryTask && primaryTaskThread(t, environmentId) === thread && t.status !== "done",
      );
      if (owned.length) return owned.length === 1 ? owned[0]?.id : undefined;
    }
    const owner = yield* io.primaryOwner;
    const { todos } = yield* byThread(io, thread, environmentId);
    const primary = todos.filter(
      (t) => t.owner === owner && primaryTaskThread(t, environmentId) === thread,
    );
    const active = primary.filter((t) => t.status !== "done");
    const matches = active.length ? active : primary;
    return matches.length === 1 ? matches[0]?.id : undefined;
  });

  const read = Effect.fn("FactoryGraph.read")(function* (
    board: FactoryOpsStrip,
    handoffs: number,
    includeParked: boolean,
  ) {
    const data = yield* snapshot;
    const now = yield* nowIso;
    let sourceToEnrich: Source = data;
    let completedTotalOverride: number | undefined;
    let completedCursorOverride: string | null | undefined;
    if (data.factory) {
      const rawCompleted = data.completed ?? data.completed_nodes ?? [];
      const factoryCompleted: Todo[] = [];
      const personalCompleted: Todo[] = [];
      for (const todo of rawCompleted) {
        if (data.factory.nodes.has(todo.id) || todo.kind === "incident") {
          factoryCompleted.push(todo);
        } else {
          personalCompleted.push(todo);
        }
      }
      if (factoryCompleted.length > INITIAL_GRAPH_COMPLETED_LIMIT) {
        // Match searchTasks' Factory-first newest order and cursor offset, trimming before SQLite/projection.
        const sortedFactory = factoryCompleted.toSorted(
          (a, b) =>
            (Date.parse(b.done_at ?? b.updated_at ?? "") || 0) -
              (Date.parse(a.done_at ?? a.updated_at ?? "") || 0) || a.id.localeCompare(b.id),
        );
        const openIds = new Set(data.nodes.map((node) => node.id));
        const referencedCompleted = new Set<string>();
        for (const node of data.nodes) {
          if (node.parent_todo_id) referencedCompleted.add(node.parent_todo_id);
          for (const ref of [...(node.depends_on ?? []), ...(node.blocked_by ?? [])]) {
            referencedCompleted.add(typeof ref === "string" ? ref : ref.id);
          }
        }
        for (const edge of [...data.edges, ...(data.completed_edges ?? [])]) {
          if (openIds.has(edge.from) && !openIds.has(edge.to)) referencedCompleted.add(edge.to);
          if (openIds.has(edge.to) && !openIds.has(edge.from)) referencedCompleted.add(edge.from);
        }
        for (const emergency of data.factory.board?.emergencies ?? []) {
          referencedCompleted.add(emergency.id);
        }
        for (const locked of data.lockedIds) referencedCompleted.add(locked);
        const keptFactory: Todo[] = [];
        for (let index = 0; index < sortedFactory.length; index++) {
          const todo = sortedFactory[index]!;
          if (index < INITIAL_GRAPH_COMPLETED_LIMIT || referencedCompleted.has(todo.id)) {
            keptFactory.push(todo);
          }
        }
        const trimmedCompleted = [...keptFactory, ...personalCompleted];
        sourceToEnrich = {
          ...data,
          ...(data.completed !== undefined
            ? { completed: trimmedCompleted }
            : { completed_nodes: trimmedCompleted }),
        };
        completedTotalOverride =
          factoryCompleted.length + (data.completed_total ?? personalCompleted.length);
        completedCursorOverride = "local:" + INITIAL_GRAPH_COMPLETED_LIMIT;
      }
    }
    const view = yield* enrich(sourceToEnrich, includeParked, false, { summary: true });
    const completedTotal = completedTotalOverride ?? view.completedTotal;
    const completedCursor =
      completedCursorOverride !== undefined ? completedCursorOverride : view.completedCursor;
    const { used, cap, incidentBorrowed } = board.activeSlots;
    const slots = data.active_slots ?? { used, cap };
    const matched =
      !factory &&
      board.sources.checkin.status === "fresh" &&
      slots.used === used &&
      slots.cap === cap;
    return {
      ...view,
      ...(completedTotal !== undefined ? { completedTotal } : {}),
      ...(completedCursor !== undefined ? { completedCursor } : {}),
      primaryOwner: factory ? (data.primaryOwner ?? factory.actor) : yield* io.primaryOwner,
      environmentId,
      updatedAt: now,
      ...(data.factory?.view ? { board: data.factory.view } : {}),
      intakeCount: view.intakeCount + handoffs,
      activeSlots: {
        ...slots,
        ...(matched && incidentBorrowed !== undefined ? { incidentBorrowed } : {}),
      },
      sources: { ...board.sources, checkin: { status: "fresh", asOf: data.generated_at ?? now } },
    } satisfies FactoryGraphResponse;
  });
  const priorityOrder = (value?: string | null) => {
    const normalized = value?.toLowerCase();
    return normalized === "p0"
      ? 0
      : normalized === "p1"
        ? 1
        : normalized === "p2"
          ? 2
          : normalized === "p3"
            ? 3
            : 4;
  };
  const readLinks = Effect.fn("FactoryGraph.readLinks")(function* (strict = false) {
    const data = yield* strict ? snapshot.pipe(Effect.asSome) : snapshot.pipe(Effect.option);
    const now = yield* nowIso;
    const primaryOwner = yield* strict && !factory
      ? io.primaryOwner
      : io.primaryOwner.pipe(Effect.orElseSucceed(() => null));
    const fixes = new Map<string, string>();
    const linked = new Map<string, Todo>();
    const links = new Map<string, NonNullable<FactoryOpsStrip["taskLinks"]>[number]>();
    const readyTasks: FocusTask[] = [];
    const gatedTasks: FocusTask[] = [];
    const personalTasks: FocusTask[] = [];
    const normalizeKind = (value?: string | null): FactoryGraphNode["kind"] =>
      value === "goal" || value === "lever" || value === "incident" || value === "errand"
        ? value
        : "task";
    if (data._tag === "Some") {
      const items = tasks(data.value);
      const gatedIds = new Set(data.value.factory?.board?.needsYou.map((node) => node.id));
      const itemsById = new Set(items.map((t) => t.id));
      const openIds = new Set(items.filter((t) => t.status !== "done").map((t) => t.id));
      const blocked = new Set<string>();
      const markBlocked = (from: string, to: string) => {
        if (from !== to && (openIds.has(from) || !itemsById.has(from))) blocked.add(to);
      };
      for (const edge of data.value.edges)
        if (edge.kind === "blocks") markBlocked(edge.from, edge.to);
      for (const t of items) {
        for (const target of t.blocks ?? []) markBlocked(t.id, target);
        for (const ref of [...(t.depends_on ?? []), ...(t.blocked_by ?? [])])
          markBlocked(typeof ref === "string" ? ref : ref.id, t.id);
      }
      for (const t of items) {
        if (t.owner && t.owner !== primaryOwner) continue;
        if (t.source_key?.startsWith("incident-wave2:"))
          fixes.set(t.source_key.slice("incident-wave2:".length), t.id);
        const allLinks = taskLinks(t);
        const active = t.status !== "done" && t.triage_state !== "parked";
        const domain = taskDomain(t);
        const seenLinks = new Set<string>();
        for (const raw of allLinks) {
          const linkEnv = raw.environment_id
            ? EnvironmentId.make(raw.environment_id)
            : environmentId;
          const id = raw.thread_id;
          const mapKey = `${linkEnv}\0${id}`;
          if (seenLinks.has(mapKey)) continue;
          seenLinks.add(mapKey);
          const primary = primaryTaskThread(t, linkEnv);
          const settlement =
            linkEnv === environmentId && id === primary && settlementTask(t, primaryOwner);
          // An older related chat must never mask an open primary task.
          if (links.has(mapKey) && (!settlement || links.get(mapKey)?.settlement)) continue;
          if (linkEnv === environmentId) linked.set(id, t);
          links.set(mapKey, {
            ...(linkEnv !== environmentId ? { environmentId: linkEnv } : {}),
            ...(settlement ? { settlement } : {}),
            ...(primary !== id ? { primary: false } : {}),
            threadId: ThreadId.make(id),
            nodeId: t.id,
            domain,
            priority: t.effective_priority ?? t.priority ?? "p2",
            unlocksCount: t.unlocks_count ?? t.unlocks_ids?.length ?? 0,
            coreLever: t.kind === "lever",
            ...(id === primary && active && t.queue_top_at ? { queueTopAt: t.queue_top_at } : {}),
            ...(id === primary && active && t.crammed_at ? { crammedAt: t.crammed_at } : {}),
            ...(id === primary &&
            domain === "factory" &&
            t.kind !== "incident" &&
            t.triage_state !== "parked" &&
            t.triage_state !== "intake" &&
            (t.status === "ready" || t.status === "active") &&
            (!t.execution || t.execution.phase === "idle") &&
            !blocked.has(t.id)
              ? { planReady: true }
              : {}),
            ...(t.kind === "errand" ? { errand: true } : {}),
            mode: t.mode === "ship" ? "ship" : "probe",
            phase:
              t.status === "done"
                ? "completed"
                : t.status === "review_pending"
                  ? "ready_for_review"
                  : (t.execution?.phase ?? null),
          });
        }
        const taskRow: FocusTask = {
          environmentId,
          nodeId: t.id,
          title: t.title,
          ...(t.landmark?.trim() ? { landmark: t.landmark.trim() } : {}),
          kind: normalizeKind(t.kind),
          domain,
          ...(t.factoryTask?.autonomy ? { autonomy: t.factoryTask.autonomy } : {}),
          ...(t.factoryTask?.lane !== undefined ? { lane: t.factoryTask.lane } : {}),
          starterPrompt: t.starter_prompt ?? t.description ?? null,
          ...(data.value.factory?.nodes.get(t.id)?.display.runnable === undefined
            ? {}
            : { runnable: data.value.factory.nodes.get(t.id)!.display.runnable }),
          ...(t.triage_state === "parked" || t.status === "parked" ? { parked: true } : {}),
          priority: t.effective_priority ?? t.priority ?? "p2",
          unlocksCount: t.unlocks_count ?? t.unlocks_ids?.length ?? 0,
          ...(t.kind === "lever" ? { coreLever: true } : {}),
          ...(t.crammed_at ? { crammedAt: t.crammed_at } : {}),
          ...(t.queue_top_at ? { queueTopAt: t.queue_top_at } : {}),
          mode: t.mode === "ship" ? "ship" : "probe",
          starterReady: Boolean(
            t.has_starter_prompt || t.starter_prompt?.trim() || t.context_packet?.trim(),
          ),
          project: t.project ?? null,
          deadlineAt: t.deadline || t.due_at || null,
          updatedAt: t.updated_at ?? data.value.generated_at ?? now,
          revision: t.revision ?? null,
        };
        const gated = domain === "factory" && allLinks.length === 0 && gatedIds.has(t.id);
        if (gated) gatedTasks.push(taskRow);
        // A lineup seat or queue pin can precede its thread, be unstarted/parked, or point to a disconnected machine.
        if (
          domain === "factory" &&
          (data.value.lockedIds.has(t.id) || data.value.pinnedIds.has(t.id)) &&
          t.status !== "done" &&
          t.status !== "trashed"
        ) {
          readyTasks.push(taskRow);
          continue;
        }
        if (gated || allLinks.length > 0) continue;
        if (
          domain === "factory" &&
          (!data.value.factory || data.value.factory.nodes.get(t.id)?.display.runnable) &&
          active &&
          t.status !== "snoozed" &&
          t.status !== "blocked" &&
          t.kind !== "incident" &&
          t.kind !== "errand" &&
          !blocked.has(t.id) &&
          (Boolean(t.crammed_at || t.queue_top_at) ||
            (t.triage_state !== "intake" &&
              t.kind !== "goal" &&
              (t.status === "open" || t.status === "ready" || t.status === "active")))
        ) {
          readyTasks.push(taskRow);
        } else if (
          domain === "personal" &&
          active &&
          t.status !== "snoozed" &&
          t.status !== "blocked" &&
          t.kind !== "incident" &&
          !blocked.has(t.id) &&
          (Boolean(t.crammed_at || t.queue_top_at) ||
            (t.triage_state !== "intake" &&
              (t.status === "open" || t.status === "ready" || t.status === "active")))
        ) {
          personalTasks.push(taskRow);
        }
      }
    }
    readyTasks.sort(
      (a, b) =>
        Number(Boolean(b.crammedAt)) - Number(Boolean(a.crammedAt)) ||
        (b.crammedAt ?? "").localeCompare(a.crammedAt ?? "") ||
        Number(Boolean(b.queueTopAt)) - Number(Boolean(a.queueTopAt)) ||
        (b.queueTopAt ?? "").localeCompare(a.queueTopAt ?? "") ||
        priorityOrder(a.priority) - priorityOrder(b.priority) ||
        b.unlocksCount - a.unlocksCount ||
        Number(Boolean(b.coreLever)) - Number(Boolean(a.coreLever)) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
    personalTasks.sort(
      (a, b) =>
        Number(Boolean(b.crammedAt)) - Number(Boolean(a.crammedAt)) ||
        (b.crammedAt ?? "").localeCompare(a.crammedAt ?? "") ||
        Number(Boolean(b.queueTopAt)) - Number(Boolean(a.queueTopAt)) ||
        (b.queueTopAt ?? "").localeCompare(a.queueTopAt ?? "") ||
        priorityOrder(a.priority) - priorityOrder(b.priority) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
    const lockedIds = data._tag === "Some" ? data.value.lockedIds : undefined;
    const pinnedIds = data._tag === "Some" ? data.value.pinnedIds : undefined;
    const surfacedTasks = readyTasks.filter(
      (t, i) =>
        Boolean(t.crammedAt || t.queueTopAt) ||
        i < 128 ||
        lockedIds?.has(t.nodeId) ||
        pinnedIds?.has(t.nodeId),
    );
    const surfacedPersonalTasks = personalTasks.filter(
      (t, i) => Boolean(t.crammedAt || t.queueTopAt) || i < 48,
    );
    return {
      factorySnapshot: data._tag === "Some" ? data.value.factory : undefined,
      linked,
      taskLinks: [...links.values()],
      gatedTasks,
      readyTasks: surfacedTasks,
      readyTotalCount: readyTasks.length,
      personalTasks: surfacedPersonalTasks,
      fixes,
    };
  });
  /**
   * Local threads that open or lineup tasks still refer to, past turns included. `complete` is
   * false when Factory did not answer in full, so some may be missing. Always bypasses the
   * 15-second snapshot cache so recently reopened tasks are protected before archival commits.
   */
  const openTaskThreads = Effect.fn("FactoryGraph.openTaskThreads")(function* () {
    const data = yield* fetchIntoSlot(workSlot);
    const open = tasks(data).filter(
      (task) =>
        (task.status !== "done" && task.status !== "trashed") ||
        data.lockedIds.has(task.id) ||
        data.pinnedIds.has(task.id),
    );
    const leased = yield* sql<{ thread_id: string }>`
      SELECT thread_id FROM factory_leases
      WHERE state IN ('launching','active','cancelling')
        OR factory_task_id IN (SELECT value FROM json_each(${encodeJson(open.map(({ id }) => id))}))`;
    return {
      threadIds: [...open.flatMap(localIds), ...leased.map((row) => row.thread_id)].map((id) =>
        ThreadId.make(id),
      ),
      complete: !factory || data.factory?.health.connected === true,
    };
  });
  const focus = Effect.fn("FactoryGraph.focus")(function* () {
    const {
      linked,
      taskLinks,
      gatedTasks,
      readyTasks,
      readyTotalCount,
      personalTasks,
      fixes,
      factorySnapshot,
    } = yield* readLinks();
    const [stages, factoryRows] = yield* Effect.all(
      [
        stageStore.list(),
        sql<{ thread_id: string }>`
          SELECT thread_id FROM orchestration_v2_projection_threads
          WHERE is_factory=1 AND deleted_at IS NULL AND archived_at IS NULL`,
      ],
      { concurrency: 2 },
    );
    const factoryIdSet = new Set<ThreadId>(factoryRows.map((row) => ThreadId.make(row.thread_id)));
    for (const link of taskLinks) {
      if (
        link.domain === "factory" &&
        (!link.environmentId || link.environmentId === environmentId)
      ) {
        factoryIdSet.add(link.threadId);
      }
    }
    const factoryThreadIds = [...factoryIdSet];
    const reviews: FocusOverview[] = stages.flatMap((s): FocusOverview[] =>
      s.stage === "review"
        ? [
            {
              threadId: s.threadId,
              runId: s.runId,
              goal: linked.get(s.threadId)?.title ?? "",
              verdict: s.verdict!,
              whatChanged: s.whatChanged!,
              verifiedStatus: s.verified ?? "",
              sharpestRisk: s.risk ?? "",
              ...(s.decisionNeeded ? { decisionNeeded: s.decisionNeeded } : {}),
              safeToClose: null,
            },
          ]
        : [],
    );
    return {
      factorySnapshot,
      reviews,
      stages,
      taskLinks,
      ...(gatedTasks.length ? { gatedTasks } : {}),
      readyTasks,
      readyTotalCount,
      personalTasks,
      fixes,
      factoryThreadIds,
    };
  });
  // Links can be made outside this server. Persist local ownership in the worker,
  // before a completion ages out of the graph, keeping client reads side-effect free.
  const sync = Effect.fn("FactoryGraph.sync")(function* (board: FactoryOpsStrip) {
    const primaryIds = (board.taskLinks ?? [])
      .filter(
        (link) =>
          link.domain === "factory" &&
          link.primary !== false &&
          (link.environmentId ?? board.environmentId) === environmentId,
      )
      .map((link) => link.threadId);
    if (primaryIds.length) {
      const missing = yield* sql<{ thread_id: string }>`
        SELECT thread_id FROM orchestration_v2_projection_threads
        WHERE thread_id IN (SELECT value FROM json_each(${encodeJson(primaryIds)}))
          AND is_factory=0 AND deleted_at IS NULL`;
      for (const row of missing)
        yield* threads
          .promoteToFactory(ThreadId.make(row.thread_id))
          .pipe(Effect.catch(() => Effect.logWarning("Factory thread promotion pending")));
    }
  });
  const lineupReceipt = (saved: FactoryRosterSettings) => ({
    lineup: saved.locked.map((key) => (key.startsWith("node:") ? key.slice("node:".length) : key)),
    queuePinned: (saved.queuePinned ?? []).map((key) =>
      key.startsWith("node:") ? key.slice("node:".length) : key,
    ),
    lineupSize: saved.size,
  });
  const action = Effect.fn("FactoryGraph.action")(function* (input: GraphActions.GraphAction) {
    if (input.action === "intervene_task" || input.action === "reopen_in_lineup") {
      if (!factory) return yield* invalid("Factory is unavailable.");
      const client = yield* factory.operator;
      const { taskId } = input;
      if (input.action === "reopen_in_lineup") {
        const key = taskRosterKey(taskId);
        const current = yield* lineup(undefined);
        if (!readdToRoster(current, key).locked.includes(key))
          return yield* invalid("Lineup is full. Free a seat before reopening this task.");
        const task = yield* client.inspectTask(taskId, "summary");
        if (task.id !== taskId || task.state !== "done")
          return yield* invalid("This task is no longer done. Refresh the task.");
        if (task.autonomy !== "human") {
          const changed = yield* client.editTask(taskId, {
            expected_revision: task.revision,
            autonomy: "human",
          });
          if (changed.id !== taskId || changed.autonomy !== "human" || changed.state !== "done")
            return yield* invalid("Factory could not confirm human control of this task.");
        }
        yield* interveneTask(client, taskId, {
          action: "reopen_turn",
          reason: "New turn from Lineup",
          ...(input.reuse_thread === undefined ? {} : { reuse_thread: input.reuse_thread }),
        });
        const saved = yield* lineup((roster) => {
          const next = readdToRoster(roster, key);
          return next.locked.includes(key) ? next : "Lineup is full.";
        }).pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({
                cause,
                status: 409,
                message:
                  "Turn reopened. Could not confirm its seat. Refresh and add the open task to Lineup.",
              }),
          ),
        );
        return { environmentId, nodeId: taskId, lineup: lineupReceipt(saved) };
      } else {
        yield* interveneTask(client, taskId, {
          action: input.interveneAction,
          ...(input.reuse_thread === undefined ? {} : { reuse_thread: input.reuse_thread }),
          reason: input.reason,
          ...(input.brief ? { brief: input.brief } : {}),
        });
      }
      return { environmentId, nodeId: taskId };
    }
    if (input.action === "set_lineup") {
      const saved = yield* lineup((current) => {
        const lockedChanged =
          input.before.length !== input.after.length ||
          input.before.some((id, i) => id !== input.after[i]);
        const shrinkingSeats = input.size !== undefined && input.size < current.locked.length;
        const checkSeats =
          lockedChanged ||
          shrinkingSeats ||
          (input.queuePinnedAfter === undefined && input.size === undefined);
        if (
          checkSeats &&
          (current.locked.length !== input.before.length ||
            current.locked.some((key, i) => key !== "node:" + input.before[i]))
        )
          return "The lineup changed. Refresh before editing.";
        if (input.queuePinnedBefore !== undefined) {
          const currentPins = current.queuePinned ?? [];
          if (
            currentPins.length !== input.queuePinnedBefore.length ||
            currentPins.some((key, i) => key !== "node:" + input.queuePinnedBefore![i])
          )
            return "The queue pins changed. Refresh before editing.";
        }
        const locked = lockedChanged ? input.after.map(taskRosterKey) : current.locked;
        const size = Math.max(input.size ?? current.size, locked.length);
        let next = setRosterSize(current, size);
        if (lockedChanged) {
          for (const key of current.locked)
            if (!locked.includes(key)) next = removeFromRoster(next, key);
          for (const key of locked) next = addToRoster(next, key);
        }
        const queuePinned =
          input.queuePinnedAfter !== undefined
            ? input.queuePinnedAfter.map(taskRosterKey)
            : (next.queuePinned ?? []);
        return { ...next, locked, queuePinned };
      }).pipe(
        Effect.mapError(
          (cause) =>
            new FactoryError({
              cause,
              status: 409,
              message: "Could not confirm the Factory lineup. Refresh before editing.",
            }),
        ),
      );
      return { environmentId, nodeId: null, lineup: lineupReceipt(saved) };
    }
    return yield* apply(input).pipe(Effect.ensuring(clear), Effect.ensuring(io.clearBoard));
  }, lock.withPermits(1));
  return {
    read,
    factoryEnabled: !!factory,
    clear,
    refreshBackground,
    peekSnapshot,
    warmSnapshot: snapshot.pipe(Effect.asVoid),
    lineup,
    interveneTask,
    linkedTaskId,
    getTask,
    searchTasks,
    action,
    report,
    focus,
    openTaskThreads,
    sync,
    taskLinks: readLinks(true).pipe(Effect.map((r) => r.taskLinks)),
  };
});
