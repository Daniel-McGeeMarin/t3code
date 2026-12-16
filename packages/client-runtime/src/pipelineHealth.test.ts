import {
  EnvironmentId,
  ThreadId,
  type FactoryOpsStrip,
  type PipelineHealth,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  dismissPipelineNotice,
  pipelineChecksDown,
  pipelineWait,
  selectPipelineNotice,
  selectPipelineQueue,
} from "./pipelineHealth.ts";
import type { FocusServer } from "./state/focus.ts";
import type { Task } from "./state/taskGraph.ts";

const studio = EnvironmentId.make("studio");
const lab = EnvironmentId.make("lab");
const fresh = { status: "fresh", asOf: "2026-12-16T14:20:00Z" } as const;
const problem = (key: string, since: string, severity: "warn" | "critical" = "warn") => ({
  key,
  title: key,
  severity,
  summary: "",
  detail: "",
  actionUrl: null,
  since,
});
const health = (
  updatedAt: string,
  items: PipelineHealth["items"],
  stale = false,
): PipelineHealth => ({
  ok: items.length === 0,
  stale,
  degradedCount: items.length,
  updatedAt,
  items,
});
const server = (pipelineHealth?: PipelineHealth, environmentId = studio): FocusServer => {
  const board: FactoryOpsStrip = {
    environmentId,
    updatedAt: fresh.asOf,
    incidents: [],
    needsYou: [],
    activeSlots: { items: [], used: 0, cap: 4 },
    sources: {
      pager: fresh,
      checkin: fresh,
      threads: fresh,
      workflows: fresh,
      handoffs: fresh,
      outgoing: fresh,
    },
    ...(pipelineHealth ? { pipelineHealth } : {}),
  };
  return { environmentId, status: "live", board };
};

describe("pipeline health notice", () => {
  const unreadable = problem("pipeline_health_malformed", "2026-12-16T14:00:00Z");

  it("shows nothing for a healthy, unreported or merely degraded pipeline", () => {
    expect(selectPipelineNotice([server()], {})).toBeNull();
    expect(selectPipelineNotice([server(health("2026-12-16T14:20:00Z", []))], {})).toBeNull();
    expect(selectPipelineNotice([{ ...server(), board: null, status: "offline" }], {})).toBeNull();
    // A problem the checker reports is filed as a Pipeline task. The notice is for a dead checker.
    const degraded = health("2026-12-16T14:20:00Z", [problem("queue", "2026-12-16T14:02:00Z")]);
    expect(pipelineChecksDown(degraded)).toBe(false);
    expect(selectPipelineNotice([server(degraded)], {})).toBeNull();
    expect(pipelineChecksDown({ ...degraded, stale: true })).toBe(true);
    expect(pipelineChecksDown(health("2026-12-16T14:20:00Z", [unreadable]))).toBe(true);
  });

  it("stays hidden through later reports of the same problems and when one clears", () => {
    const queue = problem("queue", "2026-12-16T14:02:00Z");
    const shown = selectPipelineNotice(
      [server(health("2026-12-16T14:02:00Z", [unreadable, queue]))],
      {},
    );
    expect(shown?.health.items).toEqual([unreadable, queue]);
    const hidden = dismissPipelineNotice({}, shown!);
    // The checker writes a new report every run. Nothing about the problems changed.
    expect(
      selectPipelineNotice([server(health("2026-12-16T14:04:00Z", [unreadable, queue]))], hidden),
    ).toBeNull();
    expect(
      selectPipelineNotice([server(health("2026-12-16T14:06:00Z", [unreadable]))], hidden),
    ).toBeNull();
  });

  it("shows again for a new problem, a worse one, a returning one and a silent checker", () => {
    const hidden = dismissPipelineNotice(
      {},
      selectPipelineNotice([server(health("2026-12-16T14:02:00Z", [unreadable]))], {})!,
    );
    const shows = (next: PipelineHealth) =>
      selectPipelineNotice([server(next)], hidden)?.health === next;
    expect(
      shows(
        health("2026-12-16T14:04:00Z", [unreadable, problem("nightly", "2026-12-16T14:04:00Z")]),
      ),
    ).toBe(true);
    expect(shows(health("2026-12-16T14:04:00Z", [{ ...unreadable, severity: "critical" }]))).toBe(
      true,
    );
    expect(
      shows(
        health("2026-12-16T15:00:00Z", [
          problem("pipeline_health_malformed", "2026-12-16T15:00:00Z"),
        ]),
      ),
    ).toBe(true);
    expect(shows(health("2026-12-16T14:02:00Z", [unreadable], true))).toBe(true);
  });

  it("hides a silent checker once, and one server's hide leaves another server's warning", () => {
    const silent = health("2026-12-16T13:00:00Z", [], true);
    const hidden = dismissPipelineNotice({}, selectPipelineNotice([server(silent)], {})!);
    expect(selectPipelineNotice([server(silent)], hidden)).toBeNull();
    expect(selectPipelineNotice([server(silent), server(silent, lab)], hidden)?.environmentId).toBe(
      lab,
    );
  });

  it("keeps each server's hide when another server is hidden after it", () => {
    const queue = problem("queue", "2026-12-16T14:02:00Z");
    const servers = [
      server(health("2026-12-16T14:02:00Z", [queue], true)),
      server(health("2026-12-16T14:02:00Z", [queue], true), lab),
    ];
    const first = selectPipelineNotice(servers, {})!;
    expect(first.environmentId).toBe(studio);
    const afterStudio = dismissPipelineNotice({}, first);
    const second = selectPipelineNotice(servers, afterStudio)!;
    expect(second.environmentId).toBe(lab);
    const afterBoth = dismissPipelineNotice(afterStudio, second);
    expect(afterBoth).toEqual({ studio: first.ids, lab: second.ids });
    expect(selectPipelineNotice(servers, afterBoth)).toBeNull();
    // Hiding the first server again, for a new problem, leaves the second hidden.
    const worse = [
      server(health("2026-12-16T14:04:00Z", [{ ...queue, severity: "critical" as const }], true)),
      servers[1]!,
    ];
    const third = selectPipelineNotice(worse, afterBoth)!;
    expect(third.environmentId).toBe(studio);
    expect(selectPipelineNotice(worse, dismissPipelineNotice(afterBoth, third))).toBeNull();
  });

  it("reads a server id that names an object method as nothing hidden", () => {
    const odd = EnvironmentId.make("constructor");
    const silent = health("2026-12-16T13:00:00Z", [], true);
    expect(selectPipelineNotice([server(silent, odd)], {})?.environmentId).toBe(odd);
  });
});

describe("pipeline tasks waiting on you", () => {
  const stamp = "2026-12-16T14:00:00Z";
  const chat = ThreadId.make("chat");
  const task = (id: string, patch: Partial<Task> = {}): Task => ({
    id,
    title: id,
    domain: "factory",
    priority: "p1",
    effectivePriority: "p1",
    mode: "ship",
    kind: "task",
    triageState: "placed",
    status: "ready",
    description: "",
    icon: null,
    activeSlot: null,
    parentId: null,
    project: "Pipeline",
    acceptance: null,
    starterPrompt: null,
    contextPacket: null,
    reportSummary: null,
    reportRef: null,
    proposedPrereqs: [],
    execution: null,
    threadId: null,
    environmentId: null,
    threadStatus: null,
    updatedAt: stamp,
    revision: 1,
    doneAt: null,
    deadlineAt: null,
    unlocksIds: [],
    unlocksCount: 0,
    blockedBy: [],
    ...patch,
  });
  const working = { threadId: chat, threadStage: "working" } as const;
  const queue = (...nodes: Task[]) => selectPipelineQueue({ nodes, completedNodes: [] });

  it("stays empty while agents ship every open task unattended", () => {
    expect(selectPipelineQueue(null)).toEqual({ waiting: [], autoFixing: 0 });
    expect(
      queue(
        task("fix", working),
        task("blocking-fix", { ...working, priority: "p0", title: "Blocking: replay red" }),
        task("starting", {
          execution: { attemptId: "a", environmentId: null, threadId: null, phase: "starting" },
        }),
        // Not started yet, and nothing urgent: the launcher picks it up.
        task("queued"),
        task("elsewhere", { project: "Core", mode: "probe" }),
        task("personal", { domain: "personal", mode: "probe" }),
        task("shelved", { mode: "probe", triageState: "parked" }),
        task("shipped", { mode: "probe", status: "done" }),
      ),
    ).toEqual({ waiting: [], autoFixing: 3 });
  });

  it("names why each task waits and lists blocking ones first", () => {
    const { waiting, autoFixing } = queue(
      task("manual", { mode: "probe", ...working }),
      task("remake", { mode: "probe", title: "Vitest coverage remake" }),
      task("held", { status: "blocked", ...working }),
      task("plan", { threadId: chat, threadStage: "plan" }),
      task("review", { threadId: chat, threadStage: "review" }),
      task("ask", { ...working, threadStatus: "needs_human" }),
      task("auto", working),
      task("dead", { priority: "p0", threadId: chat, threadStatus: "failed" }),
      task("unlaunched", { title: "Blocking — review PR #151", landmark: "Blocking: PR #151" }),
    );
    expect(waiting.map(({ task, wait, blocking }) => [task.id, wait, blocking])).toEqual([
      ["dead", "stalled", true],
      ["unlaunched", "unassigned", true],
      ["ask", "needs_you", false],
      ["review", "review", false],
      ["plan", "plan", false],
      ["held", "blocked", false],
      ["remake", "unassigned", false],
      ["manual", "manual", false],
    ]);
    expect(autoFixing).toBe(1);
    // The badge already says Blocking, so the name does not repeat it.
    expect(waiting[1]!.title).toBe("PR #151");
    expect(waiting[6]!.title).toBe("Vitest coverage remake");
  });

  it("leaves a task that waits on another open task to that task", () => {
    const gate = task("gate", { priority: "p0", blockedBy: ["first", "old"] });
    expect(pipelineWait(gate)).toBe("unassigned");
    expect(queue(task("first", working), gate).waiting).toEqual([]);
    // A finished blocker no longer holds it, and a chat that asks still does.
    expect(
      selectPipelineQueue({
        nodes: [{ ...gate, blockedBy: ["old"] }],
        completedNodes: [task("old", { status: "done" })],
      }).waiting.map(({ task }) => task.id),
    ).toEqual(["gate"]);
    const asking = { ...gate, threadId: chat, threadStatus: "needs_human" };
    expect(queue(task("first", working), asking).waiting[0]!.wait).toBe("needs_you");
  });
});
