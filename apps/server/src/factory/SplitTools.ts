import type { ArtifactAwaitInput, OrchestratorMcpFailure, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as DateTime from "effect/DateTime";
import * as ThreadLedger from "./ThreadLedger.ts";

export type SplitRequest = { title: string; task: string; clientRequestId?: string | undefined };
export type DetourRequest = SplitRequest & Omit<ArtifactAwaitInput, "producerThreadId" | "pinWant">;
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* ThreadLedger.make;
  const split = Effect.fn("SplitTools.split")(function* (
    parentId: string,
    input: SplitRequest | DetourRequest,
    launch: (
      text: string,
    ) => Effect.Effect<{ threadId: ThreadId; link?: string | undefined }, OrchestratorMcpFailure>,
  ) {
    if (!input.title.trim() || !input.task.trim())
      return yield* ThreadLedger.invalid("Provide a title and task.");
    const parent = yield* ledger.workspace(parentId);
    const [row] = yield* sql<{
      depth: number;
    }>`WITH RECURSIVE path(id) AS (VALUES(${parentId}) UNION
      SELECT coalesce(s.parent_id,json_extract(t.payload_json,'$.lineage.parentThreadId')) FROM path
      JOIN orchestration_v2_projection_threads t ON t.thread_id=path.id LEFT JOIN factory_splits s ON s.child_id=t.thread_id)
      SELECT count(id) depth FROM path`;
    const depth = row?.depth ?? 1;
    const detour = "name" in input;
    const relationship = detour ? ("detour" as const) : ("spinoff" as const);
    const breadcrumb = `${detour ? "Detour" : "Spinoff"} from ${parent.title} · Depth ${depth}`;
    if (
      detour &&
      (!(Date.parse(input.deadline) > DateTime.toEpochMillis(yield* DateTime.now)) ||
        !input.name.trim())
    )
      return yield* ThreadLedger.invalid(
        "A detour requires a named delivery and a future deadline.",
      );
    const prompt = detour
      ? `${breadcrumb}\nDelivery · ${input.task}\nPublish the result using t3_artifact_publish with name ${ThreadLedger.encodeJson(input.name)} and fields matching ${ThreadLedger.encodeJson(input.predicate ?? {})}. Deadline ${input.deadline}.`
      : `${breadcrumb}\n${input.task}`;
    const child = yield* launch(prompt);
    const parked = yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`INSERT OR IGNORE INTO factory_splits VALUES(${child.threadId},${parentId},${relationship})`;
        if (!detour) return false;
        return (yield* ledger.register(parentId, {
          ...input,
          producerThreadId: child.threadId,
          pinWant: true,
        })).parked;
      }),
    );
    return {
      ...child,
      relationship,
      depth,
      breadcrumb,
      parked,
      yakShaveCheckRequired: detour && depth >= 3,
      next: parked
        ? "End this turn. The delivery or deadline will wake this thread."
        : "Continue working.",
    };
  });
  return { split, ledger };
});
