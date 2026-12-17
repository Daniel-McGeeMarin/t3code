import {
  graphIndex,
  initialGraphFilter,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import {
  EnvironmentId,
  FactoryGraphAction,
  type FactoryGate,
  type FactoryGraphResponse,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { buildFlow } from "./taskGraphFlow";
import {
  autonomyAction,
  factoryStats,
  gateAction,
  gateOptionLabel,
  gateQuestion,
  taskOwner,
} from "./taskOwnership";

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

const andon: FactoryGate = {
  kind: "andon",
  question: "The migration fails on prod data. Roll back or patch forward?",
  raisedAt: stamp,
  options: [
    { id: "patch_forward", label: "patch_forward", effect: "resume", recommended: true },
    { id: "park", label: "park", effect: "park" },
  ],
};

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
      task("stuck-child", { autonomy: "auto", parentId: "parent", escalated: true, gate: andon }),
      // A raised hand in chat escalates a human task with no gate.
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

it("marks an escalated card with its gate question", () => {
  const data = graph([
    task("stuck", { autonomy: "auto", mode: "ship", escalated: true, gate: andon }),
    task("planned", { autonomy: "human", gate: { ...andon, kind: "plan_approval" } }),
  ]);
  const { cards } = flow(data);
  const stuck = cards.get("stuck")!;
  expect(stuck.ownership).toBe("escalated");
  expect(stuck.phase).toBe("blocked");
  expect(gateQuestion(stuck.task)).toBe(andon.question);
  // A planned gate asks its question without taking the task from its owner.
  expect(cards.get("planned")!.ownership).toBe("you");
  expect(taskOwner(task("theirs", { autonomy: "human" }), true)).toBe("teammate");
  expect(gateOptionLabel(andon.options[0]!)).toBe("Patch forward");
});

it("builds contract-valid autonomy and gate actions", () => {
  const decode = Schema.decodeUnknownSync(FactoryGraphAction);
  const robot = task("robot", { autonomy: "auto", mode: "ship", gate: andon });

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

  const resolve = gateAction(environmentId, robot, "patch_forward");
  expect(resolve).toEqual({
    environmentId,
    taskId: "robot",
    expectedRevision: 7,
    action: "resolve_gate",
    optionId: "patch_forward",
  });
  expect(decode(resolve)).toEqual(resolve);
  expect(gateAction(environmentId, robot, "park", "  wait for the DBA  ")).toMatchObject({
    optionId: "park",
    note: "wait for the DBA",
  });
  // A stale tap on an option the open gate no longer offers sends nothing.
  expect(gateAction(environmentId, robot, "approve")).toBeNull();
  expect(gateAction(environmentId, task("calm"), "park")).toBeNull();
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
