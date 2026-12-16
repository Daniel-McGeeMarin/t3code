import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AgentTools from "../../../factory/AgentTools.ts";
import { FactoryError } from "../../../factory/ThreadLedger.ts";
import { assertFullAccessNamingLink } from "../../linkOrigin.ts";
import { readCaller } from "../../threadAccess.ts";
import { requireThreadScope } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { FactoryToolkit } from "./tools.ts";

const isFactoryError = Schema.is(FactoryError);
const failure = (cause: unknown) =>
  new OrchestratorMcpFailure({
    code: isFactoryError(cause) && cause.status < 500 ? "invalid_request" : "orchestration_error",
    message: isFactoryError(cause) ? cause.message : "Unable to access Factory data or settings.",
  });
const caller = Effect.fn("Factory.caller")(function* (action: string) {
  const context = yield* readCaller();
  if (action !== "list" && action !== "read")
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
    return {
      t3_factory_lineup: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          return yield* service
            .lineup(yield* caller(input.action), input)
            .pipe(Effect.mapError(failure));
        }),
      ),
      t3_factory_task: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          return yield* service
            .task(yield* caller(input.action), input)
            .pipe(Effect.mapError(failure));
        }),
      ),
    } satisfies McpToolAccess.Handlers<typeof FactoryToolkit.tools>;
  }),
);
