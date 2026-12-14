import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { invalid, nowIso } from "./ThreadLedger.ts";

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One atomic reservation per command, including concurrent calls and receipt replays.
  const reserve = (threadId: string, key: string) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const now = yield* nowIso;
        const rows =
          yield* sql`INSERT OR IGNORE INTO review_rounds(thread_id,request_key,created_at)
      SELECT ${threadId},${key},${now} WHERE (SELECT count(*) FROM review_rounds WHERE thread_id=${threadId})<2 RETURNING request_key`;
        if (rows.length) return "reserved" as const;
        if (
          (yield* sql`SELECT 1 FROM review_rounds WHERE thread_id=${threadId} AND request_key=${key}`)
            .length
        )
          return "replay" as const;
        yield* sql`INSERT OR IGNORE INTO review_decisions VALUES(${threadId},NULL,${now})`;
        return "exhausted" as const;
      }),
    );
  const release = (threadId: string, key: string) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM review_rounds WHERE thread_id=${threadId} AND request_key=${key}`;
        yield* sql`DELETE FROM review_decisions WHERE thread_id=${threadId} AND choice IS NULL`;
      }),
    );
  const decide = Effect.fn("ReviewBudgetService.decide")(function* (
    threadId: string,
    choice: string,
    openedAt?: string,
  ) {
    if (!["finish", "park"].includes(choice))
      return yield* invalid("Choose finish or park. Review rounds cannot exceed two.");
    const rows = yield* sql`UPDATE review_decisions SET choice=${choice},updated_at=${yield* nowIso}
      WHERE thread_id=${threadId} AND choice IS NULL AND (${openedAt ?? null} IS NULL OR updated_at=${openedAt ?? null}) RETURNING thread_id`;
    if (!rows.length) return yield* invalid("No pending review decision for this thread.");
  });
  return { reserve, release, decide };
});
