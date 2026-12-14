import {
  ThreadId,
  type FactoryGraphAction,
  type FactoryOpsAction,
  type FocusItem,
  type FocusSource,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { AgentAwarenessRelay } from "../relay/AgentAwarenessRelay.ts";
import { forkParked } from "../serverActivation.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { reviewChoices } from "./ReviewBudgetService.ts";
import { digest, entries, type Feed, type Feeds, projectBoard } from "./BoardProjection.ts";
import * as CheckIn from "./CheckInSource.ts";
import * as Commands from "./Commands.ts";
import * as Graph from "./Graph.ts";
import * as Pager from "./PagerSource.ts";
import * as SourceIO from "./SourceIO.ts";
import { encodeJson, FactoryError, nowIso } from "./ThreadLedger.ts";
import * as ThreadLinks from "./ThreadLinks.ts";
import * as WorkflowSource from "./WorkflowSource.ts";

const isFactoryError = Schema.is(FactoryError);

export const make = Effect.gen(function* () {
  const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  const sql = yield* SqlClient.SqlClient;
  const io = yield* SourceIO.make;
  const workflows = yield* Workflows.Workflows;
  const link = yield* ThreadLinks.make;
  const submit = yield* Commands.make;
  const dependencyGraph = yield* Graph.make(io, environmentId);
  const lock = yield* Semaphore.make(1);
  const local = WorkflowSource.local.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const pager = Effect.fnUntraced(function* (now: string) {
    const pending = yield* sql<{
      mitigation_id: string;
    }>`SELECT mitigation_id FROM focus_undo_receipts WHERE confirmed_at IS NULL`;
    return yield* Pager.read(io, new Set(pending.map((row) => row.mitigation_id)), now);
  });
  let feeds: Feeds | undefined;
  let externalReadAt = -Infinity;

  // One external snapshot per server, regardless of the number of connected devices.
  // An action always checks the current source, even during the normal read window.
  const refresh = Effect.fn("Focus.refresh")(function* (mode: "read" | "submit") {
    if (mode === "submit") yield* io.clearBoard;
    const at = yield* nowIso;
    const previous = feeds;
    const readExternal =
      mode === "submit" || !previous || Date.parse(at) - externalReadAt >= 30_000;
    const read = <E>(key: FocusSource, source: Effect.Effect<Feed, E>) => {
      const last = previous?.[key];
      if (last && !readExternal && key !== "threads" && key !== "workflows")
        return Effect.succeed(last);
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
        checkin: read("checkin", CheckIn.read(io, at)),
        handoffs: read("handoffs", CheckIn.handoffs(io)),
        outgoing: read("outgoing", CheckIn.waiting(io)),
        workflows: read(
          "workflows",
          workflows.questions.pipe(
            Effect.map((questions) => ({ rows: questions.map(WorkflowSource.question) })),
          ),
        ),
        threads: read("threads", local),
      },
      { concurrency: 6 },
    );
    feeds = current;
    if (readExternal) externalReadAt = Date.parse(at);
    const rows = entries(current, environmentId);
    const links = yield* link(environmentId, rows);
    return projectBoard(environmentId, current, rows, links, at);
  }, lock.withPermits(1));

  const overview = Effect.fn("Focus.overview")(function* (mode: "read" | "submit") {
    const [{ board, targets }, details] = yield* Effect.all(
      [refresh(mode), dependencyGraph.focus()],
      { concurrency: 2 },
    );
    const threads = yield* sql<{
      id: string;
      choice: string | null;
      token: string | null;
      updatedAt: string;
    }>`SELECT t.thread_id id,d.choice,d.token,t.updated_at updatedAt FROM orchestration_v2_projection_threads t
      LEFT JOIN review_decisions d ON d.thread_id=t.thread_id
      WHERE t.thread_id IN (SELECT thread_id FROM review_decisions UNION ALL SELECT value FROM json_each(${encodeJson(details.reviews.map((r) => r.threadId))}))
        AND t.deleted_at IS NULL AND t.archived_at IS NULL AND json_extract(t.payload_json,'$.settledOverride') IS NOT 'settled'
        AND json_extract(t.payload_json,'$.settledAt') IS NULL AND coalesce(json_extract(t.payload_json,'$.snoozedUntil'),'')<=${yield* nowIso}`;
    const planning = threads.filter((r) => r.choice === "continue").map((r) => ThreadId.make(r.id));
    const available = new Map(threads.filter((t) => !t.token).map((t) => [t.id, t.updatedAt]));
    const reviewActions: FocusItem[] = [];
    for (const { threadId, runId } of details.reviews) {
      const updatedAt = available.get(threadId);
      if (!updatedAt) continue;
      const id = "ready:" + threadId;
      targets.set(id, { type: "review", runId, updatedAt });
      reviewActions.push({
        id,
        threadId,
        environmentId,
        kind: "review_budget",
        source: "threads",
        revision: digest(id, runId, updatedAt),
        title: "Ready for review",
        recommendation: "",
        consequenceOfDelay: "",
        incidentId: null,
        deadlineAt: null,
        options: reviewChoices,
      });
    }
    return { board: { ...board, ...details, planning, reviewActions }, targets };
  });
  const strip = Effect.fn("Focus.strip")(function* () {
    return (yield* overview("read")).board;
  });
  const action = Effect.fn("Focus.action")(function* (input: FactoryOpsAction, sessionId?: string) {
    if (environmentId !== input.environmentId) {
      return yield* new FactoryError({
        status: 409,
        message: "This request belongs to another server.",
      });
    }
    const current = yield* overview("submit");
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
    yield* dependencyGraph.warm(board).pipe(Effect.ignore);
    return board;
  });
  const graph = Effect.fn("Focus.graph")(function* (includeParked: boolean) {
    const { board } = yield* refresh("read");
    return yield* dependencyGraph.read(board, feeds?.handoffs.intakeCount ?? 0, includeParked);
  });
  const graphAction = Effect.fn("Focus.graphAction")(function* (input: FactoryGraphAction) {
    if (environmentId !== input.environmentId)
      return yield* new FactoryError({
        status: 409,
        message: "This request belongs to another server.",
      });
    return yield* dependencyGraph.action(input).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          externalReadAt = -Infinity;
        }),
      ),
    );
  });
  return { strip, action, sync, graph, graphAction, graphReport: dependencyGraph.report };
});

export const makeScoped = Effect.gen(function* () {
  const ops = yield* make;
  const relay = yield* AgentAwarenessRelay;
  yield* forkParked(
    Effect.forever(
      ops.sync().pipe(
        Effect.flatMap((board) => relay.syncFocus(board)),
        Effect.catch(() => Effect.logWarning("Unable to refresh Focus")),
        Effect.andThen(Effect.sleep("5 seconds")),
      ),
    ),
  );
  return ops;
});
