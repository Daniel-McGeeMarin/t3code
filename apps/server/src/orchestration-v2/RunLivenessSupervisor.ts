import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts";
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

export class RunLivenessSupervisor {
  lastSemanticAt: number;
  lastOutputAt: number;
  private lastTick: number;
  private strikes = 0;
  private generation = 0;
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
  constructor(now: number) {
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
  observe(event: ProviderAdapter.ProviderAdapterV2Event, now: number) {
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
        const active = isOrchestrationV2WorkActive(item.status);
        if (item.type === "approval_request" || item.type === "user_input_request") {
          if (active) this.requests.add(item.requestId);
          else this.requests.delete(item.requestId);
        } else if (item.type === "command_execution" || item.type === "dynamic_tool") {
          if (active) this.tools.add(item.id);
          else this.tools.delete(item.id);
        }
        const output =
          "text" in item
            ? item.text
            : "output" in item && typeof item.output === "string"
              ? item.output
              : undefined;
        if ((active || this.snapshots.has(item.id)) && !this.changed(item.id, item.status, output))
          return;
        this.progress(now, true);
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
        if (!this.changed(event.message.id, String(event.message.streaming), event.message.text))
          return;
        this.progress(now, true);
        break;
      case "plan.updated":
      case "steer.updated":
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
    return (
      result:
        | "dead"
        | "completed"
        | "quiet"
        | "progress"
        | "unknown"
        | "human_wait"
        | "post_settle_hold",
    ) => {
      if (generation !== this.generation || this.phase === "human_wait") return "keep" as const;
      if (result === "human_wait" || result === "progress") {
        const hint = result === "progress" && !this.hinted;
        this.progress(now);
        this.hinted = true;
        return hint ? ("hint" as const) : ("keep" as const);
      }
      if (result === "unknown") {
        this.strikes = 0;
        return "keep" as const;
      }
      if (result === "dead" || result === "completed") return result;
      this.held = result === "post_settle_hold";
      this.strikes++;
      return this.strikes >= 2 && quiet >= thresholds[this.phase][1] * minute
        ? ("interrupt" as const)
        : ("keep" as const);
    };
  }

  watch(
    session: ProviderAdapter.ProviderAdapterV2SessionRuntime,
    threadId: ThreadId,
    runId: RunId,
    readTurn: () => OrchestrationV2ProviderTurn | null | undefined,
  ) {
    const state = this;
    return Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(interval);
        const now = yield* Clock.currentTimeMillis;
        const decide = state.tick(now);
        if (!decide) continue;
        const turn = readTurn();
        if (turn === undefined) continue;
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
        const result = decide(
          child === "human_wait" || native === "human_wait"
            ? "human_wait"
            : os === "busy" || child === "progress" || native === "progress"
              ? "progress"
              : native === "completed" || turn?.status === "completed"
                ? "completed"
                : native === "dead" ||
                    session.sessionClosed?.() ||
                    ["error", "stopped"].includes(session.providerSession.status)
                  ? "dead"
                  : child === "unknown" ||
                      (turn && session.retryPending?.(turn)) ||
                      (state.phase === "tool_running" && os === "unknown")
                    ? "unknown"
                    : native === "post_settle_hold"
                      ? native
                      : "quiet",
        );
        if (result === "hint")
          yield* Effect.logInfo("Run is quiet but background work is progressing", {
            threadId,
            phase: state.phase,
          });
        if (result === "keep" || result === "hint") continue;
        if (readTurn() !== turn) continue;
        return { turn, result };
      }
    });
  }
}
