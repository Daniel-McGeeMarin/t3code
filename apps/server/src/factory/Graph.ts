import {
  ThreadId,
  type EnvironmentId,
  type FactoryGraphAction,
  type FactoryGraphReport,
  type FactoryGraphResponse,
  type FactoryOpsStrip,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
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
  const [snapshot, clear] = yield* Effect.cachedInvalidateWithTTL(load(io), "15 seconds");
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

  const focusOverrides = Effect.fn("FactoryGraph.focusOverrides")(function* (
    items: readonly Todo[],
  ) {
    const overrides = new Map<string, { queueTopAt?: string; cram?: true }>();
    const rows = yield* sql<{
      node_id: string;
      thread_id: string | null;
      mode: "queue_top" | "cram";
      updated_at: string;
    }>`
      SELECT node_id,thread_id,mode,updated_at FROM focus_overrides`;
    if (!rows.length) return overrides;
    const indexed = new Map(items.map((t) => [t.id, t]));
    for (const row of rows) {
      const task = indexed.get(row.node_id);
      if (!task || task.status === "done" || task.triage_state === "parked") {
        yield* sql`DELETE FROM focus_overrides WHERE node_id=${row.node_id} AND updated_at=${row.updated_at}`;
        continue;
      }
      const threadId = primaryTaskThread(task, environmentId);
      if (threadId !== row.thread_id)
        yield* sql`UPDATE focus_overrides SET thread_id=${threadId}
          WHERE node_id=${row.node_id} AND updated_at=${row.updated_at}`;
      overrides.set(
        row.node_id,
        row.mode === "cram" ? { cram: true } : { queueTopAt: row.updated_at },
      );
    }
    return overrides;
  });

  const read = Effect.fn("FactoryGraph.read")(function* (
    board: FactoryOpsStrip,
    handoffs: number,
    includeParked: boolean,
  ) {
    const data = yield* snapshot;
    const now = yield* nowIso;
    const items = tasks(data);
    const overrides = yield* focusOverrides(items);
    const ids = [...new Set(items.flatMap(localIds))];
    const rows = ids.length
      ? yield* sql<LocalThread>`
      SELECT t.thread_id id,p.title project,t.updated_at updatedAt,s.stage,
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
      nodes: view.nodes.map((node) => ({ ...node, ...overrides.get(node.id) })),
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
  let previousSnapshot: Effect.Success<typeof snapshot> | undefined;
  const readLinks = Effect.fn("FactoryGraph.readLinks")(function* () {
    const data = yield* snapshot.pipe(Effect.option);
    const primaryOwner = yield* io.primaryOwner.pipe(Effect.orElseSucceed(() => null));
    const fixes = new Map<string, string>();
    const linked = new Map<string, Todo>();
    const links = new Map<string, NonNullable<FactoryOpsStrip["taskLinks"]>[number]>();
    if (data._tag === "Some") {
      const items = tasks(data.value);
      const overrides = yield* focusOverrides(items);
      for (const t of items) {
        if (t.owner && t.owner !== primaryOwner) continue;
        if (t.source_key?.startsWith("incident-wave2:"))
          fixes.set(t.source_key.slice("incident-wave2:".length), t.id);
        const primary = primaryTaskThread(t, environmentId);
        for (const id of new Set(localIds(t))) {
          const settlement = id === primary && settlementTask(t, primaryOwner);
          // An older related chat must never mask an open primary task.
          if (linked.has(id) && (!settlement || links.get(id)?.settlement)) continue;
          linked.set(id, t);
          links.set(id, {
            ...(settlement ? { settlement } : {}),
            threadId: ThreadId.make(id),
            nodeId: t.id,
            priority: t.effective_priority ?? t.priority ?? "p2",
            unlocksCount: t.unlocks_count ?? t.unlocks_ids?.length ?? 0,
            coreLever: t.kind === "lever",
            ...(id === primary ? overrides.get(t.id) : {}),
            ...(id === primary &&
            t.kind !== "incident" &&
            t.triage_state !== "parked" &&
            t.triage_state !== "intake" &&
            (t.status === "ready" || t.status === "active") &&
            (!t.execution || t.execution.phase === "idle") &&
            !t.blocked_by?.length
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
      }
    }
    if (data._tag === "Some" && primaryOwner && data.value !== previousSnapshot) {
      const keys = encodeJson(
        [...links.values()]
          .filter((t) => t.phase !== "completed")
          .map((t) => [t.threadId, t.phase ?? "idle"]),
      );
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM thread_checkin_links WHERE thread_id NOT IN (SELECT json_extract(value,'$[0]') FROM json_each(${keys}))`;
          yield* sql`INSERT INTO thread_checkin_links(thread_id,phase) SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]')
          FROM json_each(${keys}) WHERE true ON CONFLICT(thread_id) DO UPDATE SET phase=excluded.phase WHERE phase<>excluded.phase`;
        }),
      );
      previousSnapshot = data.value;
    }
    return { linked, taskLinks: [...links.values()], fixes };
  });
  let lastLinks: Effect.Success<ReturnType<typeof readLinks>> | undefined;
  const focus = Effect.fn("FactoryGraph.focus")(function* (mode: "read" | "local") {
    if (mode === "read") lastLinks = yield* readLinks();
    const { linked, taskLinks, fixes } = lastLinks ?? {
      linked: new Map<string, Todo>(),
      taskLinks: [],
      fixes: new Map<string, string>(),
    };
    const stages = yield* stageStore.list();
    const reviews = yield* briefs.summaries(linked, reports, stages);
    return { reviews, stages, taskLinks, fixes };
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
  const action = Effect.fn("FactoryGraph.action")(function* (
    input: Exclude<FactoryGraphAction, { generation: string }>,
  ) {
    return yield* apply(input).pipe(Effect.ensuring(clear), Effect.ensuring(io.clearBoard));
  }, lock.withPermits(1));
  return { read, action, report, focus, warm };
});
