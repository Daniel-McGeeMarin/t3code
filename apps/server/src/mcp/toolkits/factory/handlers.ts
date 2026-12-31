import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AgentTools from "../../../factory/AgentTools.ts";
import { isReviewEnding } from "../../../factory/FactoryAuthority.ts";
import { FactoryError } from "../../../factory/ThreadLedger.ts";
import { assertFullAccessNamingLink, fencingLinkOrigin } from "../../linkOrigin.ts";
import { readCaller } from "../../threadAccess.ts";
import { requireThreadScope } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { FactoryToolkit } from "./tools.ts";

const isFactoryError = Schema.is(FactoryError);
const failureCode = (cause: unknown) => {
  if (!isFactoryError(cause) || cause.status >= 500) return "orchestration_error" as const;
  if (cause.status === 403) return "capability_denied" as const;
  if (cause.status === 404) return "task_not_found" as const;
  return "invalid_request" as const;
};
const failure = (cause: unknown) =>
  new OrchestratorMcpFailure({
    code: failureCode(cause),
    message: isFactoryError(cause) ? cause.message : "Unable to access Factory data or settings.",
  });
const caller = Effect.fn("Factory.caller")(function* (action: string) {
  const context = yield* readCaller();
  // Reviews started before they ran with full access can still report. FactoryAuthority verifies
  // the caller's own review lease.
  const review =
    action === "review" &&
    context.limits.runtimeMode === "approval-required" &&
    context.limits.interactionMode === "default" &&
    !fencingLinkOrigin(context);
  if (action !== "list" && action !== "read" && !review)
    yield* assertFullAccessNamingLink(
      context,
      "Factory changes require a full-access thread in default mode.",
      "change the Factory roster or tasks",
    );
  return (yield* requireThreadScope(context.scope, "Factory")).thread.threadId;
});

export const layer = McpToolAccess.toLayer(
  FactoryToolkit,
  Effect.gen(function* () {
    const service = yield* AgentTools.make;
    const editTask = McpToolAccess.actsAsCaller((input: typeof AgentTools.TaskEditInput.Type) =>
      Effect.gen(function* () {
        const id = yield* caller("write");
        return yield* service.editTask(id, input).pipe(Effect.mapError(failure));
      }),
    );
    return {
      t3_factory_agents: McpToolAccess.actsAsCaller((input) =>
        caller("read").pipe(Effect.andThen(service.agents(input).pipe(Effect.mapError(failure)))),
      ),
      t3_factory_turn_end: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const id = yield* caller(isReviewEnding(input.ending) ? "review" : "write");
          return yield* service.endTurn(id, input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_task_list: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          yield* caller("read");
          return yield* service.listTasks(input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_digest: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          yield* caller("read");
          return yield* service.digest(input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_task_inspect: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          yield* caller("read");
          return yield* service.inspectTask(input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_task_update: editTask,
      t3_factory_task_edit: editTask,
      t3_factory_reparent_dependencies: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const id = yield* caller("write");
          return yield* service.reparentDependencies(id, input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_merge_tasks: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const id = yield* caller("write");
          return yield* service.mergeTasks(id, input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_task_wake: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const id = yield* caller("write");
          return yield* service.wakeTask(id, input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_task_reply: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const id = yield* caller("write");
          return yield* service.replyTask(id, input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_task_intervene: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const id = yield* caller("write");
          return yield* service.interveneTask(id, input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_task_create: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const id = yield* caller("write");
          return yield* service.createTask(id, input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_alarm: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const id = yield* caller("write");
          return yield* service.alarm(id, input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_founder_override: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const id = yield* caller("write");
          return yield* service.founderOverride(id, input).pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_lineup: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const id = yield* caller(input.action);
          return yield* service.lineup(id, input).pipe(Effect.mapError(failure));
        }),
      ),
    } satisfies McpToolAccess.Handlers<typeof FactoryToolkit.tools>;
  }),
);
