import { routineSpan } from "@t3tools/shared/routineSpan";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ProcessRunner } from "../processRunner.ts";
import { digest } from "./BoardProjection.ts";
import type { Binding } from "./FactoryAuthority.ts";
import type { API } from "./FactoryClient.ts";
import { nowIso } from "./ThreadLedger.ts";

export interface Action {
  cursor: string;
  at: string;
  action: string;
  error: string | null;
}

const normalize = (s: string) =>
  s
    .replace(/\x1b\[[\d;]*m/g, "")
    .replace(/\b[0-9a-f]{8,}\b|\b\d+(?:\.\d+)?(?:ms|s)?\b/gi, "#")
    .replace(/\s+/g, " ")
    .trim();

export function aggregate(actions: readonly Action[], diff_fingerprint: string) {
  const cycles: API["Cycle"][] = [];
  for (const row of actions) {
    const action_fingerprint = digest(normalize(row.action));
    const error_fingerprint = row.error === null ? null : digest(normalize(row.error));
    const last = cycles.at(-1);
    if (
      last &&
      last.action_fingerprint === action_fingerprint &&
      last.error_fingerprint === error_fingerprint
    )
      last.count++;
    else cycles.push({ action_fingerprint, error_fingerprint, diff_fingerprint, count: 1 });
  }
  return cycles;
}

export const makeLive = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return Effect.fn("Factory.live", { attributes: routineSpan })(function* (thread: string) {
    const [row] = yield* sql<{
      run_id: string | null;
      status: string | null;
      completed_at: string | null;
      tool: number;
      background_waiting: number;
      waiting: number;
      cwd: string | null;
      checkpoint: string | null;
    }>`
      SELECT r.run_id,r.status,r.completed_at,json_extract(t.payload_json,'$.worktreePath') cwd,
        EXISTS(SELECT 1 FROM orchestration_v2_projection_turn_items WHERE thread_id=t.thread_id
          AND type IN ('dynamic_tool','command_execution') AND status IN ('pending','running','waiting')) tool,
        (EXISTS(SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id=t.thread_id
           AND effect_type='provider-runtime.continue' AND status IN ('pending','running')) OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id AND status='queued') OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_subagents s WHERE s.thread_id=t.thread_id AND (
           s.status IN ('pending','running','waiting') OR s.completion_delivery_state IN ('pending','claimed') OR
           EXISTS(SELECT 1 FROM orchestration_v2_projection_runs child WHERE child.thread_id=s.child_thread_id
             AND child.status IN ('queued','preparing','starting','running','waiting')))) OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_provider_threads p,
           json_each(p.payload_json,'$.pendingBackgroundTasks') job WHERE p.thread_id=t.thread_id AND
           (json_extract(job.value,'$.kind') IN ('subagent','background_task') OR json_extract(job.value,'$.awaited')=1)) OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE thread_id=t.thread_id AND status='pending')) background_waiting,
        (EXISTS(SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id=t.thread_id
           AND effect_type='provider-runtime.continue' AND status IN ('pending','running')) OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id AND status='queued') OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_subagents s WHERE s.thread_id=t.thread_id AND (
           s.status IN ('pending','running','waiting') OR s.completion_delivery_state IN ('pending','claimed') OR
           EXISTS(SELECT 1 FROM orchestration_v2_projection_runs child WHERE child.thread_id=s.child_thread_id
             AND child.status IN ('queued','preparing','starting','running','waiting')))) OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_provider_threads p,
           json_each(p.payload_json,'$.pendingBackgroundTasks') job WHERE p.thread_id=t.thread_id AND
           (json_extract(job.value,'$.kind') IN ('subagent','background_task') OR json_extract(job.value,'$.awaited')=1)) OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE thread_id=t.thread_id AND status='pending') OR
         EXISTS(SELECT 1 FROM thread_stages WHERE thread_id=t.thread_id AND stage IN ('waiting','review','plan'))) waiting,
        (SELECT checkpoint_id FROM orchestration_v2_projection_checkpoints WHERE thread_id=t.thread_id ORDER BY captured_at DESC LIMIT 1) checkpoint
      FROM orchestration_v2_projection_threads t LEFT JOIN orchestration_v2_projection_runs r
        ON r.run_id=(SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id
          ORDER BY status IN ('preparing','starting','running','waiting') DESC,ordinal DESC LIMIT 1)
      WHERE t.thread_id=${thread}`;
    return row;
  });
});

// Read completed tool observations from the projection. Streaming output never enters
// the heartbeat or its durable replay buffer.
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const runner = yield* ProcessRunner;
  const git = (cwd: string, args: string[]) =>
    runner
      .run({
        command: "git",
        args: ["--no-optional-locks", ...args],
        cwd,
        timeout: "3 seconds",
        maxOutputBytes: 2 * 1024 * 1024,
        outputMode: "truncate",
      })
      .pipe(
        Effect.map((r) => (r.code === 0 ? r.stdout.trim() : null)),
        Effect.orElseSucceed(() => null),
      );
  const live = yield* makeLive;
  const observe = Effect.fn("Factory.observe")(function* (b: Binding) {
    const row = yield* live(b.thread_id);
    const actions =
      yield* sql<Action>`SELECT updated_at || ':' || turn_item_id cursor,updated_at at,
      type || ':' || coalesce(json_extract(payload_json,'$.toolName'),'') || ':' ||
        substr(coalesce(json_extract(payload_json,'$.input'),''),1,2048) action,
      CASE WHEN status='failed' OR json_extract(payload_json,'$.outputIndicatesFailure')=1 OR json_extract(payload_json,'$.exitCode')<>0
        THEN substr(coalesce(json_extract(payload_json,'$.output'),status),-2048) END error
      FROM orchestration_v2_projection_turn_items WHERE thread_id=${b.thread_id}
        AND type IN ('command_execution','dynamic_tool','file_change') AND status IN ('completed','failed')
        AND updated_at || ':' || turn_item_id > ${b.cursor} ORDER BY cursor LIMIT 256`;
    const [commit, changes] = row?.cwd
      ? yield* Effect.all(
          [
            git(row.cwd, ["log", "-1", "--format=%H %cI", "HEAD"]),
            git(row.cwd, ["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--"]),
          ],
          { concurrency: 2 },
        )
      : [null, null];
    const [head, lastCommit] = commit?.split(" ") ?? [];
    const diff = head && changes !== null ? digest(head, changes) : (b.diff ?? "unknown");
    const cycles = aggregate(actions, diff);
    const progress =
      b.diff && b.diff !== diff
        ? yield* nowIso
        : (actions.findLast((a) => a.error === null)?.at ?? b.progress);
    const last = cycles.at(-1);
    const checkpoint: API["Checkpoint"] = {
      branch_name: b.branch_name,
      transcript_ref: "t3:thread:" + b.thread_id,
      ...(row?.checkpoint ? { checkpoint_ref: "t3:checkpoint:" + row.checkpoint } : {}),
      ...(head && /^[a-f0-9]{40}$/.test(head) ? { last_verified_head: head } : {}),
      ...(last?.error_fingerprint
        ? {
            failure_fingerprint: last.error_fingerprint,
            failure_summary: "Tool failed on " + last.action_fingerprint,
          }
        : {}),
    };
    const active =
      !!row?.status && ["preparing", "starting", "running", "waiting"].includes(row.status);
    const activity: API["Heartbeat"]["activity"] = row?.tool
      ? "tool"
      : row?.waiting || row?.status === "waiting"
        ? "waiting"
        : active
          ? "working"
          : b.state === "cancelling" ||
              row?.status === "interrupted" ||
              (b.autonomy !== "auto" && (row?.status === "failed" || row?.status === "cancelled"))
            ? "stopped"
            : "idle";
    return {
      activity,
      cycles,
      checkpoint,
      progress,
      diff,
      lastCommit,
      cursor: actions.at(-1)?.cursor ?? b.cursor,
    };
  });
  return { live, observe };
});
