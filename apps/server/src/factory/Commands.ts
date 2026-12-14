import { CommandId, type EnvironmentId, type FactoryOpsAction } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Workflows from "../workflows/Workflows.ts";
import type { Projection } from "./BoardProjection.ts";
import * as ReviewBudgetService from "./ReviewBudgetService.ts";
import { decode, type SourceIO, unavailable } from "./SourceIO.ts";
import { FactoryError, invalid, nowIso } from "./ThreadLedger.ts";

const stale = () =>
  new FactoryError({ status: 409, message: "This request changed. Refresh before taking action." });
const confirmed = decode("Confirmation", Schema.Struct({ ok: Schema.Literal(true) }));

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const workflows = yield* Workflows.Workflows;
  const threads = yield* ThreadManagementService;
  const reviews = yield* ReviewBudgetService.make;
  const runner = yield* ProcessRunner.ProcessRunner;
  return Effect.fn("FocusCommands.submit")(function* (
    environmentId: EnvironmentId,
    io: SourceIO,
    current: Projection,
    input: FactoryOpsAction,
    sessionId?: string,
  ) {
    const { board, targets } = current;
    const item = board.needsYou.find((r) => r.id === input.id && r.threadId === input.threadId);
    const target = targets.get(input.id);
    const choice = item?.options.find((o) => o.id === input.optionId);
    if (
      environmentId !== input.environmentId ||
      !target ||
      !item ||
      !choice ||
      item.revision !== input.revision ||
      board.sources[item.source].status !== "fresh" ||
      (item.incidentId && board.sources.pager.status !== "fresh")
    )
      return yield* stale();
    const reason = input.reason?.trim();
    if (choice.requireReason && !reason) return yield* invalid("This choice needs a reason.");
    switch (target.type) {
      case "review": {
        const common = {
          threadId: item.threadId,
          commandId: CommandId.make(`factory:review:${item.revision}:${choice.id}`),
        };
        const apply = Effect.gen(function* () {
          if (choice.id === "finish") yield* threads.settleThread({ ...common, byOwnAgent: false });
          if (choice.id === "park")
            yield* threads.dispatch({
              ...common,
              type: "thread.snooze",
              snoozedUntil: DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 24 })),
            });
        }).pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({
                cause,
                status: 409,
                message: "The thread could not be organized. Check pending requests and try again.",
              }),
          ),
        );
        yield* reviews.decide(item.threadId, choice.id, target.openedAt, target.bonusRounds, apply);
        break;
      }
      case "workflow":
        yield* workflows.answer(
          target.runId,
          target.name,
          { choice: choice.id, ...(reason ? { reason } : {}) },
          sessionId ? { label: "T3 Code", sessionId } : undefined,
        );
        break;
      case "clear": {
        const removed = yield* sql`DELETE FROM thread_alerts WHERE thread_id=${item.threadId}
          AND source='agent' AND triggered_at=${target.triggeredAt} RETURNING thread_id`;
        if (!removed.length) return yield* stale();
        break;
      }
      case "undo": {
        // The pager's revert endpoint only *records* a completed undo. Never execute
        // inverse text. An uncertain execution must be reconciled before another attempt.
        const id = target.ledgerId;
        const receipt =
          yield* sql`INSERT OR IGNORE INTO focus_undo_receipts(mitigation_id, revision, requested_at, reason)
          VALUES(${id}, ${item.revision}, ${yield* nowIso}, ${reason ?? ""}) RETURNING mitigation_id`;
        if (!receipt.length) return yield* stale();
        const result = yield* runner
          .run({
            command: "gcb-ops",
            args: ["revert", id],
            timeout: "100 seconds",
            env: {
              GCB_INCIDENT_KEY: target.incidentKey,
              GCB_FENCING_TOKEN: target.token,
              GCB_REVIEWED_REV: String(target.evidenceRev),
              GCB_OPERATION_ID: "revert/" + id,
            },
          })
          .pipe(Effect.mapError((error) => unavailable("Undo confirmation", 503, error)));
        if (result.code !== 0 || result.timedOut) return yield* unavailable("Undo confirmation");
        yield* sql`UPDATE focus_undo_receipts SET executed_at=${yield* nowIso} WHERE mitigation_id=${id}`;
        yield* io.pager("ledger/" + id + "/revert", { fencing_token: target.token }).pipe(
          Effect.flatMap(confirmed),
          Effect.mapError(
            (cause) =>
              new FactoryError({
                cause,
                status: 503,
                message: "Undo succeeded but the pager did not confirm the ledger update.",
              }),
          ),
        );
        yield* sql`UPDATE focus_undo_receipts SET confirmed_at=${yield* nowIso} WHERE mitigation_id=${id}`;
        break;
      }
    }
    return { environmentId, threadId: item.threadId };
  });
});
