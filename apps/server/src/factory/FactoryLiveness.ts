import { CommandId, ThreadId } from "@t3tools/contracts";
import type * as Effect from "effect/Effect";
import type { API } from "./FactoryClient.ts";
import type { makeLive } from "./FactoryProgress.ts";

export const revocationStop = (threadId: string, leaseId: string) => ({
  type: "thread.stop" as const,
  commandId: CommandId.make("factory:revoke:" + leaseId),
  threadId: ThreadId.make(threadId),
  reason: "Factory revoked this lease.",
});

type Run = Effect.Success<ReturnType<Effect.Success<typeof makeLive>>>;
export const needsStop = (run: Run) =>
  !!run &&
  (!!run.tool ||
    !!run.background_waiting ||
    ["queued", "preparing", "starting", "running", "waiting"].includes(run.status ?? ""));

const providerFailure =
  /(?:(?:^|\D)(?:429|5\d\d|5xx)(?!\d)|quota|rate[ _-]?limit|usage[ _-]?limit|resource_exhausted|too many requests|provider_error|overloaded)/iu;

// Only inspect failures from this run. Assistant prose may quote unrelated errors.
export function facts(run: Run) {
  const failed = ["error", "failed", "interrupted", "cancelled"].includes(run?.status ?? "");
  const message = failed ? (run?.error_message ?? null) : null;
  const code = failed
    ? (run?.error_code ?? message?.match(/(?:^|\D)(429|5\d\d|5xx)(?!\d)/iu)?.[1] ?? null)
    : null;
  const provider = providerFailure.test([code, message].join(" "));
  return {
    run_status: needsStop(run)
      ? "running"
      : provider
        ? "provider_error"
        : !run || failed
          ? "crashed"
          : "idle",
    provider_id: run?.provider_id ?? null,
    model_id: run?.model_id ?? null,
    error_code: code,
    error_message: message,
    last_assistant_snippet: run?.last_assistant_snippet ?? null,
  } satisfies API["HeartbeatV3"];
}
