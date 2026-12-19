import { CommandId, MessageId, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type { OrchestratorV2Shape } from "../orchestration-v2/Orchestrator.ts";
import type { Authority, Binding } from "./FactoryAuthority.ts";
import type { API } from "./FactoryClient.ts";
import type * as Progress from "./FactoryProgress.ts";
import { compact, FactoryError, invalid } from "./ThreadLedger.ts";

export const canCloseNoChange = (task: API["Task"]) =>
  task.lane === "hardening" ||
  ["post_merge_review", "post_merge_structural_smell", "flake_ledger"].includes(task.source_kind);

export const closeNoChangeGuidance =
  'If the investigation shows no code change or PR is needed, including a false-positive review or flake report, file any cross-repo follow-up via Factory subtasks or intake first, then call t3_factory_task(action:"close_no_change", summary:"...") with the evidence.';

export const revocationStop = (threadId: string) => ({
  type: "thread.stop" as const,
  commandId: CommandId.make("factory:revoke:" + threadId),
  threadId: ThreadId.make(threadId),
  reason: "Factory revoked this lease.",
});

const nudge =
  'Your turn ended with an active Factory lease and no shipment or escalation. Either ship your changes and call `t3_factory_task(action:"complete", ...)`, cite an already-merged PR with `t3_factory_task(action:"already_fixed", prNumber, summary)`, or escalate via `t3_thread_alert(state:"needs_human", reason:"..." )`.';

type Live = Effect.Success<typeof Progress.make>["live"];
type Run = NonNullable<Effect.Success<ReturnType<Live>>>;
export const needsStop = (run: Run | undefined) =>
  !!run &&
  (!!run.tool ||
    !!run.background_waiting ||
    ["preparing", "starting", "running", "waiting"].includes(run.status ?? ""));

const idle = (run: Run) =>
  !run.tool &&
  !run.waiting &&
  (run.run_id === null || ["completed", "failed", "cancelled", "error"].includes(run.status ?? ""));

interface Watch {
  lock: Semaphore.Semaphore;
  gate?: Pick<API["Gate"], "kind" | "task_revision">;
  idle?: { runId: string; since: number };
  nudgedRunId?: string;
  resumedRunId?: string;
  lastResumedRevision?: number;
  pending?: { revision: number; note: string };
}

export const make = Effect.fn("FactoryLiveness.make")(function* (
  factory: Authority,
  dispatch: OrchestratorV2Shape["dispatch"],
  live: Live,
  graceMs: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const watches = new Map<string, Watch>();
  const watch = (b: Binding) => {
    let w = watches.get(b.lease_id);
    if (!w) {
      w = { lock: Semaphore.makeUnsafe(1) };
      watches.set(b.lease_id, w);
    }
    return w;
  };
  const send = (b: Binding, key: string, text: string) =>
    dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(key),
      messageId: MessageId.make(key),
      threadId: ThreadId.make(b.thread_id),
      createdBy: "agent",
      creationSource: "server",
      text,
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
    }).pipe(
      Effect.mapError(
        (cause) =>
          new FactoryError({
            status: 503,
            message: "Failed to queue the Factory follow-up.",
            cause,
          }),
      ),
    );

  const resume = Effect.fn("Factory.resume")(function* (
    b: Binding,
    w: Watch,
    revision: number,
    note = "",
  ) {
    if (revision <= (w.lastResumedRevision ?? 0)) return;
    w.pending ??= { revision, note: note.trim() };
    const pending = w.pending;
    yield* factory.requireOwned(b);
    const run = yield* live(b.thread_id);
    yield* send(
      b,
      `factory:resume:${b.factory_task_id}:${pending.revision}`,
      pending.note
        ? `Operator resumed your Factory task with guidance:\n\n${pending.note}\n\nPlease continue and ship or complete the task.`
        : "Operator resumed your Factory task. Please continue and ship or complete the task.",
    );
    w.lastResumedRevision = pending.revision;
    delete w.pending;
    delete w.gate;
    delete w.idle;
    delete w.nudgedRunId;
    if (run?.run_id) w.resumedRunId = run.run_id;
  });

  // Hold the same lease lock across resolution and dispatch so a concurrent poll
  // cannot deliver a generic wake before the operator's guidance.
  factory.onAndonResolution((b, resolve, shouldResume, note) => {
    const w = watch(b);
    return w.lock.withPermit(
      Effect.gen(function* () {
        const changed = yield* resolve;
        delete w.gate;
        delete w.pending;
        if (shouldResume && changed.state === "running") {
          yield* resume(b, w, changed.revision, note).pipe(
            Effect.catch(() =>
              Effect.logWarning("Factory resume pending reconciliation", { lease: b.lease_id }),
            ),
          );
        }
        return changed;
      }),
    );
  });

  type TaskSnapshot = API["Task"] | API["HeartbeatTask"];
  const inspect = Effect.fn("Factory.inspect")(function* (
    b: Binding,
    w: Watch,
    prefetchedTask?: TaskSnapshot,
  ) {
    const task = prefetchedTask ?? (yield* factory.client.task(b.factory_task_id));
    if (task.id !== b.factory_task_id) return yield* invalid("Unexpected Factory task.");
    if (task.gate) {
      w.gate = { kind: task.gate.kind, task_revision: task.gate.task_revision };
      delete w.pending;
      delete w.idle;
      return;
    }
    if (task.gate !== null || task.state !== "running") return;
    const run = yield* live(b.thread_id);
    if (!run) return;
    const cleared = w.gate;
    delete w.gate;
    if (cleared?.kind === "andon" && task.revision > cleared.task_revision)
      w.pending = { revision: task.revision, note: "" };
    if (w.pending) {
      if (idle(run)) yield* resume(b, w, w.pending.revision);
      return;
    }
    if (b.autonomy !== "auto" || task.autonomy !== "auto" || !run.run_id || !idle(run)) {
      delete w.idle;
      return;
    }
    if (w.resumedRunId === run.run_id || w.nudgedRunId === run.run_id) return;
    const now = yield* Clock.currentTimeMillis;
    if (w.idle?.runId !== run.run_id) {
      const completed = Date.parse(run.completed_at ?? "");
      w.idle = {
        runId: run.run_id,
        since: Number.isFinite(completed) && completed <= now ? completed : now,
      };
    }
    if (now - w.idle.since < graceMs) return;

    const shouldNudge = run.status === "completed" && !w.nudgedRunId;
    if (shouldNudge) yield* factory.requireOwned(b);
    const current = yield* live(b.thread_id);
    if (
      !current ||
      current.run_id !== run.run_id ||
      current.status !== run.status ||
      !idle(current)
    )
      return;
    if (shouldNudge) {
      const key = `factory:nudge:${b.lease_id}:${w.lastResumedRevision ?? 0}`;
      const [sent] =
        yield* sql`SELECT 1 FROM orchestration_command_receipts WHERE command_id=${key} AND status='accepted'`;
      if (!sent) {
        const closeGuidance =
          "lane" in task && "source_kind" in task && canCloseNoChange(task as API["Task"]);
        yield* send(b, key, closeGuidance ? `${nudge}\n${closeNoChangeGuidance}` : nudge);
        w.nudgedRunId = run.run_id;
        return;
      }
    }
    const [message] = yield* sql<{
      text: string | null;
    }>`SELECT substr(json_extract(payload_json,'$.text'),1,4096) text
      FROM orchestration_v2_projection_messages WHERE thread_id=${b.thread_id} AND role='assistant' AND streaming=0
      ORDER BY created_at DESC,rowid DESC LIMIT 1`;
    const summary =
      compact(message?.text ?? "", 240) ||
      "Autonomous worker finished without shipping or raising a decision.";
    const raised = yield* factory.andon(b.thread_id, summary, task.revision);
    if (raised?.gate) w.gate = raised.gate;
    delete w.idle;
  });
  return {
    poll: (b: Binding, prefetchedTask?: TaskSnapshot) => {
      const w = watch(b);
      return w.lock.withPermit(inspect(b, w, prefetchedTask));
    },
    occupied: (b: Binding) =>
      (b.state === "active" || b.state === "launching" || b.state === "cancelling") &&
      !watches.get(b.lease_id)?.gate,
    prune: (ids: Set<string>) => {
      for (const id of watches.keys()) if (!ids.has(id)) watches.delete(id);
    },
  };
});
