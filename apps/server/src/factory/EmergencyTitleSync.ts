import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { cleanEmergencyTitle } from "@t3tools/shared/emergencyTitle";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import {
  leaseProof,
  readClaim,
  threadBinding,
  type Authority,
  type Binding,
} from "./FactoryAuthority.ts";
import type { Claim, FactoryClient, TaskDetail } from "./FactoryClient.ts";
import { FactoryError } from "./ThreadLedger.ts";

export type EmergencyTitleSyncSource = "ai" | "manual";

export const isEmergencyClaim = (claim: Pick<Claim, "turn" | "task">): boolean =>
  claim.turn.role === "emergency" || claim.task.is_emergency === true;

// Review turns on an emergency task run in their own thread and must not rewrite the incident title.
export const isEmergencyTitleClaim = (claim: Pick<Claim, "turn" | "task">): boolean =>
  claim.turn.role !== "review" && isEmergencyClaim(claim);

export const isFactoryReuseTitleCommand = (commandId: string): boolean =>
  commandId.startsWith("factory:turn:") && commandId.endsWith(":title");

export const isFactoryOriginatedTitleCommand = (commandId: string): boolean =>
  commandId.startsWith("factory:title:") ||
  commandId.startsWith("factory:rename:") ||
  isFactoryReuseTitleCommand(commandId);

export const EMERGENCY_THREAD_TITLE_INSTRUCTIONS = `This thread handles a live production incident. Write a crisp, scannable, human-first incident title of about 3–9 words, up to about 72 characters.
- Lead with the affected customer name or names, or the affected system or region when the problem is platform-wide. Follow with a colon and the plain-English root cause or symptom, such as "Acme: Vitest snapshots dropped at 2 MiB cap" or "us-east: runner queue stalled on expired lease".
- When ASSISTANT messages contain an investigation, replace the initial alert symptom with the concrete root cause it found. This overrides any rule against promoting an assistant finding into the title.
- Never include hostnames or host tokens (host:...), tenant or account IDs, task, job, run, workflow, or trace IDs, URLs, internal detector slugs written in snake_case, or pager prefixes such as "Production incident:", "[SEV1]", "Emergency:", or "Alert:".
- Ignore Factory turn boilerplate such as "[Factory Turn ...]", "incident_key:", "Alarm:", and tool instructions.
- Use plain text with no quotes or trailing punctuation.`;

export const composeEmergencyTitleInstructions = (userInstructions: string): string => {
  const extra = userInstructions.trim();
  return extra
    ? `${EMERGENCY_THREAD_TITLE_INSTRUCTIONS}\n${extra}`
    : EMERGENCY_THREAD_TITLE_INSTRUCTIONS;
};

const emergencyThreadBinding = Effect.fn("EmergencyTitleSync.emergencyThreadBinding")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const binding = yield* threadBinding(sql, threadId);
  if (!binding) return null;
  const claim = yield* readClaim(binding).pipe(Effect.orElseSucceed(() => null));
  return claim && isEmergencyTitleClaim(claim) ? { binding, claim } : null;
});

export const isEmergencyThread = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  emergencyThreadBinding(sql, threadId).pipe(
    Effect.map(Boolean),
    Effect.orElseSucceed(() => false),
  );

export type EmergencyTitleSyncResult = "synced" | "unchanged" | "stale" | "terminal" | "skipped";

const isFactoryError = Schema.is(FactoryError);
const hasStatus =
  (...statuses: readonly number[]) =>
  (error: unknown): boolean =>
    isFactoryError(error) && statuses.includes(error.status);

const isSupersededByNewerOwner = (
  task: Pick<TaskDetail, "active_agent" | "turns">,
  threadId: ThreadId,
  claim: Claim,
): boolean => {
  if (task.active_agent) {
    if (task.active_agent.turn_id && task.active_agent.turn_id !== claim.turn.id) return true;
    if (task.active_agent.thread_id && task.active_agent.thread_id !== threadId) return true;
  }
  return Boolean(
    task.turns?.some((turn) => turn.role !== "review" && turn.turn_seq > claim.turn.turn_seq),
  );
};

// Revocations (including idle timeouts recording needs_human) leave no submitted turn receipt.
const hasSubmittedTurnReceipt = (binding: Pick<Binding, "receipt_json">): boolean =>
  binding.receipt_json !== null && binding.receipt_json.trim().length > 0;

const buildAllowedAiBaselines = (claim: Claim, previousTitle?: string): ReadonlySet<string> => {
  const baselines = new Set<string>();
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed) baselines.add(trimmed);
  };
  add(claim.task.title);
  if (claim.task.title) add(cleanEmergencyTitle(claim.task.title));
  add(previousTitle);
  return baselines;
};

export const make = (factory: Authority, sql: SqlClient.SqlClient) => {
  const locks = new Map<string, { lock: Semaphore.Semaphore; refs: number }>();

  const withTaskLock = <A, E, R>(taskId: string, effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        let entry = locks.get(taskId);
        if (!entry) {
          entry = { lock: Semaphore.makeUnsafe(1), refs: 0 };
          locks.set(taskId, entry);
        }
        entry.refs += 1;
        return entry;
      }),
      (entry) => entry.lock.withPermits(1)(effect),
      (entry) =>
        Effect.sync(() => {
          entry.refs -= 1;
          if (entry.refs === 0 && locks.get(taskId) === entry) {
            locks.delete(taskId);
          }
        }),
    );

  const syncLocked = Effect.fn("EmergencyTitleSync.syncLocked")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly taskId: string;
      readonly title: string;
      readonly previousTitle?: string;
      readonly leaseId?: string;
      readonly source: EmergencyTitleSyncSource;
    }): Effect.fn.Return<EmergencyTitleSyncResult, SqlError.SqlError | FactoryError> {
      const { threadId, taskId, title, previousTitle, leaseId, source } = input;
      const revalidateLocal = Effect.gen(function* () {
        const [thread] = yield* sql<{ title: string; deleted_at: string | null }>`
          SELECT title, deleted_at FROM orchestration_v2_projection_threads WHERE thread_id=${threadId}`;
        if (!thread || thread.deleted_at !== null || thread.title.trim() !== title) return null;
        const current = yield* emergencyThreadBinding(sql, threadId);
        if (!current || current.binding.factory_task_id !== taskId) return null;
        if (source === "ai" && leaseId !== undefined && current.binding.lease_id !== leaseId)
          return null;
        if (
          source === "ai" &&
          (current.binding.state === "revoked" || current.binding.state === "cancelling")
        )
          return null;
        return current;
      });

      let local = yield* revalidateLocal;
      if (!local) return "stale";

      const operator = Option.getOrUndefined(yield* Effect.option(factory.operator));
      const inspect = factory.client
        .inspectTask(taskId, "summary")
        .pipe(
          Effect.catchIf(hasStatus(401, 403), (error) =>
            operator ? operator.inspectTask(taskId, "summary") : Effect.fail(error),
          ),
        );
      const edit = (client: FactoryClient, revision: number, proof = {}) =>
        client.editTask(taskId, { expected_revision: revision, title, ...proof }).pipe(
          Effect.as("updated" as const),
          Effect.catchIf(hasStatus(409), () => Effect.succeed("conflict" as const)),
        );

      const allowedAiBaselines = buildAllowedAiBaselines(local.claim, previousTitle);
      let task = yield* inspect;
      if (task.id !== taskId) return "skipped";
      if (task.state === "trashed") return "terminal";
      if (task.title.trim() === title) return "unchanged";
      if (source === "ai" && isSupersededByNewerOwner(task, threadId, local.claim))
        return "skipped";
      if (
        source === "ai" &&
        allowedAiBaselines.size > 0 &&
        !allowedAiBaselines.has(task.title.trim())
      )
        return "skipped";

      const baselineFactoryTitle = task.title.trim();
      let retriedRevision = false;
      let triedOperatorFallback = false;
      let forceOperator = false;

      while (true) {
        // Revalidate local thread and binding immediately before PATCH so a concurrent local rename wins.
        const freshBeforePatch = yield* revalidateLocal;
        if (!freshBeforePatch) return "stale";
        local = freshBeforePatch;

        const leaseActiveLocally =
          local.binding.state === "active" || local.binding.state === "launching";
        const leaseReady =
          leaseActiveLocally && factory.connected() && !factory.uncertain(local.binding.lease_id);
        const canUseWorker = !forceOperator && task.state === "running" && leaseReady;
        const canUseOperator =
          operator !== undefined &&
          (source === "manual" ||
            (task.state !== "running" && hasSubmittedTurnReceipt(local.binding)));

        if (!canUseWorker && !canUseOperator) {
          // Wait for reconciliation after restart rather than dropping an active-lease AI title.
          if (source === "ai" && task.state === "running" && leaseActiveLocally && !leaseReady) {
            return yield* new FactoryError({
              status: 503,
              message: "Factory lease reconciliation pending.",
            });
          }
          yield* Effect.logDebug("No authorized Factory writer for emergency title sync", {
            taskId,
            threadId,
            source,
          });
          return "skipped";
        }

        const asWorker = canUseWorker;
        const writer = asWorker ? factory.client : operator!;
        const outcome = yield* edit(
          writer,
          task.revision,
          asWorker ? leaseProof(local.binding) : {},
        );
        if (outcome === "updated") {
          yield* factory.client.boardChanged.open;
          return "synced";
        }

        const freshLocal = yield* revalidateLocal;
        if (!freshLocal) return "stale";
        local = freshLocal;

        const previousRevision = task.revision;
        task = yield* inspect;
        if (task.id !== taskId) return "skipped";
        if (task.state === "trashed") return "terminal";
        if (task.title.trim() === title) return "unchanged";
        if (source === "ai" && isSupersededByNewerOwner(task, threadId, local.claim))
          return "skipped";
        if (source === "ai" && task.title.trim() !== baselineFactoryTitle) return "skipped";

        if (task.revision !== previousRevision && !retriedRevision) {
          retriedRevision = true;
          continue;
        }
        if (
          asWorker &&
          operator !== undefined &&
          !triedOperatorFallback &&
          (source === "manual" ||
            (task.state !== "running" && hasSubmittedTurnReceipt(local.binding)))
        ) {
          forceOperator = true;
          triedOperatorFallback = true;
          retriedRevision = false;
          continue;
        }
        yield* Effect.logWarning("Emergency title sync conflicted", { taskId, threadId, source });
        return "skipped";
      }
    },
    (effect, input) =>
      effect.pipe(
        Effect.catchTags({
          FactoryError: (error) => {
            if (error.status === 404 || error.status === 422)
              return Effect.succeed("terminal" as const);
            if (error.status === 401 || error.status === 403)
              return Effect.logWarning("Emergency title sync unauthorized", {
                taskId: input.taskId,
                threadId: input.threadId,
                source: input.source,
                status: error.status,
              }).pipe(Effect.as("skipped" as const));
            return Effect.fail(error);
          },
        }),
      ),
  );

  const syncEffect = Effect.fn("EmergencyTitleSync.syncEffect")(function* (input: {
    readonly threadId: ThreadId;
    readonly title: string;
    readonly previousTitle?: string;
    readonly leaseId?: string;
    readonly source: EmergencyTitleSyncSource;
  }) {
    const title = input.title.trim();
    if (!title) return "skipped" as const;
    const emergency = yield* emergencyThreadBinding(sql, input.threadId);
    if (!emergency) return "skipped" as const;
    return yield* withTaskLock(
      emergency.binding.factory_task_id,
      syncLocked({
        threadId: input.threadId,
        taskId: emergency.binding.factory_task_id,
        title,
        ...(input.previousTitle === undefined ? {} : { previousTitle: input.previousTitle }),
        ...(input.leaseId === undefined ? {} : { leaseId: input.leaseId }),
        source: input.source,
      }),
    );
  });

  return { syncEffect };
};
