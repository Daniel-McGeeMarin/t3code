import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { nowIso } from "./ThreadLedger.ts";

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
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
        return "exhausted" as const;
      }),
    );
  const release = (threadId: string, key: string) =>
    sql`DELETE FROM review_rounds WHERE thread_id=${threadId} AND request_key=${key} AND active=1`;
  return { reserve, release };
});
