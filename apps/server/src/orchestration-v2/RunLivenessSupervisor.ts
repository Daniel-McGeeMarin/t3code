import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts/orchestrationV2";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
// Bound each signal independently. A stuck provider must not hide child or OS progress.
const bounded = <A>(effect: Effect.Effect<A>) =>
  effect.pipe(
    Effect.timeout("4500 millis"),
    Effect.catchCause(() => Effect.succeed("unknown" as const)),
  );

export type Phase =
  | "model_wait"
  | "tool_running"
  | "subagent_wait"
  | "human_wait"
  | "post_settle_hold";
const thresholds = {
  model_wait: [8, 15],
  tool_running: [10, 30],
  subagent_wait: [10, 10],
  post_settle_hold: [15, 15],
  human_wait: [Infinity, Infinity],
} as const;
const minute = 60_000;
const interval = 20_000;

export const isHumanWait = (request: OrchestrationV2RuntimeRequest) =>
  request.status === "pending" &&
  request.kind !== "dynamic_tool_call" &&
  request.kind !== "auth_refresh";

type Runtime = ProviderAdapter.ProviderAdapterSessionRuntime;
type Probe<K extends "probeProcess" | "probeTurn" | "probeChildren"> = Effect.Success<
  ReturnType<NonNullable<Runtime[K]>>
>;

export function assessLiveness({
  turn,
  native,
  os,
  child,
  closed,
  retrying,
}: {
  turn: OrchestrationV2ProviderTurn["status"] | null;
  native: Probe<"probeTurn">;
  os: Probe<"probeProcess">;
  child: Probe<"probeChildren">;
  closed: boolean;
  retrying: boolean;
}) {
  if (turn === "completed") return "completed";
  if (turn === "failed" || turn === "interrupted" || turn === "cancelled") return "dead";
  if (native === "completed") return "completed";
  if (native === "dead" || closed) return "dead";
  if (child === "human_wait" || native === "human_wait") return "human_wait";
  if (child === "progress" || native === "progress" || os === "busy") return "progress";
  if (retrying || child === "unknown" || native === "unknown" || os === "unknown")
    return "indeterminate";
  return native === "post_settle_hold" ? "post_settle_hold" : "quiet";
}

export class RunLivenessSupervisor {
  lastSemanticAt: number;
  lastOutputAt: number;
  private lastTick: number;
  private strikes = 0;
  private generation = 0;
  private previousSilence: "quiet" | "post_settle_hold" | "indeterminate" | undefined;
  private held = false;
  private readonly requests = new Set<string>();
  private readonly tools = new Set<string>();
  private readonly children = new Set<string>();
  private hinted = false;
  private readonly snapshots = new Map<string, string>();
  private changed(key: string, status: string, body?: string) {
    // Providers may resend the same running marker with a fresh timestamp.
    const value = status + ":" + (body?.length ?? 0) + ":" + (body?.slice(-128) ?? "");
    if (this.snapshots.get(key) === value) return false;
    this.snapshots.set(key, value);
    return true;
  }
  private readonly interruptOnSilence: boolean;
  constructor(now: number, interruptOnSilence = true) {
    this.interruptOnSilence = interruptOnSilence;
    this.lastSemanticAt = this.lastOutputAt = this.lastTick = now;
  }
  get phase(): Phase {
    if (this.requests.size) return "human_wait";
    if (this.tools.size) return "tool_running";
    if (this.held) return "post_settle_hold";
    return this.children.size ? "subagent_wait" : "model_wait";
  }
  progress(now: number, output = false) {
    if (output) this.lastOutputAt = now;
    else this.lastSemanticAt = now;
    this.strikes = 0;
    this.generation++;
    this.hinted = false;
  }
  observe(event: ProviderAdapter.ProviderAdapterEvent, now: number) {
    switch (event.type) {
      case "command_output.delta":
        if (event.chunk) this.progress(now, true);
        return;
      case "runtime_request.updated": {
        const request = event.runtimeRequest;
        if (!this.changed("request:" + request.id, request.status)) return;
        if (isHumanWait(request)) this.requests.add(request.id);
        else this.requests.delete(request.id);
        break;
      }
      case "turn_item.updated": {
        const item = event.turnItem;
        const output =
          "text" in item
            ? item.text
            : "output" in item && typeof item.output === "string"
              ? item.output
              : undefined;
        if (!this.changed("item:" + item.id, item.status, output)) return;
        const active = isOrchestrationV2WorkActive(item.status);
        if (item.type === "approval_request" || item.type === "user_input_request") {
          if (active) this.requests.add(item.requestId);
          else this.requests.delete(item.requestId);
        } else if (item.type === "command_execution" || item.type === "dynamic_tool") {
          if (active) this.tools.add(item.id);
          else this.tools.delete(item.id);
        }
        this.lastOutputAt = now;
        break;
      }
      case "subagent.updated": {
        const agent = event.subagent;
        if (!this.changed("child:" + agent.id, agent.status, agent.progress)) return;
        if (isOrchestrationV2WorkActive(agent.status)) this.children.add(agent.id);
        else this.children.delete(agent.id);
        break;
      }
      case "message.updated":
        if (
          !this.changed(
            "message:" + event.message.id,
            String(event.message.streaming),
            event.message.text,
          )
        )
          return;
        this.lastOutputAt = now;
        break;
      case "plan.updated": {
        const plan = event.plan;
        // Duration counters on a repeated plan are not a new step.
        const content =
          plan.kind === "proposed_plan"
            ? plan.markdown
            : plan.steps.map((step) => step.id + ":" + step.status + ":" + step.text).join("\n") +
              (plan.explanation ?? "");
        if (!this.changed("plan:" + plan.id, plan.status + ":" + content)) return;
        break;
      }
      case "steer.updated":
        if (!this.changed("steer:" + event.messageId, event.status)) return;
        break;
      case "turn.terminal":
        break;
      default:
        return;
    }
    this.progress(now);
  }
  tick(now: number) {
    const gap = now - this.lastTick;
    this.lastTick = now;
    if (gap > interval * 2 || gap < 0) {
      this.lastOutputAt = Math.min(now, this.lastOutputAt + gap);
      this.lastSemanticAt = Math.min(now, this.lastSemanticAt + gap);
      this.generation++;
      this.strikes = 0;
      return null;
    }
    const quiet = now - Math.max(this.lastSemanticAt, this.lastOutputAt);
    if (quiet < thresholds[this.phase][0] * minute) return null;
    const generation = this.generation;
    return (result: ReturnType<typeof assessLiveness>) => {
      if (generation !== this.generation || this.phase === "human_wait") return "keep" as const;
      if (result === "human_wait" || result === "progress") {
        const hint = result === "progress" && !this.hinted;
        this.progress(now);
        this.hinted = true;
        return hint ? ("hint" as const) : ("keep" as const);
      }
      if (result === "dead" || result === "completed") return result;
      if (result !== "indeterminate") this.held = result === "post_settle_hold";
      const repeated = result === this.previousSilence;
      this.previousSilence = result;
      this.strikes++;
      if (this.strikes < 2 || quiet < thresholds[this.phase][1] * minute) return "keep" as const;
      // An unavailable probe is evidence of uncertainty, never of progress or death.
      if (!this.interruptOnSilence || !repeated || result === "indeterminate")
        return "indeterminate" as const;
      return "interrupt" as const;
    };
  }

  watch(
    session: ProviderAdapter.ProviderAdapterSessionRuntime,
    threadId: ThreadId,
    runId: RunId,
    readTurn: () => OrchestrationV2ProviderTurn | null | undefined,
    report: (reason: string | null) => Effect.Effect<void> = () => Effect.void,
  ) {
    const state = this;
    let warned = false;
    const clear = Effect.suspend(() => {
      if (!warned) return Effect.void;
      warned = false;
      return report(null);
    });
    return Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(interval);
        const now = yield* Clock.currentTimeMillis;
        const decide = state.tick(now);
        if (!decide) {
          if (state.strikes === 0) yield* clear;
          continue;
        }
        const turn = readTurn();
        // A real terminal event already won. Its stream owns finalization.
        if (turn === undefined) {
          yield* clear;
          return yield* Effect.never;
        }
        const [os, native, child] = yield* Effect.all(
          [
            bounded(session.probeProcess?.(threadId) ?? Effect.succeed("unknown" as const)),
            bounded(
              turn && session.probeTurn
                ? session.probeTurn(turn)
                : Effect.succeed("unknown" as const),
            ),
            bounded(
              session.probeChildren?.(
                threadId,
                runId,
                Math.max(state.lastOutputAt, state.lastSemanticAt),
              ) ?? Effect.succeed("quiet" as const),
            ),
          ],
          { concurrency: "unbounded" },
        );
        const latest = readTurn();
        if (latest === undefined || latest?.id !== turn?.id) continue;
        const result = decide(
          assessLiveness({
            os,
            native,
            child,
            turn: latest?.status ?? null,
            closed:
              session.sessionClosed?.() ||
              ["error", "stopped"].includes(session.providerSession.status),
            retrying: !!(latest && session.retryPending?.(latest)),
          }),
        );
        if (result === "indeterminate") {
          if (!warned) {
            warned = true;
            yield* report("Progress is unclear after repeated checks. The run is still open.");
            yield* Effect.logWarning("Run progress is indeterminate", {
              threadId,
              runId,
              phase: state.phase,
              native,
              os,
              child,
            });
          }
          continue;
        }
        if (state.strikes === 0) yield* clear;
        if (result === "hint")
          yield* Effect.logInfo("Run is quiet but background work is progressing", {
            threadId,
            phase: state.phase,
          });
        if (result === "keep" || result === "hint") continue;
        return { turn: latest, result };
      }
    }).pipe(Effect.ensuring(clear));
  }
}
