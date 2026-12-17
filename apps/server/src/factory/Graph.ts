import {
  EnvironmentId,
  ThreadId,
  taskDomain,
  type FactoryGraphNode,
  type FactoryGraphReport,
  type FactoryGraphResponse,
  type FactoryOpsStrip,
  type FocusTask,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerSettingsService } from "../serverSettings.ts";
import * as GraphActions from "./GraphActions.ts";
import {
  load,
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
import * as ReviewBriefs from "./ReviewBriefs.ts";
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

export const make = Effect.fn("FactoryGraph.make")(function* (
  io: SourceIO,
  environmentId: EnvironmentId,
) {
  const sql = yield* SqlClient.SqlClient;
  const briefs = yield* ReviewBriefs.make;
  const stageStore = yield* ThreadStages.make;
  const lock = yield* Semaphore.make(1);
  const settings = yield* ServerSettingsService;
  // A node lock outlives the completed window. Keep its primary thread identifiable even on a cold start.
  const loadSnapshot = Effect.gen(function* () {
    const data = yield* load(io);
    const roster = yield* settings.getSettings.pipe(
      Effect.map((value) => value.factoryRoster),
      Effect.orElseSucceed(() => null),
    );
    if (!roster?.locked.length) return data;
    const present = new Set(tasks(data).map((task) => task.id));
    const missing = new Set<string>();
    for (const key of roster.locked.slice(0, roster.size)) {
      const id = /^node:([a-zA-Z0-9_-]{1,128})$/.exec(key)?.[1];
      if (id && !present.has(id)) missing.add(id);
    }
    if (!missing.size) return data;
    const extra = yield* Effect.forEach(
      missing,
      (id) =>
        io.todo("GET", "/" + id).pipe(
          Effect.flatMap(receipt),
          Effect.map(({ todo }) => (todo.id === id && todo.status === "done" ? [todo] : [])),
          Effect.orElseSucceed(() => []),
        ),
      { concurrency: 4 },
    );
    return {
      ...data,
      completed: [...(data.completed ?? data.completed_nodes ?? []), ...extra.flat()],
    };
  });
  const [snapshot, clear] = yield* Effect.cachedInvalidateWithTTL(loadSnapshot, "15 seconds");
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
      summary: ReviewBriefs.cleanReport(report.summary),
      body: ReviewBriefs.cleanReport(report.body),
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
    return yield* storedReport(nodeId).pipe(
      Effect.catchIf(
        (error) => error.status !== 401,
        () =>
          Effect.gen(function* () {
            const data = yield* snapshot.pipe(Effect.option);
            const row =
              data._tag === "Some" ? tasks(data.value).find((t) => t.id === nodeId) : undefined;
            const task =
              row ?? (yield* io.todo("GET", "/" + nodeId).pipe(Effect.flatMap(receipt))).todo;
            if (task.id !== nodeId)
              return yield* new FactoryError({ status: 404, message: "Task not found." });
            const cached = task.report_ref ? reports.get(task.report_ref) : undefined;
            if (cached?.nodeId === nodeId) return cached;
            return yield* briefs.fallback(environmentId, task, localIds(task)[0]);
          }),
      ),
    );
  });

  const read = Effect.fn("FactoryGraph.read")(function* (
    board: FactoryOpsStrip,
    handoffs: number,
    includeParked: boolean,
  ) {
    const data = yield* snapshot;
    const now = yield* nowIso;
    const items = tasks(data);
    const ids = [...new Set(items.flatMap(localIds))];
    const rows = ids.length
      ? yield* sql<LocalThread>`
      SELECT t.thread_id id,p.title project,t.updated_at updatedAt,s.stage,t.is_factory isFactory,
        CASE WHEN t.archived_at IS NOT NULL THEN 'archived'
          WHEN json_extract(t.payload_json,'$.settledOverride')='settled' OR json_extract(t.payload_json,'$.settledAt') IS NOT NULL THEN 'settled'
          WHEN json_extract(t.payload_json,'$.snoozedUntil')>${now} THEN 'snoozed'
          ELSE coalesce((SELECT r.status FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1),'idle') END status
      FROM orchestration_v2_projection_threads t LEFT JOIN projection_projects p ON t.project_id=p.project_id
      LEFT JOIN thread_stages s ON s.thread_id=t.thread_id
      WHERE t.deleted_at IS NULL AND t.thread_id IN (SELECT value FROM json_each(${encodeJson(ids)}))`
      : [];
    const view = project(
      data,
      environmentId,
      now,
      new Map(rows.map((t) => [t.id, t])),
      includeParked,
    );
    const { used, cap, incidentBorrowed } = board.activeSlots;
    const slots = data.active_slots ?? { used, cap };
    const matched =
      board.sources.checkin.status === "fresh" && slots.used === used && slots.cap === cap;
    return {
      ...view,
      primaryOwner: yield* io.primaryOwner,
      environmentId,
      updatedAt: now,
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
    const primaryOwner = yield* strict
      ? io.primaryOwner
      : io.primaryOwner.pipe(Effect.orElseSucceed(() => null));
    const fixes = new Map<string, string>();
    const linked = new Map<string, Todo>();
    const links = new Map<string, NonNullable<FactoryOpsStrip["taskLinks"]>[number]>();
    const readyTasks: FocusTask[] = [];
    const personalTasks: FocusTask[] = [];
    const normalizeKind = (value?: string | null): FactoryGraphNode["kind"] =>
      value === "goal" || value === "lever" || value === "incident" || value === "errand"
        ? value
        : "task";
    if (data._tag === "Some") {
      const items = tasks(data.value);
      const openIds = new Set(items.filter((t) => t.status !== "done").map((t) => t.id));
      const blocked = new Set<string>();
      const markBlocked = (from: string, to: string) => {
        if (from !== to && openIds.has(from)) blocked.add(to);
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
            ...(primary && primary !== id ? { primary: false } : {}),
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
          priority: t.effective_priority ?? t.priority ?? "p2",
          unlocksCount: t.unlocks_count ?? t.unlocks_ids?.length ?? 0,
          ...(t.kind === "lever" ? { coreLever: true } : {}),
          ...(t.crammed_at ? { crammedAt: t.crammed_at } : {}),
          ...(t.queue_top_at ? { queueTopAt: t.queue_top_at } : {}),
          mode: t.mode === "ship" ? "ship" : "probe",
          starterReady: Boolean(t.starter_prompt?.trim() || t.context_packet?.trim()),
          project: t.project ?? null,
          deadlineAt: t.deadline || t.due_at || null,
          updatedAt: t.updated_at ?? data.value.generated_at ?? now,
          revision: t.revision ?? null,
        };
        if (
          domain === "factory" &&
          allLinks.length === 0 &&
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
          allLinks.length === 0 &&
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
    const surfacedTasks = readyTasks.filter(
      (t, i) => Boolean(t.crammedAt || t.queueTopAt) || i < 64,
    );
    const surfacedPersonalTasks = personalTasks.filter(
      (t, i) => Boolean(t.crammedAt || t.queueTopAt) || i < 48,
    );
    return {
      linked,
      taskLinks: [...links.values()],
      readyTasks: surfacedTasks,
      personalTasks: surfacedPersonalTasks,
      fixes,
    };
  });
  const focus = Effect.fn("FactoryGraph.focus")(function* () {
    const { linked, taskLinks, readyTasks, personalTasks, fixes } = yield* readLinks();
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
    const unpromotedFactoryIds: ThreadId[] = [];
    for (const link of taskLinks) {
      if (
        link.domain === "factory" &&
        (!link.environmentId || link.environmentId === environmentId)
      ) {
        if (!factoryIdSet.has(link.threadId)) unpromotedFactoryIds.push(link.threadId);
        factoryIdSet.add(link.threadId);
      }
    }
    if (unpromotedFactoryIds.length > 0) {
      yield* Effect.forEach(
        unpromotedFactoryIds,
        (threadId) =>
          sql`UPDATE orchestration_v2_projection_threads
              SET is_factory = 1
              WHERE thread_id = ${threadId} AND is_factory = 0`.pipe(Effect.ignore),
        { discard: true },
      );
    }
    const factoryThreadIds = [...factoryIdSet];
    const reviews = yield* briefs.summaries(linked, reports, stages);
    return { reviews, stages, taskLinks, readyTasks, personalTasks, fixes, factoryThreadIds };
  });
  // Warm immutable report bodies in the worker, never on the client read path.
  const warm = Effect.fn("FactoryGraph.warm")(function* (board: FactoryOpsStrip) {
    if (!board.reviews?.length) return;
    const data = yield* snapshot;
    const pending = new Set(board.reviews.map((r) => String(r.threadId)));
    const missing = tasks(data).filter(
      (t) =>
        t.report_ref && !reports.has(t.report_ref) && localIds(t).some((id) => pending.has(id)),
    );
    yield* Effect.forEach(
      missing.slice(0, 4),
      (t) => storedReport(t.id, t.report_ref).pipe(Effect.ignore),
      { concurrency: 2, discard: true },
    );
  });
  const action = Effect.fn("FactoryGraph.action")(function* (input: GraphActions.GraphAction) {
    return yield* apply(input).pipe(Effect.ensuring(clear), Effect.ensuring(io.clearBoard));
  }, lock.withPermits(1));
  return {
    read,
    action,
    report,
    focus,
    warm,
    taskLinks: readLinks(true).pipe(Effect.map((r) => r.taskLinks)),
  };
});
