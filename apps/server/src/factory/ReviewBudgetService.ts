import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { FactoryError, invalid, nowIso } from "./ThreadLedger.ts";

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One atomic reservation per command, including concurrent calls and receipt replays.
  const reserve = (threadId: string, key: string) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const now = yield* nowIso;
        const rows =
          yield* sql`INSERT OR IGNORE INTO review_rounds(thread_id,request_key,created_at)
      SELECT ${threadId},${key},${now} WHERE (SELECT count(*) FROM review_rounds WHERE thread_id=${threadId})
        < 2 + coalesce((SELECT bonus_rounds FROM review_decisions WHERE thread_id=${threadId}),0)
      RETURNING request_key`;
        if (rows.length) return "reserved" as const;
        if (
          (yield* sql`SELECT 1 FROM review_rounds WHERE thread_id=${threadId} AND request_key=${key}`)
            .length
        )
          return "replay" as const;
        yield* sql`INSERT INTO review_decisions(thread_id,choice,updated_at) VALUES(${threadId},NULL,${now})
          ON CONFLICT(thread_id) DO UPDATE SET choice=NULL,updated_at=excluded.updated_at
          WHERE choice='allow_one' `;
        return "exhausted" as const;
      }),
    );
  const release = (threadId: string, key: string) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const released =
          yield* sql`DELETE FROM review_rounds WHERE thread_id=${threadId} AND request_key=${key} RETURNING request_key`;
        if (!released.length) return;
        yield* sql`UPDATE review_decisions SET choice='allow_one' WHERE thread_id=${threadId} AND choice IS NULL AND bonus_rounds>0`;
        yield* sql`DELETE FROM review_decisions WHERE thread_id=${threadId} AND choice IS NULL`;
      }),
    );
  const decide = Effect.fn("ReviewBudgetService.decide")(function* (
    threadId: string,
    choice: string,
    openedAt: string,
    bonusRounds: number,
    apply: Effect.Effect<void, FactoryError>,
  ) {
    if (!["finish", "continue", "park", "allow_one"].includes(choice))
      return yield* invalid("Invalid review decision.");
    const now = yield* nowIso;
    // Claim exactly one choice before dispatch. Orchestration owns its own SQLite
    // transaction, so never hold the reservation transaction across a dispatch.
    const rows = yield* sql`UPDATE review_decisions SET choice=${choice},updated_at=${now},
      bonus_rounds=bonus_rounds+${choice === "allow_one" ? 1 : 0}
      WHERE thread_id=${threadId} AND choice IS NULL AND updated_at=${openedAt}
        AND bonus_rounds=${bonusRounds} RETURNING thread_id`;
    if (!rows.length)
      return yield* new FactoryError({ status: 409, message: "This review decision has changed." });
    yield* apply.pipe(
      Effect.onError(() =>
        sql`UPDATE review_decisions SET choice=NULL, updated_at=${openedAt}
      WHERE thread_id=${threadId} AND choice=${choice} AND updated_at=${now}`.pipe(Effect.orDie),
      ),
    );
  }, Effect.uninterruptible);
  return { reserve, release, decide };
});
