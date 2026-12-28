import {
  canDismissIncident,
  incidentVerdict,
  isIncidentClosed,
  type FocusIncident,
  type FactoryGraphActionResult,
  type FactoryGraphAction,
  type FactoryOpsAction,
  type FocusItem,
  type FocusSource,
} from "@t3tools/contracts/factory";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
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

  // One external snapshot per server, regardless of the number of connected devices.
  // Local submissions re-read their owning sources even during a background HTTP refresh.
  const load = Effect.fn("Focus.load")(function* (mode: "read" | "submit" | "local") {
    if (mode === "submit") yield* io.clearBoard;
    const at = yield* nowIso;
    const previous = feeds;
    const readExternal =
      mode === "submit" ||
      (mode === "read" && (!previous || Date.parse(at) - externalReadAt >= 30_000));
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
    if (mode !== "local") feeds = current;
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
    return {
      ...board,
      ...details,
      planning: details.stages.filter((s) => s.stage === "plan").map((s) => s.threadId),
      shipping: details.stages.filter((s) => s.stage === "shipping").map((s) => s.threadId),
      incidents: board.incidents.map(attachContext),
      customerWatchHistory: (board.customerWatchHistory ?? []).map(attachContext),
      ...(pipelineHealth.ok && !pipelineHealth.stale ? {} : { pipelineHealth }),
    };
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
    const { board } = yield* refresh("read");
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
      Effect.ensuring(
        Effect.sync(() => {
          externalReadAt = -Infinity;
        }),
      ),
    );
  });
  const incidents = Effect.fn("Focus.incidents")(function* (params?: {
    recentHours?: number;
    limit?: number;
  }) {
    if (!factory)
      return yield* new FactoryError({ status: 404, message: "Factory is unavailable." });
    const feed = yield* factory.client.incidents({
      ...(params?.recentHours !== undefined ? { recent_hours: params.recentHours } : {}),
      ...(params?.limit !== undefined ? { limit: params.limit } : {}),
    });
    return FactoryProjection.projectIncidentFeed(feed, environmentId);
  });
  const incident = Effect.fn("Focus.incident")(function* (incidentId: string) {
    if (!factory)
      return yield* new FactoryError({ status: 404, message: "Factory is unavailable." });
    if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(incidentId))
      return yield* new FactoryError({ status: 400, message: "Invalid incident id." });
    const feed = yield* factory.client.incident(incidentId);
    return FactoryProjection.projectIncidentFeed(feed, environmentId);
  });
  const digest = Effect.fn("Focus.digest")(function* (windowHours?: number) {
    if (!factory)
      return yield* new FactoryError({ status: 404, message: "Factory is unavailable." });
    const wire = yield* factory.client.digest(windowHours);
    return FactoryProjection.projectDigest(wire, environmentId);
  });
  return {
    strip,
    clear: dependencyGraph.clear,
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
                Effect.flatMap((dirty) => (dirty ? ops.clear : Effect.void)),
              )
            : Effect.sleep("5 seconds"),
        ),
      ),
    ),
  );
  return ops;
});
