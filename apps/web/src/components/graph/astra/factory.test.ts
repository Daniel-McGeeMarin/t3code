import { graphIndex, type Task } from "@t3tools/client-runtime/state/task-graph";
import { EnvironmentId, type FactoryGraphResponse, type FactoryHealth } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  autonomyAction,
  autonomyOf,
  factoryStats,
  gateAction,
  matchesBoard,
  optionName,
  ownership,
} from "./factory";
import { buildFlow, type AstraFilter } from "./flow";

const stamp = "2026-12-14T16:00:00Z";
const environmentId = EnvironmentId.make("machine");
const fresh = { status: "fresh", asOf: stamp } as const;

function task(id: string, patch: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    domain: "factory",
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

function graph(nodes: Task[], patch: Partial<FactoryGraphResponse> = {}): FactoryGraphResponse {
  return {
    environmentId,
    updatedAt: stamp,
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
    completedNodes: nodes.filter((node) => node.status === "done"),
    nodes: nodes.filter((node) => node.status !== "done"),
    leverageRanking: [],
    edges: [],
    ...patch,
  };
}

const andon = {
  kind: "andon",
  question: "Tests fail on main. Retry or hand over?",
  raisedAt: stamp,
  options: [
    { id: "park", label: "park", effect: "park" },
    { id: "retry_once", label: "retry_once", effect: "resume", recommended: true },
  ],
} as const;

const health: FactoryHealth = {
  connected: true,
  unlaunchableCount: 0,
  runningCount: 3,
  queuedCount: 5,
  escalatedCount: 1,
  shippedCount: 2,
  doomLoopWarnings: 0,
  longAutoWarnings: 0,
  lanes: [
    { lane: "hardening", active: 0, cap: 2, queued: 1 },
    { lane: "repair", active: 2, cap: 2, queued: 3 },
    { lane: "product", active: 1, cap: 4, queued: 1 },
  ],
  items: [],
};

const filter: AstraFilter = {
  allOwners: false,
  coreOnly: false,
  includeParked: true,
  domainScope: "factory",
};

function flow(nodes: Task[], next: Partial<AstraFilter> = {}, patch = {}) {
  const data = graph(nodes, patch);
  return buildFlow(data, graphIndex(data), { ...filter, ...next }, Date.parse(stamp));
}
const ids = (rows: { cards: { task: Task }[] }[]) =>
  rows.map((row) => row.cards.map((card) => card.task.id));

describe("ownership", () => {
  it("reads the owner from autonomy, falling back to the mode an older server sends", () => {
    expect(ownership(task("a", { autonomy: "auto" }))).toBe("auto");
    expect(ownership(task("b", { autonomy: "human", mode: "ship" }))).toBe("human");
    expect(ownership(task("c", { mode: "ship" }))).toBe("auto");
    expect(ownership(task("d", { mode: "probe" }))).toBe("human");
  });

  it("gives an unclassified task to a person, who still has to decide", () => {
    expect(autonomyOf(task("a", { autonomy: "unclassified", mode: "ship" }))).toBe("human");
  });

  it("lets an escalation outrank autonomy until the task is done", () => {
    const raised = task("a", { autonomy: "auto", escalated: true });
    expect(ownership(raised)).toBe("escalated");
    expect(autonomyOf(raised)).toBe("auto");
    expect(ownership({ ...raised, status: "done", doneAt: stamp })).toBe("auto");
  });

  it("matches a task against the owner and lane filters together", () => {
    const repair = task("a", { autonomy: "auto", lane: "repair" });
    expect(matchesBoard(repair, {})).toBe(true);
    expect(matchesBoard(repair, { owner: "auto", lane: "repair" })).toBe(true);
    expect(matchesBoard(repair, { owner: "human" })).toBe(false);
    expect(matchesBoard(repair, { owner: "auto", lane: "product" })).toBe(false);
    expect(matchesBoard(task("b", { autonomy: "auto" }), { lane: "repair" })).toBe(false);
  });
});

describe("owner and lane filtering", () => {
  const nodes = [
    task("raised", { autonomy: "auto", escalated: true, gate: andon, lane: "repair" }),
    task("mine", { autonomy: "human", lane: "product" }),
    task("urgent", { autonomy: "human", priority: "p0", effectivePriority: "p0" }),
    task("robot", { autonomy: "auto", lane: "repair", threadStatus: "running" }),
    task("waiting", { autonomy: "auto", lane: "product" }),
    task("shipped", { autonomy: "auto", threadStatus: "proving" }),
    task("chore", { domain: "personal", autonomy: "human" }),
    task("old", { autonomy: "auto", status: "done", doneAt: stamp }),
  ];

  it("splits Now into Needs you, escalations first, and Factory running", () => {
    const now = flow(nodes).sections.find((section) => section.band === "frontier");
    expect(now?.rows.map(({ group, escalated, priority }) => [group, escalated, priority])).toEqual(
      [
        ["needs_you", true, undefined],
        ["needs_you", undefined, "p0"],
        ["needs_you", undefined, "p1"],
        ["factory", undefined, "p1"],
      ],
    );
    expect(ids(now?.rows ?? [])).toEqual([
      ["raised"],
      ["urgent"],
      ["mine"],
      // Live work leads its tier: running, then shipped, then whatever still waits for a turn.
      ["robot", "shipped", "waiting"],
    ]);
    expect(now?.board).toEqual({
      needsYou: 3,
      escalated: 1,
      factory: 3,
      running: 1,
      queued: 1,
      shipped: 1,
    });
  });

  it("counts open Factory tasks per owner and per lane", () => {
    const built = flow(nodes);
    expect(built.owners).toEqual({ human: 2, auto: 3, escalated: 1 });
    expect([...built.lanes]).toEqual([
      ["repair", 2],
      ["product", 2],
    ]);
  });

  it("narrows every band to one owner and keeps the other facet's counts honest", () => {
    const built = flow(nodes, { owner: "auto" });
    expect(built.sections.map((section) => [section.band, section.count])).toEqual([
      ["completed", 1],
      ["frontier", 3],
    ]);
    expect(built.owners).toEqual({ human: 2, auto: 3, escalated: 1 });
    expect([...built.lanes]).toEqual([
      ["repair", 1],
      ["product", 1],
    ]);
  });

  it("shows only escalations under the Escalated filter", () => {
    const built = flow(nodes, { owner: "escalated" });
    expect([...built.cards.keys()]).toEqual(["raised"]);
    expect(built.cards.get("raised")?.ownership).toBe("escalated");
  });

  it("combines a lane with an owner", () => {
    const built = flow(nodes, { lane: "repair" });
    expect([...built.cards.keys()].toSorted()).toEqual(["raised", "robot"]);
    expect(built.owners).toEqual({ human: 0, auto: 1, escalated: 1 });
    expect([...flow(nodes, { lane: "repair", owner: "auto" }).cards.keys()]).toEqual(["robot"]);
  });

  it("gives a matching subtask its own card when its parent does not match", () => {
    const family = [
      task("parent", { autonomy: "human" }),
      task("child", { autonomy: "auto", escalated: true, parentId: "parent" }),
    ];
    const edges = [{ from: "child", to: "parent", kind: "parent" as const }];
    expect([...flow(family, {}, { edges }).cards.keys()]).toEqual(["parent"]);
    expect([...flow(family, { owner: "escalated" }, { edges }).cards.keys()]).toEqual(["child"]);
  });

  it("leaves Personal alone: no owner axis, no split, and no stale owner filter", () => {
    const built = flow(nodes, { domainScope: "personal", owner: "auto", lane: "repair" });
    expect([...built.cards.keys()]).toEqual(["chore"]);
    expect(built.sections[0]?.board).toBeUndefined();
    expect(built.sections[0]?.rows[0]?.group).toBeUndefined();
    expect(built.owners).toEqual({ human: 0, auto: 0, escalated: 0 });
  });

  it("seats only human and escalated work once the Factory launches autonomous work", () => {
    const seated = (built: ReturnType<typeof flow>) =>
      built.candidates.map((candidate) => candidate.id).toSorted();
    expect(seated(flow(nodes, {}, { factoryHealth: health }))).toEqual([
      "mine",
      "raised",
      "urgent",
    ]);
    // Check-In launches every task from a lineup seat, autonomous ones included.
    expect(seated(flow(nodes))).toEqual([
      "mine",
      "raised",
      "robot",
      "shipped",
      "urgent",
      "waiting",
    ]);
    expect(flow(nodes, {}, { factoryHealth: health }).cards.get("robot")?.eligible).toBe(false);
  });
});

describe("Factory strip metrics", () => {
  it("reports the Factory's own health, lanes in a fixed order", () => {
    const data = graph([], { factoryHealth: health });
    const stats = factoryStats(data, graphIndex(data));
    expect(stats).toMatchObject({
      source: "factory",
      connected: true,
      running: 3,
      queued: 5,
      escalated: 1,
      shipped: 2,
      unlaunchable: 0,
      level: "ok",
      warnings: [],
    });
    expect(stats.lanes.map(({ lane }) => lane)).toEqual(["repair", "product", "hardening"]);
  });

  it("turns critical when a task cannot launch, and lists it first", () => {
    const data = graph([], {
      factoryHealth: {
        ...health,
        unlaunchableCount: 2,
        doomLoopWarnings: 1,
        longAutoWarnings: 2,
        items: [
          {
            key: "doom_loop:t1",
            severity: "warn",
            title: "Repeated failures",
            summary: "This attempt is repeating the same failing action.",
            taskId: "t1",
          },
        ],
      },
    });
    const stats = factoryStats(data, graphIndex(data));
    expect(stats.level).toBe("critical");
    expect(stats.unlaunchable).toBe(2);
    // The doom loop already has its item. Only the long runs nobody itemized are counted.
    expect(stats.warnings.map(({ kind, count, taskId }) => [kind, count, taskId])).toEqual([
      ["unlaunchable", 2, undefined],
      ["item", 1, "t1"],
      ["long_auto", 2, undefined],
    ]);
  });

  it("warns without turning critical for a doom loop alone", () => {
    const data = graph([], { factoryHealth: { ...health, doomLoopWarnings: 1 } });
    expect(factoryStats(data, graphIndex(data)).level).toBe("warn");
  });

  it("turns critical when the Factory's own data is incomplete", () => {
    const data = graph([], {
      factoryHealth: {
        ...health,
        connected: false,
        items: [
          {
            key: "factory_unavailable",
            severity: "critical",
            title: "Factory data incomplete",
            summary: "Unavailable: board. Counts may be incomplete.",
          },
        ],
      },
    });
    expect(factoryStats(data, graphIndex(data))).toMatchObject({
      connected: false,
      level: "critical",
    });
  });

  it("counts the graph while Check-In still runs the Factory", () => {
    const data = graph(
      [
        task("running", { mode: "ship", threadStatus: "running", owner: "dan" }),
        task("starting", {
          mode: "ship",
          execution: { attemptId: null, environmentId: null, threadId: null, phase: "starting" },
        }),
        task("proving", { mode: "ship", threadStatus: "proving" }),
        task("queued", { mode: "ship" }),
        task("blocked", { mode: "ship", blockedBy: ["queued"] }),
        task("parked", { mode: "ship", triageState: "parked" }),
        task("intake", { mode: "ship", triageState: "intake" }),
        task("raised", { mode: "ship", threadStatus: "needs_human", escalated: true }),
        task("manual", { mode: "probe", threadStatus: "running" }),
        task("teammate", { mode: "ship", threadStatus: "running", owner: "ben" }),
        task("personal", { mode: "ship", threadStatus: "running", domain: "personal" }),
        task("done", { mode: "ship", status: "done", doneAt: stamp }),
      ],
      { primaryOwner: "dan" },
    );
    expect(factoryStats(data, graphIndex(data))).toEqual({
      source: "derived",
      connected: false,
      running: 2,
      queued: 1,
      shipped: 1,
      escalated: 1,
      // Nothing reports it here, and a zero would claim the Factory checked.
      unlaunchable: null,
      lanes: [],
      warnings: [],
      level: "ok",
    });
  });
});

describe("inspector actions", () => {
  it("sends set_autonomy for the task at the revision on screen", () => {
    expect(autonomyAction(environmentId, task("t1"), "auto")).toEqual({
      environmentId,
      taskId: "t1",
      expectedRevision: 7,
      action: "set_autonomy",
      autonomy: "auto",
    });
  });

  it("omits a revision the server never numbered", () => {
    expect(autonomyAction(environmentId, task("t1", { revision: "etag" }), "human")).toEqual({
      environmentId,
      taskId: "t1",
      action: "set_autonomy",
      autonomy: "human",
    });
  });

  it("resolves a gate with the chosen option and a trimmed note", () => {
    const gated = task("t1", { gate: andon, escalated: true });
    expect(gateAction(environmentId, gated, "retry_once", "  rebase first \n")).toEqual({
      environmentId,
      taskId: "t1",
      expectedRevision: 7,
      action: "resolve_gate",
      optionId: "retry_once",
      note: "rebase first",
    });
    expect(gateAction(environmentId, gated, "park", "   ")).toEqual({
      environmentId,
      taskId: "t1",
      expectedRevision: 7,
      action: "resolve_gate",
      optionId: "park",
    });
  });

  it("refuses an option the gate does not offer, or a task with no gate", () => {
    expect(gateAction(environmentId, task("t1", { gate: andon }), "approve")).toBeNull();
    expect(gateAction(environmentId, task("t1", { gate: null }), "park")).toBeNull();
    expect(gateAction(environmentId, task("t1"), "park")).toBeNull();
  });

  it("names an option from its id when the server sends no wording", () => {
    expect(optionName({ id: "retry_once", label: "retry_once" })).toBe("Retry once");
    expect(optionName({ id: "park", label: "Park until Monday" })).toBe("Park until Monday");
    expect(optionName({ id: "hand-over", label: " " })).toBe("Hand over");
  });
});
