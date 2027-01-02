import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryGraphEdge,
  type FactoryGraphResponse,
  type FactoryTurn,
} from "@t3tools/contracts/factory";
import { describe, expect, it } from "vite-plus/test";
import {
  clusterTone,
  clusterTones,
  customerIncidentsCluster,
  directionalTaskChain,
  nestedSubtasks,
  openBlockers,
  pipelineBlocking,
  parentChat,
  subtaskInset,
  subtaskRowHeight,
  taskStarted,
  taskStatusLabel,
  graphIndex,
  connectorTileHeight,
  visibleConnectorTiles,
  graphLayers,
  defaultGraphZoom,
  domainCounts,
  factoryClusters,
  inCustomerIncidents,
  inPipeline,
  isDependencyWaitingTask,
  isHumanAttentionTask,
  graphLayout,
  graphSubject,
  initialGraphFilter,
  landmark,
  leverageLabel,
  linkedFactoryLabel,
  linkedFactoryProgress,
  listIndex,
  matchTaskProject,
  mergeTaskPages,
  revealFilter,
  taskBand,
  taskCardLabel,
  taskIcon,
  taskPhase,
  taskPreview,
  type GraphFilter,
  type Task,
  visibleTask,
  taskPageRequest,
  receiveTaskPage,
  nextTaskPage,
} from "./taskGraph.ts";

const stamp = "2026-12-14T16:00:00Z";
const environmentId = EnvironmentId.make("machine");
const fresh = { status: "fresh", asOf: stamp } as const;
function task(id: string, patch: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    domain: "factory",
    priority: "p0",
    effectivePriority: "p0",
    mode: "ship",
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
    revision: 2,
    doneAt: null,
    deadlineAt: null,
    unlocksIds: [],
    unlocksCount: 0,
    blockedBy: [],
    ...patch,
  };
}
const startingExecution = {
  attemptId: "attempt",
  environmentId,
  threadId: null,
  phase: "starting",
} as const;
const edge = (from: string, to: string, kind: FactoryGraphEdge["kind"] = "blocks") => ({
  from,
  to,
  kind,
});
function graph(): FactoryGraphResponse {
  return {
    environmentId,
    updatedAt: stamp,
    intakeCount: 1,
    activeSlots: { used: 1, cap: 4 },
    sources: {
      threads: fresh,
      checkin: fresh,
      handoffs: fresh,
      pager: fresh,
      outgoing: fresh,
      workflows: fresh,
    },
    completedNodes: [task("past", { doneAt: stamp, status: "done" })],
    nodes: [
      task("agent", { kind: "lever", unlocksIds: ["a", "b", "later"], unlocksCount: 3 }),
      task("solo"),
      task("a", { kind: "goal" }),
      task("b", { kind: "goal" }),
      task("joint", { kind: "goal" }),
      task("later", { effectivePriority: "p1", priority: "p1" }),
      task("future", { effectivePriority: "p2" }),
      task("parked", { triageState: "parked" }),
      task("intake", { triageState: "intake" }),
    ],
    leverageRanking: ["agent"],
    edges: [
      edge("past", "agent"),
      edge("agent", "a"),
      edge("agent", "b"),
      edge("a", "joint"),
      edge("b", "joint"),
      edge("b", "joint", "parent"),
      edge("joint", "later"),
      edge("later", "future"),
      edge("parked", "a", "retires"),
      edge("missing", "a"),
      edge("a", "a"),
    ],
  };
}
describe("Task graph", () => {
  it("preserves an explicit icon across clients and derives the fallback from role and history", () => {
    expect(taskIcon(task("a", { kind: "lever", icon: "shield-check" }))).toBe("shield-check");
    expect(taskIcon(task("a", { kind: "lever", icon: "unrecognized" }))).toBe("zap");
    expect(taskIcon(task("b", { kind: "incident", doneAt: stamp }))).toBe("shield-check");
    expect(taskIcon(task("c", { mode: "probe" }), true)).toBe("circle-dot");
    expect(taskIcon(task("d"), true)).toBe("circle-dot");
    expect(taskCardLabel(task("d"), true)).toBe("Standalone");
    expect(taskCardLabel(task("d", { mode: "probe" }), true)).toBe("Standalone");
  });
  it("searches visible task fields without including adjacent nodes or losing owner filters", () => {
    const data = {
      ...graph(),
      primaryOwner: "local",
      completedNodes: [],
      nodes: [
        task("t-42", {
          landmark: "Green lane",
          title: "Speed up builds",
          threadTitle: "Compiler cleanup",
          project: "Demo",
          description: "Nightly batch",
          owner: "local",
        }),
        task("blocker", { owner: "remote" }),
        task("unrelated", { owner: "remote" }),
      ],
      edges: [edge("blocker", "t-42")],
    };
    const index = graphIndex(data);
    const results = (query: string) =>
      graphLayers(data, index, { ...initialGraphFilter, query }).flatMap((layer) =>
        layer.rows.flat().map((n) => n.id),
      );
    for (const query of [
      " GREEN ",
      "builds",
      "compiler CLEANUP",
      "demo",
      "nightly",
      "lane nightly",
      "compielr",
      "local",
      "T-42",
    ])
      expect(results(query)).toEqual(["t-42"]);
    expect(results("remote")).toEqual(["blocker"]);
    expect(results("unknown")).toEqual([]);
    expect(results("")).toEqual(["blocker", "t-42"]);
  });
  it("lets chat hits through the query while respecting the rest of the graph filter", () => {
    const node = task("linked", { project: "Cluster" });
    const index = graphIndex({ ...graph(), nodes: [node] });
    const ids = new Set([node.id]);
    const filter = { ...initialGraphFilter, query: "decision" };
    expect(visibleTask(node, index, filter)).toBe(false);
    expect(visibleTask(node, index, filter, ids)).toBe(true);
    expect(visibleTask(node, index, { ...filter, domainScope: "personal" }, ids)).toBe(false);
    expect(visibleTask(node, index, { ...filter, cluster: "Elsewhere" }, ids)).toBe(false);
    expect(visibleTask(node, index, { ...filter, coreOnly: true }, ids)).toBe(false);
    expect(visibleTask({ ...node, owner: "other" }, index, filter, ids)).toBe(false);
    expect(
      visibleTask(
        { ...node, triageState: "parked" },
        index,
        { ...filter, includeParked: false },
        ids,
      ),
    ).toBe(false);
  });

  it("keeps related search pages visible while loading without mixing queries or scopes", () => {
    const input = { environmentId, q: "café" };
    const first = {
      environmentId,
      items: [task("one")],
      query: input.q,
      total: 2,
      nextCursor: "next",
      matches: { one: { source: "user", snippet: "Café table" } },
    } as const;
    const current = receiveTaskPage(taskPageRequest(input, ""), first);
    expect(receiveTaskPage(current, first)).toBe(current);
    const more = nextTaskPage(current)!;
    expect(more.shown).toBe(current.shown);
    const last = receiveTaskPage(more, {
      ...first,
      items: [task("two")],
      nextCursor: null,
      matches: { two: { source: "ledger", snippet: "Café menu" } },
    });
    expect(Object.keys(last.shown.matches)).toEqual(["one", "two"]);
    expect(last.shown.items.map((node) => node.id)).toEqual(["one", "two"]);
    expect(nextTaskPage(last)).toBeNull();
    for (const q of ["caf", "cafe menu"]) {
      const pending = taskPageRequest({ ...input, q }, "", last);
      expect(pending.shown).toBe(last.shown);
      expect(pending.shown.settledQuery).toBe("café");
      expect(pending.cursor).toBe("");
      expect(nextTaskPage(pending)).toBeNull();
      const ready = receiveTaskPage(pending, {
        environmentId,
        query: q,
        items: [task("other")],
        total: 1,
        nextCursor: null,
      });
      expect(ready.shown.items.map((node) => node.id)).toEqual(["other"]);
      expect(ready.shown.matches).toEqual({});
      expect(ready.shown.settledQuery).toBe(q);
    }
    expect(taskPageRequest({ ...input, q: "unrelated" }, "", last).shown.items).toEqual([]);
    expect(taskPageRequest({ ...input, status: "done" }, "", last).shown.items).toEqual([]);
    expect(
      taskPageRequest({ ...input, environmentId: EnvironmentId.make("elsewhere") }, "", last).shown
        .items,
    ).toEqual([]);
    expect(taskPageRequest(input, null, last).shown.items).toEqual([]);
  });
  it("never lets a cached detail overwrite a newer task, and fills in what its summary left out", () => {
    const turn = (turnSeq: number, patch: Partial<FactoryTurn> = {}): FactoryTurn => ({
      id: `turn-${turnSeq}`,
      taskId: "agent",
      turnSeq,
      role: "execute",
      brief: null,
      threadId: null,
      environmentId: null,
      threadBookmarkMsgId: null,
      reuseThread: false,
      state: "ended",
      ending: "handoff",
      triggeredBy: null,
      startedAt: stamp,
      endedAt: stamp,
      ...patch,
    });
    const detail = task("agent", {
      detailLoaded: true,
      status: "waiting",
      humanQuestion: "Ship it?",
      description: "The whole brief of the task",
      starterPrompt: "Start here",
      turnsTotal: 2,
      turns: [turn(1), turn(2, { brief: "The whole turn brief", state: "active", ending: null })],
      blockedBy: ["solo"],
    });
    const merge = (patch: Partial<Task>) => {
      const merged = mergeTaskPages(
        { ...graph(), nodes: [task("solo"), task("agent", patch)] },
        [],
        {
          environmentId,
          node: detail,
          edges: [edge("solo", "agent")],
        },
      );
      return {
        node: merged.nodes.find((node) => node.id === "agent")!,
        blocked: merged.edges.some(({ from, to }) => from === "solo" && to === "agent"),
      };
    };
    const newer = merge({
      revision: 3,
      detailLoaded: false,
      status: "ready",
      humanQuestion: null,
      owner: "teammate",
      description: "The whole…",
      turnsTotal: 3,
      turns: [turn(2, { brief: "The whole turn…" }), turn(3, { state: "active", ending: null })],
    });
    expect(newer.blocked).toBe(false);
    expect(newer.node).toMatchObject({
      revision: 3,
      status: "ready",
      humanQuestion: null,
      owner: "teammate",
      description: "The whole brief of the task",
      starterPrompt: "Start here",
      // An edit must not save the older prompt as if it were current.
      detailLoaded: false,
    });
    expect(newer.node.turns?.map(({ turnSeq, state, brief }) => [turnSeq, state, brief])).toEqual([
      [1, "ended", null],
      [2, "ended", "The whole turn brief"],
      [3, "active", null],
    ]);
    expect(merge({ updatedAt: "2026-12-14T16:00:05Z", status: "ready" }).node.status).toBe("ready");
    expect(merge({ turnsTotal: 3, status: "ready" }).node.status).toBe("ready");
    for (const older of [{ revision: 1 }, {}]) {
      const { node, blocked } = merge({ ...older, detailLoaded: false });
      expect(node).toMatchObject({ status: "waiting", humanQuestion: "Ship it?" });
      expect(blocked).toBe(true);
    }
  });

  it("shows only direct teammate dependencies of visible personal tasks until All owners is enabled", () => {
    const other = (id: string) => task(id, { owner: "teammate" });
    const data = {
      ...graph(),
      primaryOwner: "alice",
      completedNodes: [],
      nodes: [
        task("own", { owner: "alice" }),
        task("hidden", { owner: "alice", triageState: "parked" }),
        task("incoming", { owner: "teammate", triageState: "intake" }),
        ...["up", "down", "parent", "child", "far", "solo", "retired", "parked-link"].map(other),
      ],
      edges: [
        edge("up", "own"),
        edge("incoming", "own"),
        edge("own", "down"),
        edge("own", "parent", "parent"),
        edge("child", "own", "parent"),
        edge("far", "up"),
        edge("retired", "own", "retires"),
        edge("parked-link", "hidden"),
      ],
    };
    const ids = (allOwners: boolean) =>
      graphLayers(data, graphIndex(data), {
        ...initialGraphFilter,
        includeParked: false,
        allOwners,
      })
        .flatMap((l) => l.rows.flat().map((t) => t.id))
        .sort();
    expect(initialGraphFilter.allOwners).toBe(false);
    expect(ids(false)).toEqual(["child", "down", "incoming", "own", "parent", "up"]);
    expect(ids(true)).toEqual([
      "child",
      "down",
      "far",
      "incoming",
      "own",
      "parent",
      "parked-link",
      "retired",
      "solo",
      "up",
    ]);
  });
  it("puts the unblocked frontier above locked work in dependency order, ahead of priority", () => {
    const data: FactoryGraphResponse = {
      ...graph(),
      completedNodes: [task("past", { doneAt: stamp, status: "done" })],
      nodes: [
        task("gate", { priority: "p1", effectivePriority: "p1", unlocksCount: 3 }),
        task("lever", { kind: "lever", priority: "p2", effectivePriority: "p2" }),
        task("goal", { kind: "goal" }),
        task("chore", { priority: "p3", effectivePriority: "p3", activeSlot: 1 }),
        task("urgent", { blockedBy: ["gate"] }),
        task("deep", { priority: "p1", effectivePriority: "p1", blockedBy: ["urgent"] }),
        task("wide", { kind: "lever", blockedBy: ["gate", "past"] }),
        task("shelved", { triageState: "parked", blockedBy: ["gate"] }),
      ],
      leverageRanking: [],
      edges: [
        edge("past", "gate"),
        edge("gate", "urgent"),
        edge("gate", "wide"),
        edge("urgent", "deep"),
        edge("gate", "shelved"),
        edge("past", "wide"),
      ],
    };
    const index = graphIndex(data);
    const layers = graphLayers(data, index, initialGraphFilter);
    expect(layers.map((l) => [l.band, l.count])).toEqual([
      ["completed", 1],
      ["frontier", 4],
      ["blocked", 3],
      ["parked", 1],
    ]);
    // A blocked P0 never sits above an unblocked P1. Levers lead, then priority, then leverage.
    expect(layers[1]!.rows.map((r) => r.map((n) => n.id))).toEqual([
      ["lever", "goal", "gate", "chore"],
    ]);
    expect(layers[2]!.rows.map((r) => r.map((n) => n.id))).toEqual([["wide", "urgent"], ["deep"]]);
    // A finished blocker no longer locks anything.
    expect(openBlockers(index.tasks.get("wide")!, index)).toEqual(["gate"]);
    expect(taskStatusLabel(index.tasks.get("wide")!, { blockers: 1 })).toBe("Waiting on 1");
    const layout = graphLayout(layers, index, 1200);
    for (const link of layout.connectors) {
      if (link.edge.to === "shelved") continue;
      const from = layout.cards.get(link.edge.from)!;
      const to = layout.cards.get(link.edge.to)!;
      // Every blocker sits above what it blocks, and the arrow lands on the blocked card's top edge.
      expect(from.y + from.height).toBeLessThan(to.y);
      expect(link.end).toEqual({ x: to.x + to.width / 2, y: to.y });
    }
    expect(layout.now).toBeLessThan(layout.cards.get("lever")!.y);
  });
  it("keeps independent tasks, every incoming link and completed history under the filters", () => {
    const data = graph(),
      index = graphIndex(data);
    const layers = graphLayers(data, index, initialGraphFilter);
    expect(layers.map((l) => l.band)).toEqual(["completed", "frontier", "parked"]);
    expect(layers[1]?.rows.map((r) => r.map((n) => n.id))).toEqual([
      ["agent", "solo"],
      ["a", "b"],
      ["joint"],
      ["later"],
      ["future"],
    ]);
    expect(index.incoming.get("joint")?.map((e) => e.kind)).toEqual(["blocks", "blocks", "parent"]);
    expect(index.edges.filter((e) => e.to === "joint")).toHaveLength(2);
    expect(index.incoming.has("solo")).toBe(false);
    expect(index.outgoing.has("solo")).toBe(false);
    expect(leverageLabel(index.tasks.get("agent")!, index)).toBe("Unlocks 2 P0s");
    const subset = graphLayers(data, index, {
      ...initialGraphFilter,
      coreOnly: true,
      includeParked: false,
    });
    expect(subset.flatMap((l) => l.rows.flat().map((n) => n.id))).toEqual([
      "agent",
      "a",
      "b",
      "joint",
    ]);
  });
  it("separates the blockers above a card from the work it unlocks, without walking into siblings", () => {
    const index = graphIndex(graph());
    const chain = directionalTaskChain(index, "a");
    expect([...chain.upstreamNodes].sort()).toEqual(["agent", "past"]);
    expect([...chain.downstreamNodes].sort()).toEqual(["future", "joint", "later"]);
    const keys = (from: string, to: string) => JSON.stringify([from, to]);
    expect([...chain.upstreamEdges].sort()).toEqual([keys("agent", "a"), keys("past", "agent")]);
    expect([...chain.downstreamEdges].sort()).toEqual([
      keys("a", "joint"),
      keys("joint", "later"),
      keys("later", "future"),
    ]);
    // A sibling of the hovered card and a retirement are not on its path.
    expect(chain.upstreamNodes.has("b") || chain.downstreamNodes.has("b")).toBe(false);
    expect(chain.upstreamNodes.has("parked")).toBe(false);
    for (const id of ["solo", "missing", null]) {
      const none = directionalTaskChain(index, id);
      expect(none.upstreamNodes.size + none.downstreamNodes.size).toBe(0);
      expect(none.upstreamEdges.size + none.downstreamEdges.size).toBe(0);
    }
  });
  it("gives every cluster one stable tone and fixed tones only to generic engineering names", () => {
    for (const [name, tone] of [
      ["Core", "emerald"],
      [" R&D ", "violet"],
      ["research", "violet"],
      ["Stability", "rose"],
      ["reliability", "rose"],
      ["INFRA", "rose"],
      ["Merge Queue", "sky"],
      ["ci", "sky"],
      ["Billing", "teal"],
      ["revenue", "teal"],
      ["Pipeline", "amber"],
      ["Customer Incidents", "rose"],
    ] as const)
      expect(clusterTone(name)).toBe(tone);
    expect(clusterTone(null)).toBeNull();
    expect(clusterTone("   ")).toBeNull();
    const names = Array.from({ length: 200 }, (_, i) => "Cluster " + i);
    const tones = names.map((name) => clusterTone(name));
    expect(names.map((name) => clusterTone("  " + name.toUpperCase() + " "))).toEqual(tones);
    // Arbitrary names spread across the whole palette.
    expect(new Set(tones)).toEqual(new Set(clusterTones));
  });
  it("nests subtasks in the nearest visible card of their world and moves their links to it", () => {
    const data: FactoryGraphResponse = {
      ...graph(),
      completedNodes: [
        task("proof", { doneAt: stamp, status: "done", parentId: "epic" }),
        task("old", { doneAt: stamp, status: "done" }),
      ],
      nodes: [
        task("epic", { threadId: "chat" as Task["threadId"], blockedBy: ["build", "wire"] }),
        task("build", { parentId: "epic", project: "Other" }),
        task("wire", { parentId: "build", blockedBy: ["gate"] }),
        task("gate"),
        task("after", { blockedBy: ["wire"] }),
        task("alive", { parentId: "old" }),
        task("errand", { parentId: "epic", domain: "personal" }),
        task("orphan", { parentId: "gone" }),
      ],
      edges: [
        edge("build", "epic"),
        edge("build", "epic", "parent"),
        edge("wire", "epic"),
        edge("wire", "build", "parent"),
        edge("proof", "epic", "parent"),
        edge("gate", "wire"),
        edge("wire", "after"),
        edge("alive", "old", "parent"),
      ],
    };
    const index = graphIndex(data);
    const nesting = nestedSubtasks(index, initialGraphFilter);
    expect(nesting.subtasks.get("epic")?.map((t) => t.id)).toEqual(["build", "wire", "proof"]);
    expect([...nesting.host]).toEqual([
      ["proof", "epic"],
      ["build", "epic"],
      ["wire", "epic"],
    ]);
    // Open work never hides in history, and the other world keeps its own cards.
    expect(nesting.host.has("alive")).toBe(false);
    expect(nesting.host.has("errand")).toBe(false);
    expect(nesting.host.has("orphan")).toBe(false);
    // Its own subtasks do not lock the card. The gate in front of one of them still shows.
    const epic = index.tasks.get("epic")!;
    expect(openBlockers(epic, index, nesting)).toEqual([]);
    expect(taskPhase(epic, false)).not.toBe("blocked");
    expect(nesting.graph.edges.map((e) => [e.from, e.to, e.kind])).toEqual([
      ["gate", "epic", "blocks"],
      ["epic", "after", "blocks"],
      ["alive", "old", "parent"],
    ]);
    const layers = graphLayers(data, index, initialGraphFilter, nesting);
    expect(layers.find((l) => l.band === "frontier")?.rows.map((r) => r.map((n) => n.id))).toEqual([
      ["alive", "gate", "orphan"],
      ["epic"],
    ]);
    expect(
      layers
        .find((l) => l.band === "blocked")
        ?.rows.flat()
        .map((n) => n.id),
    ).toEqual(["after"]);
    for (const compact of [false, true]) {
      const layout = graphLayout(layers, index, 900, { compact, nesting });
      const card = layout.cards.get("epic")!;
      const plain = layout.cards.get("gate")!;
      expect(layout.cards.has("build")).toBe(false);
      expect(card.subtasks.map((t) => t.id)).toEqual(["build", "wire", "proof"]);
      expect(card.height).toBe(plain.height + subtaskInset + 3 * subtaskRowHeight(compact));
      // The taller card pushes the next row down, and its links leave from its true bottom edge.
      expect(layout.cards.get("after")!.y).toBeGreaterThan(card.y + card.height);
      const out = layout.connectors.find((c) => c.edge.from === "epic")!;
      expect(out.start.y).toBe(card.y + card.height);
      expect(layout.connectors.map((c) => c.edge.from + ">" + c.edge.to).sort()).toEqual([
        "alive>old",
        "epic>after",
        "gate>epic",
      ]);
      for (const a of layout.cards.values())
        for (const b of layout.cards.values())
          if (a !== b)
            expect(
              a.x + a.width <= b.x ||
                b.x + b.width <= a.x ||
                a.y + a.height <= b.y ||
                b.y + b.height <= a.y,
            ).toBe(true);
    }
    // Filtering the parent's cluster out turns its subtask back into a card.
    const other = nestedSubtasks(index, { ...initialGraphFilter, cluster: "other" });
    expect(other.host.size).toBe(0);
    // A parent cycle from an older server nests nothing and loses no task.
    const cyclic = {
      ...data,
      nodes: [task("x", { parentId: "y" }), task("y", { parentId: "x" })],
      completedNodes: [],
      edges: [],
    };
    const loop = graphIndex(cyclic);
    expect(nestedSubtasks(loop, initialGraphFilter).host.size).toBe(0);
    expect(graphLayers(cyclic, loop, initialGraphFilter)[0]?.count).toBe(2);
  });
  it("offers the parent chat only for an unstarted subtask of a task that has one", () => {
    const thread = "chat" as Task["threadId"];
    const index = graphIndex({
      ...graph(),
      primaryOwner: "me",
      completedNodes: [task("done", { parentId: "parent", doneAt: stamp, status: "done" })],
      nodes: [
        task("parent", { threadId: thread }),
        task("idle", { parentId: "parent" }),
        task("running", { parentId: "parent", threadId: thread }),
        task("starting", { parentId: "parent", execution: startingExecution }),
        task("shelved", { parentId: "parent", triageState: "parked" }),
        task("theirs", { parentId: "parent", owner: "teammate" }),
        task("quiet", {}),
        task("child", { parentId: "quiet" }),
      ],
      edges: [],
    });
    const offered = (id: string) => parentChat(index.tasks.get(id)!, index)?.id ?? null;
    expect(offered("idle")).toBe("parent");
    for (const id of ["running", "starting", "shelved", "theirs", "done", "child", "parent"])
      expect(offered(id)).toBeNull();
    expect(taskStarted(index.tasks.get("idle")!)).toBe(false);
    expect(taskStarted(index.tasks.get("running")!)).toBe(true);
    expect(taskStatusLabel(index.tasks.get("idle")!)).toBe("Not started");
    const primed = task("primed", { starterPrompt: "Go" });
    expect(taskStatusLabel(primed)).toBe("Starter ready");
    expect(taskStatusLabel(primed, { short: true })).toBe("Not started");
    expect(taskStatusLabel(index.tasks.get("done")!, { short: true })).toBe("Done");
    expect(taskStatusLabel(task("r", { status: "review_pending" }), { short: true })).toBe(
      "Review",
    );
    // A chat waiting at its plan is ready, not unstarted.
    expect(taskStatusLabel(task("p", { threadId: thread, threadStage: "plan" }))).toBe("Ready");
  });
  it("keeps every task reachable on cyclic data from older servers", () => {
    const original = graph();
    const data = { ...original, edges: [...original.edges, edge("joint", "agent")] };
    const index = graphIndex(data);
    const layout = graphLayout(graphLayers(data, index, initialGraphFilter), index, 400);
    expect(layout.cards.size).toBe(index.tasks.size - 1);
    expect(directionalTaskChain(index, "agent").downstreamNodes.has("b")).toBe(true);
  });
  it("shows intake errands, fits more siblings by default and keeps mobile rows compact", () => {
    const data = {
      ...graph(),
      nodes: Array.from({ length: 5 }, (_, i) =>
        task("quick" + i, {
          kind: "errand",
          triageState: "intake",
          effectivePriority: "p2",
        }),
      ),
    };
    const index = graphIndex(data);
    const layers = graphLayers(data, index, initialGraphFilter);
    const full = graphLayout(layers, index, 1060);
    const desktop = graphLayout(layers, index, 1060, { zoom: defaultGraphZoom });
    expect(desktop.scale).toBe(0.85);
    expect(desktop.width * desktop.scale).toBeLessThanOrEqual(1060);
    expect(desktop.cards.get("quick4")!.row).toBeLessThan(full.cards.get("quick4")!.row);
    expect(taskCardLabel(desktop.cards.get("quick4")!.node, true)).toBe("Errand");
    const mobile = graphLayout(layers, index, 375, { compact: true });
    expect(mobile.height).toBeLessThan(graphLayout(layers, index, 375).height);
  });
  it.each([208, 375, 640, 738, 960, 1224])(
    "uses finite, non-overlapping geometry and anchors at Now at %d pixels",
    (width) => {
      const data = graph(),
        index = graphIndex(data);
      const layout = graphLayout(graphLayers(data, index, initialGraphFilter), index, width);
      expect(layout.now).toBeGreaterThan(layout.cards.get("past")!.y);
      expect(layout.now).toBeLessThan(layout.cards.get("agent")!.y);
      expect(layout.connectors).toHaveLength(8);
      for (const card of layout.cards.values()) {
        expect(card.x).toBeGreaterThanOrEqual(0);
        expect(card.x + card.width).toBeLessThanOrEqual(width);
        expect(card.y + card.height).toBeLessThan(layout.height);
        for (const other of layout.cards.values()) {
          if (card === other) continue;
          expect(
            card.x + card.width <= other.x ||
              other.x + other.width <= card.x ||
              card.y + card.height <= other.y ||
              other.y + other.height <= card.y,
          ).toBe(true);
        }
      }
      for (const link of layout.connectors) {
        expect(link.path).toContain(" C ");
        expect(link.path).not.toMatch(/undefined|NaN|Infinity/);
        const from = layout.cards.get(link.edge.from)!,
          to = layout.cards.get(link.edge.to)!;
        expect(link.start.x).toBe(from.x + from.width / 2);
        expect(link.end.x).toBe(to.x + to.width / 2);
        expect(link.end.y).toBe(to.y > from.y ? to.y : to.y + to.height);
      }
    },
  );
  it("bounds native SVG surfaces by the viewport while retaining long links across tile seams", () => {
    const data = {
      ...graph(),
      nodes: [...graph().nodes, ...Array.from({ length: 250 }, (_, i) => task("item" + i))],
      edges: [edge("past", "parked"), edge("future", "agent")],
    };
    const index = graphIndex(data);
    const layout = graphLayout(graphLayers(data, index, initialGraphFilter), index, 390);
    expect(layout.height).toBeGreaterThan(40_000);
    const viewport = 844;
    const step = connectorTileHeight;
    // Connectors end at the top edge of the last card, so tiles are only needed down to there.
    const lowest = layout.cards.get("parked")!.y;
    for (const y of [0, step - 1, step, 13_236, lowest - viewport]) {
      const tiles = visibleConnectorTiles(layout, viewport, Math.floor(y / step));
      expect(tiles.length).toBeLessThanOrEqual(Math.ceil(viewport / step) + 3);
      expect(tiles[0]!.top).toBeLessThanOrEqual(y);
      const bottom = tiles.at(-1)!;
      expect(bottom.top + bottom.height).toBeGreaterThanOrEqual(y + viewport);
      for (const [i, tile] of tiles.entries()) {
        expect(tile.height).toBeLessThanOrEqual(step);
        if (i) expect(tile.top).toBe(tiles[i - 1]!.top + step);
        expect(tile.connectors.some((c) => c.edge.from === "past")).toBe(true);
      }
    }
    expect(visibleConnectorTiles(layout, 0, 0)).toEqual([]);
  });
  it("distinguishes actual live phases from drafts, parked tasks and historical completions", () => {
    for (const [input, phase] of [
      [{ threadStatus: "running" }, "working"],
      [{ threadStatus: "proving" }, "proving"],
      [{ threadStatus: "completed" }, "review"],
      [{ threadStatus: "completed", threadStage: "working" }, "working"],
      [{ threadStatus: "completed", threadStage: "shipping" }, "working"],
      [{ threadStatus: "completed", threadStage: "waiting" }, "blocked"],
      [{ threadStatus: "completed", threadStage: "plan" }, "ready"],
      [{ threadStatus: "idle", threadStage: "review" }, "review"],
      [{ threadStatus: "snoozed", threadStage: "review" }, "parked"],
      [{ threadStatus: "failed" }, "failed"],
      [{ threadStatus: "needs_human" }, "blocked"],
      [{ escalated: true, threadStage: "working", threadStatus: "needs_human" }, "blocked"],
      [{ status: "review_pending" }, "review"],
      [{ triageState: "parked" }, "parked"],
      [{ contextPacket: "Brief" }, "starter"],
      [{ blockedBy: ["gate"], starterPrompt: "Start" }, "blocked"],
      [{ status: "done", threadStatus: "running" }, "completed"],
    ] as const)
      expect(taskPhase(task("t", input))).toBe(phase);
    expect(taskBand(task("t", { priority: "p2", effectivePriority: "p0" }))).toBe("frontier");
    expect(taskBand(task("t", { blockedBy: ["gate"] }))).toBe("blocked");
    expect(taskBand(task("t", { blockedBy: ["own"] }), false)).toBe("frontier");
    const title = "#42: Repair shared cache — verify on mobile";
    expect(landmark({ title })).toBe(title);
    expect(landmark({ title, landmark: "  " })).toBe(title);
    expect(landmark({ title, landmark: "  Cache repair  " })).toBe("Cache repair");
    expect(taskPreview(task(title, { landmark: "Cache repair" }))).toBe(title);
    expect(taskPreview(task("New task", { acceptance: "Prove it." }))).toBe("Prove it.");
    expect(taskPreview(task("Release", { description: "### Plan\n\n1. Run `preflight`." }))).toBe(
      "Run preflight.",
    );
    expect(graphSubject(environmentId, task("new"))).toEqual({
      environmentId,
      nodeId: "new",
      expectedRevision: 2,
    });
    expect(graphSubject(environmentId, task("old", { revision: null }))).toEqual({
      environmentId,
      nodeId: "old",
    });
  });
  it("folds only healthy dependency waits and keeps a person's work in front", () => {
    const blockedBy = ["gate"];
    for (const patch of [
      { state: "waiting_human" },
      { state: "waiting_human", pauseKind: "mess_report" },
      { escalated: true },
      { pauseKind: "mess_report" },
      { threadStatus: "needs_human" },
    ] satisfies Partial<Task>[]) {
      const node = task("t", { ...patch, blockedBy });
      expect(isHumanAttentionTask(node)).toBe(true);
      expect(isDependencyWaitingTask(node)).toBe(false);
      expect(taskBand(node)).toBe("frontier");
    }
    // Emergencies never fold into dependency waits, even when they are not asking a question.
    const emergency = task("e", { state: "ready", isEmergency: true, blockedBy });
    expect(isHumanAttentionTask(emergency)).toBe(false);
    expect(isDependencyWaitingTask(emergency)).toBe(false);
    expect(taskBand(emergency)).toBe("frontier");
    // Once the Factory reports a state, stale threadStatus/pauseKind no longer pins a running task to Needs You.
    expect(isHumanAttentionTask(task("t", { state: "ready", threadStatus: "needs_human" }))).toBe(
      false,
    );
    expect(isHumanAttentionTask(task("t", { state: "running", pauseKind: "mess_report" }))).toBe(
      false,
    );

    for (const patch of [
      {},
      { state: "unstarted" },
      { state: "ready", pauseKind: "plan_approval" },
      { status: "blocked" },
      { triageState: "intake" },
    ] satisfies Partial<Task>[])
      expect(isDependencyWaitingTask(task("t", { ...patch, blockedBy }))).toBe(true);
    for (const patch of [
      { state: "running" },
      { state: "waiting_release" },
      { state: "sleeping" },
      { state: "parked" },
      { state: "trashed" },
      { state: "done" },
      { triageState: "parked" },
      { state: "ready", threadStatus: "snoozed" },
      { status: "done", doneAt: stamp },
      { threadStatus: "running" },
      { threadStatus: "proving" },
      { threadStatus: "completed" },
      { threadStatus: "failed" },
      { execution: startingExecution },
    ] satisfies Partial<Task>[])
      expect(isDependencyWaitingTask(task("t", { ...patch, blockedBy }))).toBe(false);
    // The caller's count wins, so a card never waits on its own nested subtasks.
    expect(isDependencyWaitingTask(task("t", { blockedBy }), 0)).toBe(false);
    expect(isDependencyWaitingTask(task("t"), 1)).toBe(true);
  });
  it("keeps running and human work out of the waiting band", () => {
    const data = graph();
    const blockedBy = ["solo"];
    const nodes = [
      task("solo"),
      task("phase-2", { state: "ready", blockedBy }),
      task("running", { state: "running", blockedBy }),
      task("question", { state: "waiting_human", blockedBy }),
    ];
    const layers = graphLayers(
      { ...data, nodes, completedNodes: [], edges: [] },
      graphIndex({ ...data, nodes, completedNodes: [], edges: [] }),
      initialGraphFilter,
    );
    expect(
      layers.map(({ band, rows }) => [
        band,
        rows
          .flat()
          .map((node) => node.id)
          .toSorted(),
      ]),
    ).toEqual([
      ["frontier", ["question", "running", "solo"]],
      ["blocked", ["phase-2"]],
    ]);

    // Attention and active children stay standalone cards rather than hiding inside a waiting parent.
    const nestedNodes = [
      task("solo"),
      task("parent", { state: "ready", blockedBy }),
      task("mess", {
        parentId: "parent",
        state: "waiting_human",
        pauseKind: "mess_report",
      }),
      task("fire", { parentId: "parent", state: "running", isEmergency: true }),
      task("waiting-child", { parentId: "parent", state: "ready", blockedBy }),
    ];
    const nestedData = {
      ...data,
      nodes: nestedNodes,
      completedNodes: [],
      edges: [
        edge("mess", "parent", "parent"),
        edge("fire", "parent", "parent"),
        edge("waiting-child", "parent", "parent"),
      ],
    };
    const nestedIndex = graphIndex(nestedData);
    const nesting = nestedSubtasks(nestedIndex, initialGraphFilter);
    expect(nesting.host.has("mess")).toBe(false);
    expect(nesting.host.has("fire")).toBe(false);
    expect(nesting.host.get("waiting-child")).toBe("parent");
    expect(
      graphLayers(nestedData, nestedIndex, initialGraphFilter, nesting).map(({ band, rows }) => [
        band,
        rows
          .flat()
          .map((node) => node.id)
          .toSorted(),
      ]),
    ).toEqual([
      ["frontier", ["fire", "mess", "solo"]],
      ["blocked", ["parent"]],
    ]);

    // A blocking child filtered out by cluster leaves its parent waiting, so visible urgent children still promote.
    const crossClusterNodes = [
      task("parent", { state: "ready", project: "Core", blockedBy: ["other-child"] }),
      task("other-child", { parentId: "parent", state: "ready", project: "Other" }),
      task("mess", {
        parentId: "parent",
        project: "Core",
        state: "waiting_human",
        pauseKind: "mess_report",
      }),
      task("fire", {
        parentId: "parent",
        project: "Core",
        state: "running",
        isEmergency: true,
      }),
    ];
    const crossClusterData = {
      ...data,
      nodes: crossClusterNodes,
      completedNodes: [],
      edges: [
        edge("other-child", "parent", "parent"),
        edge("other-child", "parent", "blocks"),
        edge("mess", "parent", "parent"),
        edge("fire", "parent", "parent"),
      ],
    };
    const coreFilter: GraphFilter = { ...initialGraphFilter, cluster: "Core" };
    const crossClusterIndex = graphIndex(crossClusterData);
    const crossClusterNesting = nestedSubtasks(crossClusterIndex, coreFilter);
    expect(crossClusterNesting.host.has("mess")).toBe(false);
    expect(crossClusterNesting.host.has("fire")).toBe(false);
    expect(
      graphLayers(crossClusterData, crossClusterIndex, coreFilter, crossClusterNesting).map(
        ({ band, rows }) => [
          band,
          rows
            .flat()
            .map((node) => node.id)
            .toSorted(),
        ],
      ),
    ).toEqual([
      ["frontier", ["fire", "mess"]],
      ["blocked", ["parent"]],
    ]);

    // A running grandchild under a waiting intermediate parent promotes, cascading the root to waiting
    // so urgent sibling children promote to frontier as well.
    const cascadeData = {
      ...data,
      nodes: [
        task("external", { state: "running" }),
        task("root", { state: "ready", blockedBy: ["grandchild"] }),
        task("mid", { parentId: "root", state: "ready", blockedBy: ["external"] }),
        task("grandchild", { parentId: "mid", state: "running" }),
        task("mess", {
          parentId: "root",
          state: "waiting_human",
          pauseKind: "mess_report",
        }),
        task("fire", { parentId: "root", state: "running", isEmergency: true }),
      ],
      completedNodes: [],
      edges: [
        edge("mid", "root", "parent"),
        edge("grandchild", "mid", "parent"),
        edge("grandchild", "root", "blocks"),
        edge("external", "mid", "blocks"),
        edge("mess", "root", "parent"),
        edge("fire", "root", "parent"),
      ],
    };
    const cascadeIndex = graphIndex(cascadeData);
    const cascadeNesting = nestedSubtasks(cascadeIndex, initialGraphFilter);
    expect(cascadeNesting.host.has("grandchild")).toBe(false);
    expect(cascadeNesting.host.has("mess")).toBe(false);
    expect(cascadeNesting.host.has("fire")).toBe(false);
    expect(cascadeNesting.host.get("mid")).toBe("root");
    expect(
      graphLayers(cascadeData, cascadeIndex, initialGraphFilter, cascadeNesting).map(
        ({ band, rows }) => [
          band,
          rows
            .flat()
            .map((node) => node.id)
            .toSorted(),
        ],
      ),
    ).toEqual([
      ["frontier", ["external", "fire", "grandchild", "mess"]],
      ["blocked", ["root"]],
    ]);

    // Unstarted Factory intake subtasks normalize consistently for both timeline and inspector nesting.
    const intakeParent = task("parent", { state: "ready", blockedBy: ["step"] });
    const intakeStep = task("step", {
      parentId: "parent",
      state: "unstarted",
      triageState: "intake",
    });
    const intakeIndex = listIndex(
      graphIndex({
        ...data,
        nodes: [intakeParent, intakeStep],
        completedNodes: [],
        edges: [edge("step", "parent", "parent"), edge("step", "parent", "blocks")],
      }),
    );
    const intakeNesting = nestedSubtasks(intakeIndex, initialGraphFilter);
    expect(intakeNesting.host.get("step")).toBe("parent");
    expect(openBlockers(intakeParent, intakeIndex, intakeNesting)).toEqual([]);
  });
  it("prefers the first matching workspace and falls back to the first available workspace", () => {
    const repos = ["alpha", "beta"].map((name) => ({
      id: ProjectId.make(name),
      title: name,
      workspaceRoot: "/repo/" + name,
    }));
    expect(matchTaskProject("BETA", repos)).toBe("beta");
    expect(matchTaskProject("/repo/alpha", repos)).toBe("alpha");
    expect(matchTaskProject("beta", [...repos, { ...repos[1]!, id: ProjectId.make("copy") }])).toBe(
      "beta",
    );
    expect(matchTaskProject(null, repos)).toBe("alpha");
    expect(matchTaskProject("beta", repos, repos[0]!.id)).toBe("alpha");
    expect(matchTaskProject("beta", repos, ProjectId.make("archived"))).toBe("beta");
    expect(matchTaskProject("missing", repos)).toBe("alpha");
    expect(matchTaskProject(null, [])).toBeNull();
    expect(matchTaskProject(null, repos.slice(1))).toBe("beta");
  });
  describe("Factory and Personal worlds", () => {
    const personal: GraphFilter = { ...initialGraphFilter, domainScope: "personal" };
    const ids = (data: FactoryGraphResponse, filter: GraphFilter) =>
      graphLayers(data, graphIndex(data), filter)
        .flatMap((l) => l.rows.flat().map((n) => n.id))
        .sort();
    function legacy(id: string, patch: Partial<Task> = {}): Task {
      const { domain: _, ...node } = task(id, patch);
      return node;
    }
    function worlds(): FactoryGraphResponse {
      return {
        ...graph(),
        primaryOwner: "alice",
        completedNodes: [
          task("f-done", { domain: "factory", doneAt: stamp, status: "done", project: "Core" }),
          task("p-done", { domain: "personal", doneAt: stamp, status: "done" }),
        ],
        nodes: [
          task("f-build", { domain: "factory", kind: "lever", project: "Core" }),
          task("f-queue", { domain: "factory", project: " merge queue " }),
          task("f-queue-2", { domain: "factory", project: "Merge Queue" }),
          task("f-research", { domain: "factory", project: "R&D", triageState: "parked" }),
          task("f-loose", { domain: "factory", project: "  " }),
          // A server from before the two worlds reports no domain.
          legacy("f-incident", { kind: "incident" }),
          legacy("p-legacy"),
          task("p-goal", { domain: "personal", kind: "goal", project: "Core" }),
          task("p-solo", { domain: "personal" }),
          task("p-errand", { domain: "personal", kind: "errand", triageState: "intake" }),
          task("p-mate", { domain: "personal", owner: "bob" }),
          task("f-mate", { domain: "factory", owner: "bob" }),
          task("p-mate-far", { domain: "personal", owner: "bob" }),
        ],
        edges: [
          edge("f-done", "p-goal"),
          edge("f-build", "p-goal"),
          edge("f-build", "p-goal", "parent"),
          edge("f-queue", "p-goal", "retires"),
          edge("p-solo", "p-goal"),
          edge("p-mate", "p-solo"),
          edge("f-mate", "p-solo"),
          edge("p-mate-far", "f-build"),
        ],
        leverageRanking: ["f-build"],
      };
    }
    it("opens on Factory and never shows a personal goal or task there, even one that Factory work unlocks", () => {
      const data = worlds();
      expect(initialGraphFilter.domainScope).toBe("factory");
      expect(ids(data, initialGraphFilter)).toEqual([
        "f-build",
        "f-done",
        "f-incident",
        "f-loose",
        "f-queue",
        "f-queue-2",
        "f-research",
      ]);
      const everyone = ids(data, { ...initialGraphFilter, allOwners: true });
      expect(everyone).toContain("f-mate");
      expect(everyone.filter((id) => id.startsWith("p-"))).toEqual([]);
    });
    it("shows only personal goals, tasks and blockers in Personal", () => {
      const data = worlds();
      expect(ids(data, personal)).toEqual([
        "p-done",
        "p-errand",
        "p-goal",
        "p-legacy",
        "p-mate",
        "p-solo",
      ]);
      const everyone = ids(data, { ...personal, allOwners: true });
      expect(everyone).toContain("p-mate-far");
      expect(everyone.filter((id) => id.startsWith("f-"))).toEqual([]);
      // A Factory cluster left selected does not filter the other world.
      expect(ids(data, { ...personal, cluster: "R&D" })).toEqual(ids(data, personal));
    });
    it("keeps a teammate's task out of a world where it touches none of the owner's tasks", () => {
      const data = worlds();
      const index = graphIndex(data);
      // Each one links only to a task in the other world.
      expect(visibleTask(index.tasks.get("f-mate")!, index, initialGraphFilter)).toBe(false);
      expect(visibleTask(index.tasks.get("p-mate-far")!, index, personal)).toBe(false);
      expect(visibleTask(index.tasks.get("p-mate")!, index, personal)).toBe(true);
    });
    it("draws no connector between the two worlds", () => {
      const data = worlds();
      const index = graphIndex(data);
      for (const filter of [initialGraphFilter, personal]) {
        const layout = graphLayout(graphLayers(data, index, filter), index, 960);
        for (const { edge: link } of layout.connectors)
          expect(link.from.slice(0, 2)).toBe(link.to.slice(0, 2));
      }
    });
    it("reports the distinct Factory prerequisites of a personal task and how many are done", () => {
      const index = graphIndex(worlds());
      const progress = linkedFactoryProgress(index.tasks.get("p-goal")!, index)!;
      expect(progress.nodes.map((n) => n.id)).toEqual(["f-done", "f-build", "f-queue"]);
      expect(progress).toMatchObject({ total: 3, done: 1 });
      expect(linkedFactoryLabel(progress)).toBe("Factory 1/3");
      expect(linkedFactoryLabel({ done: 3, total: 3 })).toBe("Factory ready");
      // A teammate's Factory task counts. A personal prerequisite does not.
      expect(linkedFactoryProgress(index.tasks.get("p-solo")!, index)).toMatchObject({
        total: 1,
        done: 0,
      });
      // Tasks with no Factory prerequisite, and Factory tasks themselves, carry no badge.
      expect(linkedFactoryProgress(index.tasks.get("p-errand")!, index)).toBeNull();
      expect(linkedFactoryProgress(index.tasks.get("p-mate")!, index)).toBeNull();
      expect(linkedFactoryProgress(index.tasks.get("f-build")!, index)).toBeNull();
      expect(linkedFactoryProgress(index.tasks.get("f-incident")!, index)).toBeNull();
    });
    it("lists open Factory clusters by size then name, excluding completed tasks and blank projects", () => {
      const index = graphIndex(worlds());
      const pinned = [
        { name: "Pipeline", count: 0 },
        { name: "Customer Incidents", count: 0 },
      ];
      const all = [
        ...pinned,
        { name: "merge queue", count: 2 },
        { name: "Core", count: 1 },
        { name: "R&D", count: 1 },
      ];
      expect(factoryClusters(index, initialGraphFilter)).toEqual(all);
      expect(factoryClusters(index, { ...initialGraphFilter, cluster: "R&D" })).toEqual(all);
      // The list is the same from the Personal tab, and a personal task's project is no cluster.
      expect(factoryClusters(index, personal)).toEqual(all);
      expect(factoryClusters(index, { ...initialGraphFilter, includeParked: false })).toEqual(
        all.slice(0, 4),
      );
      expect(factoryClusters(index, { ...initialGraphFilter, query: "queue-2" })).toEqual([
        ...pinned,
        { name: "Merge Queue", count: 1 },
      ]);
      expect(factoryClusters(graphIndex(graph()), initialGraphFilter)).toEqual(pinned);
    });
    it("groups Factory incident follow-ups under one pin after Pipeline", () => {
      const data: FactoryGraphResponse = {
        ...graph(),
        nodes: [
          task("follow-up", { domain: "factory", project: "Customer Incidents" }),
          task("fix", { project: " customer INCIDENTS " }),
          task("note", { domain: "personal", project: "Customer Incidents" }),
          task("gate", { project: "Pipeline" }),
        ],
        edges: [],
      };
      const index = graphIndex(data);
      expect(factoryClusters(index, initialGraphFilter)).toEqual([
        { name: "Pipeline", count: 1 },
        { name: "Customer Incidents", count: 2 },
      ]);
      expect([...index.tasks.values()].filter(inCustomerIncidents).map((t) => t.id)).toEqual([
        "follow-up",
        "fix",
      ]);
      expect(ids(data, { ...initialGraphFilter, cluster: customerIncidentsCluster })).toEqual([
        "fix",
        "follow-up",
      ]);
    });
    it("pins Pipeline ahead of larger clusters and marks only its open P0 and Blocking tasks", () => {
      const data: FactoryGraphResponse = {
        ...graph(),
        completedNodes: [task("shipped", { project: "Pipeline", status: "done", doneAt: stamp })],
        nodes: [
          task("core-1", { project: "Core" }),
          task("core-2", { project: "Core" }),
          task("replay", { project: " pipeline ", priority: "p2", effectivePriority: "p2" }),
          task("review", {
            project: "Pipeline",
            priority: "p1",
            title: "Blocking: review PR #151",
          }),
          task("gate", { project: "Pipeline" }),
          task("note", { project: "Pipeline", domain: "personal" }),
          task("elsewhere", { project: "Core", title: "Blocking the release" }),
        ],
        edges: [],
      };
      const index = graphIndex(data);
      expect(factoryClusters(index, initialGraphFilter)).toEqual([
        { name: "Pipeline", count: 3 },
        { name: "Customer Incidents", count: 0 },
        { name: "Core", count: 3 },
      ]);
      const marked = [...index.tasks.values()].filter(pipelineBlocking).map((t) => t.id);
      expect(marked).toEqual(["review", "gate"]);
      expect([...index.tasks.values()].filter(inPipeline).map((t) => t.id)).toEqual([
        "shipped",
        "replay",
        "review",
        "gate",
      ]);
    });
    it("filters the Factory graph to one cluster", () => {
      const data = worlds();
      const cluster = (name: string | null) => ids(data, { ...initialGraphFilter, cluster: name });
      expect(cluster("Core")).toEqual(["f-build", "f-done"]);
      expect(cluster(" MERGE QUEUE")).toEqual(["f-queue", "f-queue-2"]);
      expect(cluster("Billing")).toEqual([]);
      expect(cluster(null)).toEqual(ids(data, initialGraphFilter));
      expect(cluster("  ")).toEqual(ids(data, initialGraphFilter));
    });
    it("counts the open tasks of each world under the other filters", () => {
      const index = graphIndex(worlds());
      expect(domainCounts(index, initialGraphFilter)).toEqual({ factory: 6, personal: 5 });
      expect(domainCounts(index, { ...personal, cluster: "Core" })).toEqual({
        factory: 6,
        personal: 5,
      });
      expect(domainCounts(index, { ...initialGraphFilter, query: "goal" })).toEqual({
        factory: 0,
        personal: 1,
      });
    });
    it("reveals a task by switching to its world and keeping the filters that still show it", () => {
      const index = graphIndex(worlds());
      const at = (id: string) => index.tasks.get(id)!;
      const current: GraphFilter = { ...initialGraphFilter, includeParked: false, cluster: "Core" };
      expect(revealFilter(at("f-build"), index, current)).toBe(current);
      expect(revealFilter(at("p-goal"), index, current)).toEqual({
        ...current,
        domainScope: "personal",
        cluster: null,
      });
      expect(revealFilter(at("f-queue"), index, current)).toEqual({ ...current, cluster: null });
      // A filter that hides the task gives way to a fresh one in the task's world.
      expect(revealFilter(at("f-research"), index, { ...personal, includeParked: false })).toEqual(
        initialGraphFilter,
      );
      expect(revealFilter(at("p-solo"), index, { ...initialGraphFilter, query: "build" })).toEqual(
        personal,
      );
      expect(revealFilter(at("p-mate-far"), index, initialGraphFilter)).toEqual({
        ...personal,
        allOwners: true,
      });
      for (const id of ["p-goal", "p-mate-far", "f-research", "f-mate"])
        expect(visibleTask(at(id), index, revealFilter(at(id), index, current))).toBe(true);
    });
  });
});
