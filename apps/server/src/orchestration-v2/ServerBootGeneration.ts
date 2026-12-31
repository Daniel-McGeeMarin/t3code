import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * What a runtime without `layer` reads, such as the CLI or a test. It cannot tell its own work
 * from an earlier process's, so nothing it stamps counts as live. `layer` never returns it.
 */
export const UNTRACKED_BOOT_GENERATION = 1;

/**
 * Identifies this server process in rows that name process-bound work. A command, provider
 * callback or background job dies with its process, so a lower stamp marks it dead.
 */
export class ServerBootGeneration extends Context.Reference<number>(
  "t3/orchestration-v2/ServerBootGeneration",
  { defaultValue: () => UNTRACKED_BOOT_GENERATION },
) {}

/** Provide it wherever the database is: a layer built without it silently reads the default. */
export const layer = Layer.effect(
  ServerBootGeneration,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ readonly generation: number }>`
      INSERT INTO server_boot_generations (id, generation)
      VALUES (1, ${UNTRACKED_BOOT_GENERATION + 1})
      ON CONFLICT(id) DO UPDATE SET generation = generation + 1
      RETURNING generation`;
    return row!.generation;
  }).pipe(Effect.orDie),
);
