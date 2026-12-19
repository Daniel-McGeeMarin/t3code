import {
  graphIndex,
  initialGraphFilter,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import {
  EnvironmentId,
  FactoryGraphAction,
  ThreadId,
  type FactoryTurn,
  type FactoryGraphResponse,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  currentChat,
  factoryRuns,
  needsRunDetail,
  nodeRun,
  runLabel,
  showTaskStatus,
  turnDestination,
} from "./factoryRun";
import { buildFlow } from "./taskGraphFlow";
import { autonomyAction, factoryStats, taskOwner } from "./taskOwnership";

const stamp = "2026-12-14T16:00:00Z";
const environmentId = EnvironmentId.make("machine");
const fresh = { status: "fresh", asOf: stamp } as const;

function task(id: string, patch: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    domain: "factory",
    owner: "dan",
    priority: "p1",
    effectivePriority: "p1",
    mode: "probe",
    kind: "task",
    triageState: "placed",
    status: "ready",
    description: "",
    icon: null,
    activeSlot: null,
    parentId: null,
    project: null,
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
    revision: 7,
    doneAt: null,
    deadlineAt: null,
    unlocksIds: [],
    unlocksCount: 0,
    blockedBy: [],
    ...patch,
  };
}

function graph(nodes: Task[], completedNodes: Task[] = []): FactoryGraphResponse {
  return {
    environmentId,
    updatedAt: stamp,
    primaryOwner: "dan",
    intakeCount: 0,
    activeSlots: { used: 0, cap: 4 },
    sources: {
      threads: fresh,
      checkin: fresh,
      handoffs: fresh,
      pager: fresh,
      outgoing: fresh,
      workflows: fresh,
    },
    nodes,
    completedNodes,
    edges: [],
    leverageRanking: [],
  };
}

function flow(
  data: FactoryGraphResponse,
  owner?: "you" | "auto" | "escalated",
  domainScope: "factory" | "personal" = "factory",
) {
  const built = buildFlow(
    data,
    graphIndex(data),
    { ...initialGraphFilter, allOwners: true, domainScope, owner: owner ?? null },
    Date.parse(stamp),
  );
  return { ...built, ids: [...built.cards.keys()].toSorted() };
}

it("filters the graph to one owner and counts each chip", () => {
  const data = graph(
    [
      task("mine", { autonomy: "human" }),
      task("robot", { autonomy: "auto", mode: "ship" }),
      // An older server sends no autonomy, so the mode decides.
      task("legacy-robot", { mode: "ship" }),
      task("unsorted", { autonomy: "unclassified" }),
      task("parent", { autonomy: "auto" }),
      // A subtask normally nests in its parent, which would hide it from the Escalated chip.
      task("stuck-child", {
        autonomy: "auto",
        parentId: "parent",
        state: "waiting_human",
        humanQuestion: "Continue?",
      }),
      // A raised hand in chat can also escalate a human task.
      task("raised-hand", { autonomy: "human", escalated: true }),
      task("theirs", { autonomy: "human", owner: "ben" }),
      task("errand", { domain: "personal", autonomy: "human" }),
    ],
    // Finished work escalates nothing, whatever its last alert said.
    [task("shipped", { autonomy: "auto", escalated: true, status: "done", doneAt: stamp })],
  );
  const all = flow(data);
  expect(all.ownerCounts).toEqual({ you: 2, auto: 3, escalated: 2 });
  // The teammate's task counts toward All only, and finished work toward nothing.
  expect(all.ownerTotal).toBe(8);
  expect(all.ids).toContain("shipped");
  expect(all.ids).not.toContain("stuck-child");

  expect(flow(data, "you").ids).toEqual(["mine", "unsorted"]);
  expect(flow(data, "auto").ids).toEqual(["legacy-robot", "parent", "robot"]);
  expect(flow(data, "escalated").ids).toEqual(["raised-hand", "stuck-child"]);
  // Personal work has no Owner axis, so a filter left over from the Factory tab hides nothing.
  expect(flow(data, "auto", "personal").ids).toEqual(["errand"]);
});

it("keeps a retained chat out of the task tap and resolves each bookmarked turn on its own machine", () => {
  const remote = EnvironmentId.make("worker");
  const threadId = ThreadId.make("shared-chat");
  const first: FactoryTurn = {
    id: "first",
    taskId: "build",
    turnSeq: 1,
    role: "plan",
    brief: null,
    threadId,
    environmentId: remote,
    threadBookmarkMsgId: "first-message",
    reuseThread: false,
    state: "ended",
    ending: "handoff",
    triggeredBy: null,
    startedAt: stamp,
    endedAt: stamp,
  };
  const second: FactoryTurn = {
    ...first,
    id: "next",
    turnSeq: 2,
    role: "execute",
    reuseThread: true,
    threadBookmarkMsgId: "next-message",
    state: "active",
    ending: null,
    endedAt: null,
  };
  const node = task("build", { threadId, state: "running", turns: [second, first] });
  const indexed = factoryRuns([], graph([node]));
  const ref = { environmentId: remote, threadId };
  expect(indexed.threads.get(scopedThreadKey(ref))?.task.id).toBe(node.id);
  expect(indexed.threads.has(scopedThreadKey({ environmentId, threadId }))).toBe(false);
  expect(currentChat(node, environmentId)).toEqual(ref);
  expect(runLabel(node)).toBe("Turn 2 · execute");
  expect(
    currentChat(
      {
        ...node,
        activeAgent: {
          turnId: second.id,
          role: second.role,
          turnSeq: second.turnSeq,
          environmentId: null,
          threadId: null,
        },
      },
      environmentId,
    ),
  ).toEqual(ref);
  expect(needsRunDetail({ ...node, turnsTotal: 3 })).toBe(true);
  expect(needsRunDetail({ ...node, turnsTotal: 2 })).toBe(false);
  expect(turnDestination(first, environmentId)).toEqual({ ref, bookmark: "first-message" });
  expect(turnDestination(second, environmentId)).toEqual({ ref, bookmark: "next-message" });
  expect(turnDestination({ ...first, threadId: null }, environmentId)).toBeNull();

  for (const state of [
    "waiting_release",
    "sleeping",
    "ready",
    "unstarted",
    "waiting_human",
  ] as const) {
    const run = nodeRun({ ...node, state, waitFor: { target: "prod_live" } })!;
    expect(showTaskStatus(run)).toBe(true);
    expect(currentChat(run, environmentId)).toBeNull();
    if (state === "waiting_release") expect(runLabel(run)).toBe("Shipping → Prod");
  }
  expect(nodeRun(task("personal", { domain: "personal" }))).toBeNull();
  expect(taskOwner(task("theirs", { autonomy: "human" }), true)).toBe("teammate");
});

it("prefers a live task link over a stale replica and retains a previous chat", () => {
  const staleId = EnvironmentId.make("replica");
  const threadId = ThreadId.make("linked");
  const previous = ThreadId.make("previous");
  const page = graph([task("new", { state: "sleeping" }), task("old")]);
  const server = (host: EnvironmentId, status: "live" | "stale", nodeId: string) => ({
    environmentId: host,
    status,
    board: {
      environmentId: host,
      updatedAt: stamp,
      sources: page.sources,
      incidents: [],
      needsYou: [],
      activeSlots: { cap: 3, used: 1, items: [] },
      taskLinks: [threadId, previous].map((id) => ({
        environmentId,
        nodeId,
        domain: "factory" as const,
        threadId: id,
        primary: id === threadId,
        mode: "ship" as const,
        phase: null,
      })),
    },
  });
  const { threads } = factoryRuns(
    [server(staleId, "stale", "old"), server(environmentId, "live", "new")],
    page,
  );
  const entry = threads.get(scopedThreadKey({ environmentId, threadId }));
  expect(entry?.task.id).toBe("new");
  expect(threads.get(scopedThreadKey({ environmentId, threadId: previous }))).toBe(entry);
  expect(entry && runLabel(entry.task)).toBe("Sleeping");
});

it("builds contract-valid autonomy actions", () => {
  const decode = Schema.decodeUnknownSync(FactoryGraphAction);
  const robot = task("robot", { autonomy: "auto", mode: "ship" });

  expect(autonomyAction(environmentId, robot, "auto")).toBeNull();
  const toHuman = autonomyAction(environmentId, robot, "human");
  expect(toHuman).toEqual({
    environmentId,
    taskId: "robot",
    expectedRevision: 7,
    action: "set_autonomy",
    autonomy: "human",
  });
  expect(decode(toHuman)).toEqual(toHuman);
  // An unsorted task counts as a person's until someone says so, so choosing Human still sends.
  // A Check-In revision that is not a number is not sent.
  const unsorted = task("unsorted", { autonomy: "unclassified", revision: "rev-a" });
  expect(autonomyAction(environmentId, unsorted, "human")).toEqual({
    environmentId,
    taskId: "unsorted",
    action: "set_autonomy",
    autonomy: "human",
  });
});

it("reads the Factory strip from its report, or counts the graph without one", () => {
  const data = graph([
    task("running", { autonomy: "auto", threadStatus: "running" }),
    task("queued", { autonomy: "auto" }),
    // Waiting on another task, or not yet placed, is not waiting for a turn.
    task("held", { autonomy: "auto", blockedBy: ["queued"] }),
    task("stuck", { autonomy: "auto", escalated: true }),
    task("mine", { autonomy: "human", threadStatus: "running" }),
  ]);
  expect(factoryStats(data, graphIndex(data))).toMatchObject({
    source: "derived",
    running: 1,
    queued: 1,
    escalated: 1,
    // Nobody checked, so the strip shows no number instead of a zero.
    unlaunchable: null,
    level: "ok",
  });

  const lane = (name: string) => ({ lane: name, active: 1, cap: 2, queued: 0 });
  const reported: FactoryGraphResponse = {
    ...data,
    factoryHealth: {
      connected: true,
      unlaunchableCount: 2,
      runningCount: 3,
      queuedCount: 4,
      escalatedCount: 1,
      shippedCount: 5,
      doomLoopWarnings: 0,
      longAutoWarnings: 0,
      lanes: [lane("hardening"), lane("repair"), lane("product")],
      items: [],
    },
  };
  const stats = factoryStats(reported, graphIndex(reported));
  expect(stats).toMatchObject({ source: "factory", running: 3, unlaunchable: 2 });
  // Work that cannot launch turns the strip red on its own, with no warning item beside it.
  expect(stats.level).toBe("critical");
  expect(stats.lanes.map((l) => l.lane)).toEqual(["repair", "product", "hardening"]);
});
