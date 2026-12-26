import { describe, it, expect } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import { assessLiveness, RunLivenessSupervisor } from "./RunLivenessSupervisor.ts";
import { terminalTurnAfterFailure } from "./RunExecutionService.ts";

describe("RunLivenessSupervisor", () => {
  it("keeps human-led runs alive through 40 hours of quiet probes", () => {
    const watch = new RunLivenessSupervisor(0, false);
    for (let now = 20000; now <= 40 * 3600000; now += 20000) {
      expect(watch.tick(now)?.("quiet")).not.toBe("interrupt");
    }
    expect(watch.tick(40 * 3600000 + 20000)?.("dead")).toBe("dead");
  });
  it("honors terminal provider evidence over a busy process or background children", () => {
    const signals = {
      turn: "running",
      native: "active",
      os: "busy",
      child: "progress",
      closed: false,
      retrying: false,
    } as const;
    expect(assessLiveness({ ...signals, native: "completed" })).toBe("completed");
    expect(assessLiveness({ ...signals, turn: "failed" })).toBe("dead");
    expect(assessLiveness({ ...signals, native: "dead" })).toBe("dead");
    expect(assessLiveness({ ...signals, closed: true })).toBe("dead");
    expect(assessLiveness({ ...signals, child: "human_wait" })).toBe("human_wait");
    expect(assessLiveness({ ...signals, native: "unknown", child: "quiet", os: "quiet" })).toBe(
      "indeterminate",
    );
    expect(assessLiveness({ ...signals, child: "quiet", os: "quiet", retrying: true })).toBe(
      "indeterminate",
    );
    expect(
      assessLiveness({ ...signals, native: "unknown", child: "progress", os: "unknown" }),
    ).toBe("progress");
  });
  it("escalates uncertainty and requires repeated agreement before interrupting", () => {
    const watch = new RunLivenessSupervisor(0);
    for (let now = 20_000; now < 900_000; now += 20_000) {
      expect(watch.tick(now)?.("indeterminate") ?? "keep").toBe("keep");
    }
    expect(watch.tick(900_000)?.("indeterminate")).toBe("indeterminate");
    expect(watch.tick(920_000)?.("quiet")).toBe("indeterminate");
    expect(watch.tick(940_000)?.("indeterminate")).toBe("indeterminate");
    expect(watch.tick(960_000)?.("quiet")).toBe("indeterminate");
    expect(watch.tick(980_000)?.("quiet")).toBe("interrupt");
    watch.progress(980_001);
    expect(watch.tick(1_000_000)).toBeNull();
  });
  it("distinguishes changed child progress from repeated markers and internal tool requests", () => {
    const watch = new RunLivenessSupervisor(0);
    const event = (e: unknown, t: number) => watch.observe(e as ProviderAdapterEvent, t);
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
  it("ignores replayed results, duration ticks and unchanged steer receipts", () => {
    const watch = new RunLivenessSupervisor(0);
    const event = (e: unknown, t: number) => watch.observe(e as ProviderAdapterEvent, t);
    const emit = (at: number, status = "pending") => {
      event(
        {
          type: "turn_item.updated",
          turnItem: {
            type: "command_execution",
            id: "result",
            status: "completed",
            output: "done",
          },
        },
        at,
      );
      event(
        {
          type: "plan.updated",
          plan: {
            kind: "todo_list",
            id: "plan",
            status: "active",
            steps: [
              { id: "check", text: "Check", status, durationMs: at },
              { id: "then", text: "Next".repeat(64), status: "pending" },
            ],
          },
        },
        at,
      );
      event({ type: "steer.updated", messageId: "receipt", status: "pending" }, at);
    };
    emit(1000);
    emit(2000);
    expect(watch.lastSemanticAt).toBe(1000);
    expect(watch.lastOutputAt).toBe(1000);
    emit(3000, "running");
    expect(watch.lastSemanticAt).toBe(3000);
    expect(watch.lastOutputAt).toBe(1000);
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
    const event = (e: unknown, t: number) => watch.observe(e as ProviderAdapterEvent, t);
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
