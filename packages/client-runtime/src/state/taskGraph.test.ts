import {
  EnvironmentId,
  ProjectId,
  type FactoryGraphEdge,
  type FactoryGraphResponse,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  graphIndex,
  connectorTileHeight,
  visibleConnectorTiles,
  graphLayers,
  isGoalWithFactoryPrereq,
  defaultGraphZoom,
  graphLayout,
  graphSubject,
  initialGraphFilter,
  landmark,
  leverageLabel,
  matchTaskProject,
  slotUsageLabel,
  taskBand,
  taskChain,
  taskCardLabel,
  taskIcon,
  taskPhase,
  taskPreview,
  type Task,
} from "./taskGraph.ts";

const stamp = "2026-12-14T16:00:00Z";
const environmentId = EnvironmentId.make("machine");
const fresh = { status: "fresh", asOf: stamp } as const;
function task(id: string, patch: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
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
    for (const query of [" GREEN ", "builds", "demo", "nightly", "local", "T-42"])
      expect(results(query)).toEqual(["t-42"]);
    expect(results("remote")).toEqual(["blocker"]);
    expect(results("unknown")).toEqual([]);
    expect(results("")).toEqual(["blocker", "t-42"]);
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
  it("distinguishes borrowed capacity from the owner's personal work", () => {
    expect(slotUsageLabel({ used: 4, cap: 4, incidentBorrowed: 2 })).toBe(
      "2 of 4 personal slots used · 2 reserved for incidents",
    );
    expect(slotUsageLabel({ used: 2, cap: 4 })).toBe("2 of 4 slots in use");
    expect(slotUsageLabel({ used: null, cap: null })).toBeNull();
  });
  it("orders by the effective priority and all incoming links, preserving independent tasks and completed history", () => {
    const data = graph(),
      index = graphIndex(data);
    const layers = graphLayers(data, index, initialGraphFilter);
    expect(layers.map((l) => l.band)).toEqual(["completed", "p0", "p1", "upcoming", "parked"]);
    expect(layers[1]?.rows.map((r) => r.map((n) => n.id))).toEqual([
      ["agent", "solo"],
      ["a", "b"],
      ["joint"],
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
  it("traces both directions without walking from an ancestor into a sibling or inventing shortcuts", () => {
    const index = graphIndex(graph());
    const chain = taskChain(index, "a");
    expect([...chain.nodes].sort()).toEqual([
      "a",
      "agent",
      "future",
      "joint",
      "later",
      "parked",
      "past",
    ]);
    expect(chain.edges.size).toBe(6);
    expect(taskChain(index, "solo").nodes).toEqual(new Set(["solo"]));
    expect(taskChain(index, "missing").edges.size).toBe(0);
    expect(taskChain(index, null).nodes.size).toBe(0);
  });
  it("keeps every task reachable on cyclic data from older servers", () => {
    const original = graph();
    const data = { ...original, edges: [...original.edges, edge("joint", "agent")] };
    const index = graphIndex(data);
    const layout = graphLayout(graphLayers(data, index, initialGraphFilter), index, 400);
    expect(layout.cards.size).toBe(index.tasks.size - 1);
    expect(taskChain(index, "agent").nodes.has("b")).toBe(true);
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
    for (const y of [0, step - 1, step, 13_236, layout.height - viewport]) {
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
      [{ status: "review_pending" }, "review"],
      [{ triageState: "parked" }, "parked"],
      [{ contextPacket: "Brief" }, "starter"],
      [{ blockedBy: ["gate"], starterPrompt: "Start" }, "blocked"],
      [{ status: "done", threadStatus: "running" }, "completed"],
    ] as const)
      expect(taskPhase(task("t", input))).toBe(phase);
    expect(taskBand(task("t", { priority: "p2", effectivePriority: "p0" }))).toBe("p0");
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
  it("filters standalone personal tasks out of Factory graph while keeping personal goals unlocked by Factory prereqs", () => {
    const data: FactoryGraphResponse = {
      ...graph(),
      completedNodes: [],
      nodes: [
        task("f-build", { domain: "factory", kind: "lever" }),
        task("p-goal", { domain: "personal", kind: "goal" }),
        task("p-solo", { domain: "personal", kind: "task" }),
      ],
      edges: [edge("f-build", "p-goal", "blocks")],
      leverageRanking: ["f-build"],
    };
    const idx = graphIndex(data);
    expect(isGoalWithFactoryPrereq(idx.tasks.get("p-goal")!, idx)).toBe(true);
    expect(isGoalWithFactoryPrereq(idx.tasks.get("p-solo")!, idx)).toBe(false);
    const factoryOnlyIds = graphLayers(data, idx, initialGraphFilter).flatMap((l) =>
      l.rows.flat().map((n) => n.id),
    );
    expect(factoryOnlyIds).toEqual(["f-build", "p-goal"]);
    const allIds = graphLayers(data, idx, { ...initialGraphFilter, domainScope: "all" }).flatMap(
      (l) => l.rows.flat().map((n) => n.id),
    );
    expect(allIds).toEqual(["f-build", "p-solo", "p-goal"]);
  });
});
