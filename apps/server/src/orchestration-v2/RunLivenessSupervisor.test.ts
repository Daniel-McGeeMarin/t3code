import { describe, it, expect } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts";
import type { ProviderAdapterV2Event } from "@t3tools/provider-core/server/ProviderAdapter";
import { RunLivenessSupervisor } from "./RunLivenessSupervisor.ts";
import { terminalTurnAfterFailure } from "./RunExecutionService.ts";

describe("RunLivenessSupervisor", () => {
  it("distinguishes changed child progress from repeated markers and internal tool requests", () => {
    const watch = new RunLivenessSupervisor(0);
    const event = (e: unknown, t: number) => watch.observe(e as ProviderAdapterV2Event, t);
    event(
      {
        type: "runtime_request.updated",
        runtimeRequest: { id: "tool", kind: "dynamic_tool_call", status: "pending" },
      },
      0,
    );
    const child = (progress: string, t: number) =>
      event(
        {
          type: "subagent.updated",
          subagent: { id: "child", status: "running", progress },
        },
        t,
      );
    child("started", 10);
    expect(watch.phase).toBe("subagent_wait");
    child("step two", 100);
    child("step two", 200);
    expect(watch.lastSemanticAt).toBe(100);
  });
  it("requires repeated silence through the hard deadline and discards stale probes", () => {
    const watch = new RunLivenessSupervisor(0);
    for (let t = 20_000; t < 900_000; t += 20_000)
      expect(watch.tick(t)?.("quiet") ?? "keep").toBe("keep");
    expect(watch.tick(900_000)?.("quiet")).toBe("interrupt");
    const stale = watch.tick(920_000)!;
    watch.progress(920_001, true);
    expect(stale("dead")).toBe("keep");
    expect(watch.tick(23 * 3600_000)).toBeNull();
  });
  it("keeps streaming commands, quiet remote builds, and human waits alive", () => {
    const watch = new RunLivenessSupervisor(0);
    const event = (e: unknown, t: number) => watch.observe(e as ProviderAdapterV2Event, t);
    event(
      {
        type: "turn_item.updated",
        turnItem: { type: "command_execution", status: "running", id: "c" },
      },
      0,
    );
    expect(watch.phase).toBe("tool_running");
    for (let t = 10000; t <= 23 * 3600_000; t += 10000) {
      event({ type: "command_output.delta", chunk: "." }, t);
      expect(watch.tick(t)).toBeNull();
    }
    const now = watch.lastOutputAt;
    for (let t = 20000; t <= 3600_000; t += 20000)
      expect(watch.tick(now + t)?.("progress")).not.toBe("interrupt");
    event(
      { type: "runtime_request.updated", runtimeRequest: { status: "pending", id: "ask" } },
      now + 3600_000,
    );
    expect(watch.phase).toBe("human_wait");
    for (let t = 3600_000; t < 7200_000; t += 20000) expect(watch.tick(now + t)).toBeNull();
  });
  it("does not leave a failed run's provider turn running if the runtime was lost", () => {
    const turn = { status: "running" } as OrchestrationV2ProviderTurn;
    const now = DateTime.makeUnsafe(0);
    expect(terminalTurnAfterFailure(turn, now, false, true)).toEqual({
      status: "failed",
      completedAt: now,
    });
    expect(terminalTurnAfterFailure(turn, now, true, true)?.status).toBe("interrupted");
    expect(terminalTurnAfterFailure(turn, now, false, false)).toBeNull();
    const terminal = { ...turn, status: "completed" as const, completedAt: now };
    expect(terminalTurnAfterFailure(terminal, now, false, true)).toBe(terminal);
  });
});
