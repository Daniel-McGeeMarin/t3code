import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { routineSpan } from "@t3tools/shared/routineSpan";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as ServerBootGeneration from "../orchestration-v2/ServerBootGeneration.ts";
import { ProcessRunner } from "../processRunner.ts";
import { digest } from "./BoardProjection.ts";
import type { Binding } from "./FactoryAuthority.ts";
import type { API } from "./FactoryClient.ts";
import { nowIso } from "./ThreadLedger.ts";

export function latestIso(...values: ReadonlyArray<string | null | undefined>): string | null {
  let latest = -Infinity;
  for (const value of values) {
    if (!value) continue;
    const ms = Date.parse(value);
    if (ms > latest) latest = ms;
  }
  return Number.isFinite(latest) ? DateTime.formatIso(DateTime.makeUnsafe(latest)) : null;
}

export function parseGitHeadCommit(output: string | null): {
  head?: string;
  lastCommitAt?: string;
} {
  const match =
    /^([a-f0-9]{40}|[a-f0-9]{64}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))$/i.exec(
      output?.trim() ?? "",
    );
  if (!match) return {};
  const lastCommitAt = latestIso(match[2]);
  return lastCommitAt ? { head: match[1]!, lastCommitAt } : {};
}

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

const leaseRuns = (sql: SqlClient.SqlClient, thread: string, previousRunOrdinal: number) =>
  sql`(SELECT run_id FROM orchestration_v2_projection_runs
    WHERE thread_id=${thread} AND ordinal>${previousRunOrdinal})`;

const leaseScope = (sql: SqlClient.SqlClient, thread: string, previousRunOrdinal: number) =>
  sql`thread_id=${thread} AND ((run_id IS NULL AND ${previousRunOrdinal}=0)
    OR run_id IN ${leaseRuns(sql, thread, previousRunOrdinal)})`;

export const makeLive = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const hub = Option.getOrUndefined(yield* Effect.serviceOption(CommandOutputHub.CommandOutputHub));
  const bootGeneration = yield* ServerBootGeneration.ServerBootGeneration;
  // Work an earlier process owned died with it, whatever its row still says. A row without a
  // stamp predates them, so it counts only where the runtime does not track its boots.
  const thisBoot =
    bootGeneration === ServerBootGeneration.UNTRACKED_BOOT_GENERATION
      ? sql`(boot_generation IS NULL OR boot_generation=${bootGeneration})`
      : sql`boot_generation=${bootGeneration}`;
  return Effect.fn("Factory.live", { attributes: routineSpan })(function* (
    thread: string,
    previousRunOrdinal = 0,
  ) {
    const scope = leaseScope(sql, thread, previousRunOrdinal);
    // A reused thread keeps rows of earlier turns. Only this lease's own work may hold it open.
    const runs = leaseRuns(sql, thread, previousRunOrdinal);
    const activityScope = sql`((${scope}) OR thread_id IN (SELECT child_thread_id FROM agents))`;
    const [row] = yield* sql<{
      run_id: string | null;
      requested_at: string | null;
      last_progress_at: string | null;
      status: string | null;
      completed_at: string | null;
      tool: number;
      background_waiting: number;
      cwd: string | null;
      checkpoint: string | null;
      provider_id: string | null;
      model_id: string | null;
      model_json: string | null;
      user_message_id: string | null;
      failure_class: string | null;
      retryable: number | null;
      reset_at: string | null;
      provider_retry_json: string | null;
      exhausted_run_id: string | null;
      error_code: string | null;
      error_message: string | null;
      last_assistant_snippet: string | null;
    }>`
      WITH agents AS (
        SELECT child_thread_id,updated_at FROM orchestration_v2_projection_subagents WHERE ${scope}
      ), checkpoints AS (
        SELECT checkpoint_id,captured_at FROM orchestration_v2_projection_checkpoints WHERE ${scope}
      ), activity(at) AS (
        SELECT updated_at FROM orchestration_v2_projection_messages
          WHERE ${activityScope} AND role='assistant'
        UNION ALL SELECT updated_at FROM orchestration_v2_projection_turn_items
          WHERE ${activityScope} AND type NOT IN ('user_message','error','run_interrupt_request',
            'run_interrupt_result','system_notice','thread_created','notification')
        UNION ALL SELECT updated_at FROM agents
        UNION ALL SELECT captured_at FROM checkpoints
      )
      SELECT r.run_id,r.requested_at,r.status,r.completed_at,
        (SELECT max(at) FROM activity) last_progress_at,
        coalesce(json_extract(r.payload_json,'$.providerInstanceId'),json_extract(r.payload_json,'$.modelSelection.instanceId'),r.provider) provider_id,
        json_extract(r.payload_json,'$.modelSelection') model_json,
        json_extract(r.payload_json,'$.userMessageId') user_message_id,
        json_extract(e.payload_json,'$.failure.class') failure_class,
        json_extract(e.payload_json,'$.failure.retryable') retryable,
        json_extract(e.payload_json,'$.failure.resetAt') reset_at,
        l.provider_retry_json, l.exhausted_run_id,
        json_extract(r.payload_json,'$.modelSelection.model') model_id,
        coalesce(json_extract(e.payload_json,'$.failure.code'),json_extract(e.payload_json,'$.failure.class'),
          json_extract(r.payload_json,'$.error.code')) error_code,
        coalesce(json_extract(e.payload_json,'$.failure.message'),json_extract(r.payload_json,'$.error.message'),
          json_extract(r.payload_json,'$.error')) error_message,
        (SELECT substr(json_extract(m.payload_json,'$.text'),1,512) FROM orchestration_v2_projection_messages m
          WHERE m.thread_id=t.thread_id AND m.run_id=r.run_id AND m.role='assistant' AND m.streaming=0
          ORDER BY m.created_at DESC,m.rowid DESC LIMIT 1) last_assistant_snippet,
        json_extract(t.payload_json,'$.worktreePath') cwd,
        EXISTS(SELECT 1 FROM orchestration_v2_projection_turn_items WHERE ${scope}
          AND type IN ('dynamic_tool','command_execution') AND status IN ('pending','running','waiting')
          AND ${thisBoot}) tool,
        (EXISTS(SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id=t.thread_id
           AND effect_type='provider-runtime.continue' AND status IN ('pending','running')
           AND json_extract(payload_json,'$.sourceRunId') IN ${runs}) OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id AND status='queued'
           AND ordinal>${previousRunOrdinal}) OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_subagents s WHERE ${scope} AND (
           -- An app-owned delegation runs in its own thread and outlives the process.
           (s.status IN ('pending','running','waiting') AND (s.origin='app_owned' OR ${thisBoot})) OR s.completion_delivery_state IN ('pending','claimed') OR
           EXISTS(SELECT 1 FROM orchestration_v2_projection_runs child WHERE child.thread_id=s.child_thread_id
             AND child.status IN ('queued','preparing','starting','running','waiting')))) OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_provider_threads p,
           json_each(p.payload_json,'$.pendingBackgroundTasks') job WHERE p.thread_id=t.thread_id
           AND p.provider_thread_id=r.provider_thread_id AND ${thisBoot}
           -- On a reused thread, a job that names no run may belong to an earlier lease.
           AND ((${previousRunOrdinal}=0 AND json_extract(job.value,'$.runId') IS NULL)
             OR json_extract(job.value,'$.runId') IN ${runs}) AND
           (json_extract(job.value,'$.kind') IN ('subagent','background_task') OR json_extract(job.value,'$.awaited')=1)) OR
         EXISTS(SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE thread_id=t.thread_id AND status='pending'
           AND (${previousRunOrdinal}=0 OR node_id IN (
             SELECT node_id FROM orchestration_v2_projection_nodes WHERE ${scope}))
           -- A question answered by message needs no live process.
           AND (json_extract(payload_json,'$.responseCapability.type')='message' OR ${thisBoot}))) background_waiting,
        (SELECT checkpoint_id FROM checkpoints ORDER BY captured_at DESC LIMIT 1) checkpoint
      FROM orchestration_v2_projection_threads t LEFT JOIN orchestration_v2_projection_runs r
        ON r.run_id=(SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id
          AND ordinal>${previousRunOrdinal} ORDER BY status IN ('preparing','starting','running','waiting') DESC,ordinal DESC LIMIT 1)
      LEFT JOIN factory_leases l ON l.thread_id=t.thread_id AND l.state='active'
      LEFT JOIN orchestration_v2_projection_turn_items e ON e.turn_item_id=(
        SELECT turn_item_id FROM orchestration_v2_projection_turn_items
        WHERE thread_id=t.thread_id AND run_id=r.run_id AND type='error'
          AND (json_extract(r.payload_json,'$.rootNodeId') IS NULL OR json_extract(payload_json,'$.nodeId') IS json_extract(r.payload_json,'$.rootNodeId'))
        ORDER BY updated_at DESC,rowid DESC LIMIT 1)
      WHERE t.thread_id=${thread}`;
    if (!row) return;
    const streamAt =
      row.run_id && hub?.lastActivityAt ? yield* hub.lastActivityAt(ThreadId.make(thread)) : null;
    return {
      ...row,
      last_progress_at: latestIso(
        row.last_progress_at,
        streamAt && (!row.requested_at || Date.parse(streamAt) >= Date.parse(row.requested_at))
          ? streamAt
          : null,
      ),
    };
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
  const commitCache = new Map<string, { cwd: string; lastCommitAt: string | null }>();
  const cachedCommit = (leaseId: string, cwd: string | null | undefined) => {
    const cached = commitCache.get(leaseId);
    return cached && cached.cwd === cwd ? cached.lastCommitAt : null;
  };
  const evict = (leaseId: string): void => {
    commitCache.delete(leaseId);
  };
  const observe = Effect.fn("Factory.observe")(function* (b: Binding, previousRunOrdinal = 0) {
    const row = yield* live(b.thread_id, previousRunOrdinal);
    const actions =
      yield* sql<Action>`SELECT updated_at || ':' || turn_item_id cursor,updated_at at,
      type || ':' || coalesce(json_extract(payload_json,'$.toolName'),'') || ':' ||
        substr(coalesce(json_extract(payload_json,'$.input'),''),1,2048) action,
      CASE WHEN status='failed' OR json_extract(payload_json,'$.outputIndicatesFailure')=1 OR json_extract(payload_json,'$.exitCode')<>0
        THEN substr(coalesce(json_extract(payload_json,'$.output'),status),-2048) END error
      FROM orchestration_v2_projection_turn_items WHERE ${leaseScope(sql, b.thread_id, previousRunOrdinal)}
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
    const { head, lastCommitAt = null } = parseGitHeadCommit(commit);
    if (row?.cwd) commitCache.set(b.lease_id, { cwd: row.cwd, lastCommitAt });
    else evict(b.lease_id);
    const diff = head && changes !== null ? digest(head, changes) : (b.diff ?? "unknown");
    const progress = latestIso(
      b.progress,
      row?.last_progress_at,
      b.diff && b.diff !== diff ? yield* nowIso : null,
      actions.findLast((a) => a.error === null)?.at,
    );
    const cycles = aggregate(actions, diff);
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
    return {
      row,
      cycles,
      checkpoint,
      diff,
      cursor: actions.at(-1)?.cursor ?? b.cursor,
      progress,
      lastCommitAt,
    };
  });
  return { live, observe, cachedCommit, evict };
});
