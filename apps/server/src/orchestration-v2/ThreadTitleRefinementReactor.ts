import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";

export const titleRefinementCommandId = (threadId: ThreadId) =>
  CommandId.make(`server:title-refinement:${threadId}`);

export const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const sql = yield* SqlClient.SqlClient;
  // Initial title generation and completion can arrive in either order. Recheck both on restart.
  const refine = Effect.fn("ThreadTitleRefinementReactor.refine")(
    function* (id: ThreadId | undefined) {
      const pending = yield* sql<{ thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads t
      WHERE ${id === undefined ? sql`1` : sql`thread_id=${id}`}
      AND deleted_at IS NULL AND archived_at IS NULL
      AND json_extract(payload_json,'$.needsRefinement')=1
      AND json_extract(payload_json,'$.titleRenamed') IS NOT 1
      AND json_extract(payload_json,'$.titleRegeneration') IS NULL
      AND EXISTS(SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id AND r.ordinal=1 AND r.status='completed')`;
      for (const row of pending) {
        const threadId = ThreadId.make(row.thread_id);
        yield* engine.dispatch({
          type: "thread.metadata.update",
          threadId,
          commandId: titleRefinementCommandId(threadId),
          regenerateTitle: true,
        });
      }
    },
    (effect, _id) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Thread title refinement failed", { cause }),
        ),
      ),
  );
  const start = Effect.fn("ThreadTitleRefinementReactor.start")(function* () {
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) =>
        (event.type === "run.updated" &&
          event.payload.ordinal === 1 &&
          event.payload.status === "completed") ||
        ((event.type === "thread.metadata-updated" || event.type === "thread.created") &&
          event.payload.needsRefinement === true)
          ? refine(event.threadId)
          : Effect.void,
      ),
    );
    yield* forkParked(refine(undefined));
  });
  return { start, refine };
});
export const layer = Layer.effectDiscard(make.pipe(Effect.flatMap((service) => service.start())));
