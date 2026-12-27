import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import { isContentRefusal } from "../provider/ContentRefusal.ts";
import type { API } from "./FactoryClient.ts";
import type { makeLive } from "./FactoryProgress.ts";

export const revocationStop = (threadId: string, leaseId: string) => ({
  type: "thread.stop" as const,
  commandId: CommandId.make("factory:revoke:" + leaseId),
  threadId: ThreadId.make(threadId),
  reason: "Factory revoked this lease.",
});

export type Run = Effect.Success<ReturnType<Effect.Success<typeof makeLive>>>;
export const needsStop = (run: Run) =>
  !!run &&
  (!!run.tool ||
    !!run.background_waiting ||
    ["queued", "preparing", "starting", "running", "waiting"].includes(run.status ?? ""));

const providerFailure =
  /(?:(?:^|\D)(?:429|5\d\d|5xx)(?!\d)|quota|rate[ _-]?limit|usage[ _-]?limit|resource_exhausted|too many requests|provider_error|transport_error|requested_speed_unavailable|event stream closed unexpectedly|overloaded)/iu;

// Only inspect failures from this run. Assistant prose may quote unrelated errors.
export function facts(
  run: Run,
  retry?: { attempt: number; nextAt: number; report: boolean } | null,
  exhausted = !!run?.run_id && run.exhausted_run_id === run.run_id,
) {
  const failed = ["error", "failed", "interrupted", "cancelled"].includes(run?.status ?? "");
  const message = failed ? (run?.error_message ?? null) : null;
  const reported = failed
    ? (run?.error_code ?? message?.match(/(?:^|\D)(429|5\d\d|5xx)(?!\d)/iu)?.[1] ?? null)
    : null;
  const refused = failed && isContentRefusal(run?.failure_class, reported, message);
  // Factory reads only the code and message, so one of them must say this was a refusal.
  const code = refused && !isContentRefusal(message) ? "content_refusal" : reported;
  const provider =
    refused || (failed && providerFailure.test([run?.failure_class, code, message].join(" ")));
  const id =
    run?.provider_id && run.model_id
      ? run.provider_id + ":" + run.model_id
      : (run?.provider_id ?? null);
  const report = exhausted || retry?.report;

  return {
    ...(retry
      ? {
          retry_attempt: retry.attempt,
          retry_next_at: DateTime.formatIso(DateTime.makeUnsafe(retry.nextAt)),
        }
      : {}),
    ...(exhausted ? { all_fallbacks_exhausted: true } : {}),
    ...(report ? { failed_provider_id: id, failed_model_id: run?.model_id ?? null } : {}),
    ...(failed && run?.reset_at ? { reset_at: run.reset_at } : {}),
    run_status: retry
      ? "retrying"
      : exhausted
        ? "provider_error"
        : needsStop(run)
          ? "running"
          : provider
            ? "provider_error"
            : !run || failed
              ? "crashed"
              : "idle",
    provider_id: id,
    model_id: run?.model_id ?? null,
    error_code: code,
    error_message: message,
    last_assistant_snippet: run?.last_assistant_snippet ?? null,
  } satisfies API["HeartbeatV3"];
}
