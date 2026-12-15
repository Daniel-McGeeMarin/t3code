import type { FactoryOpsAction } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadStages from "./ThreadStages.ts";
import { digest } from "./BoardProjection.ts";
import { FactoryError, invalid, nowIso } from "./ThreadLedger.ts";

export const reviewChoices = [
  { id: "finish", label: "Ship & settle", recommended: true, requireReason: false },
  { id: "work", label: "Send to work", recommended: false, requireReason: false },
  { id: "continue", label: "Replan", recommended: false, requireReason: false },
  { id: "park", label: "Park", recommended: false, requireReason: false },
];

const newCycleChoices = ["work", "continue"];

export function startsReviewCycle(choice: string | null) {
  return choice !== null && newCycleChoices.includes(choice);
}

export type ReviewTarget =
  | { type: "review"; token: string; retry?: boolean }
  | { type: "review" | "work"; runId: string | null; updatedAt: string; stageRevision: string };

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const stages = yield* ThreadStages.make;
  const reserve = (threadId: string, key: string) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const now = yield* nowIso;
        const rows =
          yield* sql`INSERT OR IGNORE INTO review_rounds(thread_id,request_key,created_at)
      SELECT ${threadId},${key},${now} WHERE (SELECT count(*) FROM review_rounds WHERE thread_id=${threadId} AND active=1) < 2
      RETURNING request_key`;
        if (rows.length) return "reserved" as const;
        if (
          (yield* sql`SELECT 1 FROM review_rounds WHERE thread_id=${threadId} AND request_key=${key}`)
            .length
        )
          return "replay" as const;
        yield* sql`INSERT INTO review_decisions(thread_id,choice,updated_at,token) VALUES(${threadId},NULL,${now},hex(randomblob(16)))
          ON CONFLICT(thread_id) DO UPDATE SET choice=NULL,updated_at=excluded.updated_at,token=excluded.token WHERE choice IN ${sql.in(newCycleChoices)}`;
        return "exhausted" as const;
      }),
    );
  const release = (threadId: string, key: string) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const released =
          yield* sql`DELETE FROM review_rounds WHERE thread_id=${threadId} AND request_key=${key} AND active=1 RETURNING request_key`;
        if (released.length)
          yield* sql`DELETE FROM review_decisions WHERE thread_id=${threadId} AND choice IS NULL`;
      }),
    );
  const decide = Effect.fn("ReviewBudgetService.decide")(function* (
    { threadId, optionId: choice, note }: Pick<FactoryOpsAction, "threadId" | "optionId" | "note">,
    target: ReviewTarget,
    commandId: string,
    apply: (note: string | undefined) => Effect.Effect<void, FactoryError>,
  ) {
    if (target.type === "work" ? choice !== "work" : !reviewChoices.some((o) => o.id === choice))
      return yield* invalid("Invalid review decision.");
    const now = yield* nowIso;
    // The claim is also the closeout message ID. A completed but unsettled
    // closeout may be answered again, always against a new revision.
    // Orchestration owns its own transaction, so claim before dispatch.
    const { claimed, before, stage } = yield* sql.withTransaction(
      Effect.gen(function* () {
        const before = yield* stages.current(threadId);
        if ("stageRevision" in target && digest(before) !== target.stageRevision)
          return yield* ThreadStages.changed();
        const [claimed] =
          "token" in target
            ? yield* sql<{
                token: string;
              }>`UPDATE review_decisions SET choice=${choice},updated_at=${now},token=${commandId}
          WHERE thread_id=${threadId} AND choice IS ${target.retry ? "finish" : null} AND token=${target.token} RETURNING token`
            : target.type === "work"
              ? yield* sql<{
                  token: string;
                }>`SELECT ${commandId} token FROM orchestration_v2_projection_threads
          WHERE thread_id=${threadId} AND updated_at=${target.updatedAt}
          AND (SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=${threadId} ORDER BY ordinal DESC LIMIT 1) IS ${target.runId}
          AND NOT EXISTS (SELECT 1 FROM review_decisions WHERE thread_id=${threadId}
            AND (choice IS NULL OR choice NOT IN ${sql.in(newCycleChoices)}))`
              : yield* sql<{
                  token: string;
                }>`INSERT OR IGNORE INTO review_decisions(thread_id,choice,updated_at,token)
          SELECT ${threadId},${choice},${now},${commandId}
          WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${threadId} AND updated_at=${target.updatedAt})
          AND (SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=${threadId} ORDER BY ordinal DESC LIMIT 1) IS ${target.runId}
          RETURNING token`;
        if (!claimed)
          return yield* new FactoryError({
            status: 409,
            message: "This review decision has changed.",
          });
        // Park snoozes the decision and keeps its packet intact for wake-up.
        const stage =
          choice === "park"
            ? undefined
            : yield* stages.write(
                threadId,
                {
                  stage: choice === "finish" ? "shipping" : choice === "work" ? "working" : "plan",
                },
                "runId" in target ? target.runId : (before?.runId ?? null),
              );
        return { claimed, before, stage };
      }),
    );
    const restore =
      "token" in target
        ? sql`UPDATE review_decisions SET choice=${target.retry ? "finish" : null},token=${target.token} WHERE thread_id=${threadId} AND token=${claimed.token}`
        : sql`DELETE FROM review_decisions WHERE thread_id=${threadId} AND token=${claimed.token}`;
    yield* apply(choice === "park" ? undefined : note?.trim() || undefined).pipe(
      Effect.onError(() =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* restore;
              if (stage) yield* stages.restore(stage, before);
            }),
          )
          .pipe(Effect.orDie),
      ),
    );
    if (target.type === "review" && startsReviewCycle(choice))
      yield* sql`UPDATE review_rounds SET active=0 WHERE thread_id=${threadId} AND active=1 AND EXISTS (
        SELECT 1 FROM review_decisions WHERE thread_id=${threadId} AND token=${claimed.token})`;
    if (choice === "park") {
      if ("token" in target)
        yield* sql`UPDATE review_decisions SET choice=NULL WHERE thread_id=${threadId} AND token=${claimed.token}`;
      else yield* restore;
    }
  }, Effect.uninterruptible);
  return { reserve, release, decide };
});
