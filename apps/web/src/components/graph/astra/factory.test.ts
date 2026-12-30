import { taskRosterKey } from "@t3tools/client-runtime/state/focus";
import { graphIndex, type Task } from "@t3tools/client-runtime/state/task-graph";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryGraphResponse,
  type FactoryHealth,
  type FactoryTaskSearchMatch,
} from "@t3tools/contracts/factory";
import { describe, expect, it } from "vite-plus/test";
import { autonomyAction, autonomyOf, factoryStats, matchesBoard, ownership } from "./factory";
import { buildFlow, searchMatchesFor, type AstraFilter, type Flow } from "./flow";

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
    task("raised", { autonomy: "auto", escalated: true, state: "waiting_human", lane: "repair" }),
    task("mine", { autonomy: "human", lane: "product" }),
    task("urgent", { autonomy: "human", priority: "p0", effectivePriority: "p0" }),
    task("robot", { autonomy: "auto", lane: "repair", threadStatus: "running" }),
    task("waiting", { autonomy: "auto", lane: "product" }),
    task("shipped", { autonomy: "auto", threadStatus: "proving" }),
    task("chore", { domain: "personal", autonomy: "human" }),
    task("old", { autonomy: "auto", status: "done", doneAt: stamp }),
  ];

  it("keeps decisions and owned work apart from active turns and the auto queue", () => {
    const data = graph([
      ...nodes,
      task("chat", { state: "running", autonomy: "auto", origin: { kind: "chat" } }),
      task("seat", { state: "sleeping", autonomy: "auto" }),
      task("intake", {
        state: "unstarted",
        autonomy: "auto",
        triageState: "intake",
        project: "Inbox",
      }),
      task("nap", { state: "sleeping", autonomy: "auto" }),
      task("release", { state: "waiting_release", autonomy: "auto" }),
    ]);
    const built = buildFlow(
      data,
      graphIndex(data),
      filter,
      Date.parse(stamp),
      new Set([taskRosterKey("seat")]),
    );
    expect(built.counts.factory).toBe(11);
    expect(built.clusters).toContainEqual({ name: "Inbox", count: 1 });
    expect(
      built.sections.map(({ group, rows }) => [group, rows.map((row) => row.entry.task.id)]),
    ).toEqual([
      ["needs_you", ["raised"]],
      ["crafts", ["urgent", "mine"]],
      // A lineup seat or a chat origin does not make autonomous work a person's own.
      ["active", ["robot", "shipped", "chat", "seat", "nap", "release"]],
      ["auto", ["waiting", "intake"]],
      ["done", ["old"]],
    ]);
  });

  const lines = (rows: Flow["sections"][number]["rows"]) =>
    rows.map((row) => [row.parent, row.entry.task.id, row.depth]);

  it("folds a dependency chain on its own, nests joins once and keeps cycles", () => {
    const tasks = [
      task("a", { state: "running", autonomy: "auto" }),
      task("b"),
      task("finished", { status: "done", doneAt: stamp }),
      task("left", { autonomy: "auto", blockedBy: ["a"] }),
      task("right", { autonomy: "auto", blockedBy: ["b"] }),
      task("join", { autonomy: "auto", blockedBy: ["left", "left", "right", "finished"] }),
      task("next", { autonomy: "auto", blockedBy: ["join"] }),
      task("loop", { autonomy: "auto", blockedBy: ["back"] }),
      task("back", { autonomy: "auto", blockedBy: ["loop"] }),
    ];
    const { sections } = flow(tasks);
    expect(sections.map(({ group, rows }) => [group, lines(rows)])).toEqual([
      ["crafts", [[undefined, "b", 0]]],
      ["active", [[undefined, "a", 0]]],
      ["auto", []],
      ["done", [[undefined, "finished", 0]]],
    ]);
    const auto = sections.find(({ group }) => group === "auto")!;
    expect(lines(auto.waitingRows)).toEqual([
      [undefined, "left", 0],
      ["left", "join", 1],
      ["join", "next", 2],
      [undefined, "right", 0],
      ["right", "join", 1],
      [undefined, "loop", 0],
      ["loop", "back", 1],
      ["back", "loop", 2],
    ]);
    expect([auto.count, auto.waitingCount]).toEqual([6, 6]);
    expect(flow(tasks).entries.get("join")?.blockers).toEqual(["left", "right"]);
    expect(flow(tasks, { query: "join" }).searchResults?.direct[0]?.entry).toMatchObject({
      dependencyWaiting: true,
      group: "auto",
    });
  });

  it("folds a healthy wait into the queue but never one a person has to act on", () => {
    const blockedBy = ["phase-1"];
    const data = graph([
      task("phase-1", { state: "running", autonomy: "auto" }),
      task("phase-2", { state: "ready", autonomy: "auto", blockedBy }),
      task("queued", { state: "ready", autonomy: "auto" }),
      task("mine", { state: "ready", autonomy: "human", blockedBy }),
      task("seat", { state: "ready", autonomy: "human", blockedBy }),
      task("chat", { state: "ready", autonomy: "auto", origin: { kind: "chat" }, blockedBy }),
      task("asks", { state: "waiting_human", autonomy: "auto", blockedBy }),
      task("mess", { state: "waiting_human", pauseKind: "mess_report", blockedBy }),
      task("raised", { state: "ready", autonomy: "auto", escalated: true, blockedBy }),
      task("chore", { domain: "personal", blockedBy }),
    ]);
    const build = (domainScope: AstraFilter["domainScope"]) =>
      buildFlow(
        data,
        graphIndex(data),
        { ...filter, domainScope },
        Date.parse(stamp),
        new Set([taskRosterKey("seat")]),
      );
    const built = build("factory");
    const home = (rows: Flow["sections"][number]["rows"], group: string) =>
      rows.filter((row) => row.entry.group === group).map((row) => row.entry.task.id);
    expect(
      built.sections.map(({ group, rows, waitingRows, count, waitingCount }) => [
        group,
        home(rows, group),
        waitingRows.map((row) => row.entry.task.id),
        count,
        waitingCount,
      ]),
    ).toEqual([
      ["needs_you", ["asks", "mess", "raised"], [], 3, 0],
      ["crafts", [], ["mine", "seat"], 2, 2],
      ["active", ["phase-1"], [], 1, 0],
      ["auto", ["queued"], ["phase-2", "chat"], 3, 2],
    ]);
    // No waiting task hangs off its blocker in another section either.
    expect(
      built.sections.flatMap(({ rows }) => rows).filter((row) => row.entry.dependencyWaiting),
    ).toEqual([]);
    expect(built.entries.get("phase-2")?.dependencyWaiting).toBe(true);
    expect(built.entries.get("asks")?.dependencyWaiting).toBe(false);
    const personal = build("personal").sections[0]!;
    expect([personal.group, personal.rows, lines(personal.waitingRows)]).toEqual([
      "personal",
      [],
      [[undefined, "chore", 0]],
    ]);
  });

  it("keeps a waiting subtask under its visible parent and live subtasks out of the fold", () => {
    const parent = (from: string, to: string) => ({ from, to, kind: "parent" as const });
    const built = flow(
      [
        task("open", { state: "running", autonomy: "auto" }),
        task("step", { state: "ready", autonomy: "auto", parentId: "open", blockedBy: ["gate"] }),
        task("gate", { state: "running", autonomy: "auto" }),
        task("later", { state: "ready", autonomy: "auto", blockedBy: ["gate"] }),
        task("part", { state: "ready", autonomy: "auto", parentId: "later", blockedBy: ["gate"] }),
        task("asks", { state: "waiting_human", autonomy: "auto", parentId: "later" }),
      ],
      {},
      { edges: [parent("step", "open"), parent("part", "later"), parent("asks", "later")] },
    );
    expect(
      built.sections.map(({ group, rows, waitingRows }) => [
        group,
        lines(rows),
        lines(waitingRows),
      ]),
    ).toEqual([
      ["needs_you", [[undefined, "asks", 0]], []],
      [
        "active",
        [
          [undefined, "open", 0],
          ["open", "step", 1],
          [undefined, "gate", 0],
        ],
        [],
      ],
      [
        "auto",
        [],
        [
          [undefined, "later", 0],
          ["later", "part", 1],
        ],
      ],
    ]);

    // Completed and parked subtasks nested under a waiting parent do not inflate waitingCount.
    const withHistory = flow(
      [
        task("gate", { state: "running", autonomy: "auto" }),
        task("later", { state: "ready", autonomy: "auto", blockedBy: ["gate"] }),
        task("done-part", {
          state: "done",
          status: "done",
          doneAt: stamp,
          autonomy: "auto",
          parentId: "later",
        }),
        task("parked-part", {
          state: "parked",
          triageState: "parked",
          autonomy: "auto",
          parentId: "later",
        }),
      ],
      {},
      { edges: [parent("done-part", "later"), parent("parked-part", "later")] },
    );
    const auto = withHistory.sections.find(({ group }) => group === "auto")!;
    expect([auto.count, auto.waitingCount]).toEqual([1, 1]);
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
    expect(built.sections.map((section) => [section.group, section.count])).toEqual([
      ["active", 2],
      ["auto", 1],
      ["done", 1],
    ]);
    expect(built.owners).toEqual({ human: 2, auto: 3, escalated: 1 });
    expect([...built.lanes]).toEqual([
      ["repair", 1],
      ["product", 1],
    ]);
  });

  it("shows only escalations under the Escalated filter", () => {
    const built = flow(nodes, { owner: "escalated" });
    expect([...built.entries.keys()]).toEqual(["raised"]);
    expect(built.entries.get("raised")?.ownership).toBe("escalated");
  });

  it("combines a lane with an owner", () => {
    const built = flow(nodes, { lane: "repair" });
    expect([...built.entries.keys()].toSorted()).toEqual(["raised", "robot"]);
    expect(built.owners).toEqual({ human: 0, auto: 1, escalated: 1 });
    expect([...flow(nodes, { lane: "repair", owner: "auto" }).entries.keys()]).toEqual(["robot"]);
  });

  it("gives a matching subtask its own card when its parent does not match", () => {
    const family = [
      task("parent", { autonomy: "human" }),
      task("child", { autonomy: "auto", escalated: true, parentId: "parent" }),
    ];
    const edges = [{ from: "child", to: "parent", kind: "parent" as const }];
    expect(
      flow(family, {}, { edges }).sections[0]?.rows.map((row) => [row.entry.task.id, row.depth]),
    ).toEqual([
      ["parent", 0],
      ["child", 1],
    ]);
    expect([...flow(family, { owner: "escalated" }, { edges }).entries.keys()]).toEqual(["child"]);
  });

  it("leaves Personal alone: no owner axis, no split, and no stale owner filter", () => {
    const built = flow(nodes, { domainScope: "personal", owner: "auto", lane: "repair" });
    expect([...built.entries.keys()]).toEqual(["chore"]);
    expect(built.sections[0]?.group).toBe("personal");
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
    expect(flow(nodes, {}, { factoryHealth: health }).entries.get("robot")?.eligible).toBe(false);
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
});

describe("board search", () => {
  const now = Date.parse(stamp);
  const search = (
    nodes: Task[],
    query: string,
    matches: Record<string, FactoryTaskSearchMatch> = {},
    next: Partial<AstraFilter> = {},
  ) => {
    const data = graph(nodes);
    const built = buildFlow(
      data,
      graphIndex(data),
      { ...filter, ...next, query },
      now,
      undefined,
      matches,
      now,
    );
    return built.searchResults!;
  };
  const ids = (rows: readonly { entry: { task: Task } }[]) => rows.map((row) => row.entry.task.id);

  it("leaves the grouped board alone until there is a query", () => {
    expect(flow([task("a")]).searchResults).toBeUndefined();
    expect(flow([task("a")], { query: "  " }).searchResults).toBeUndefined();
  });

  it("ranks a finished task named for the query above open work that only mentions it", () => {
    const { direct, content } = search(
      [
        task("mention", { description: "Follow the rollout checklist before merging." }),
        task("typed", { title: "Checklist for the rollout" }),
        task("exact", { title: "Rollout checklist", status: "done", state: "done", doneAt: stamp }),
        task("unrelated", { title: "Billing export" }),
      ],
      "rollout checklist",
    );
    expect(ids(direct)).toEqual(["exact", "typed", "mention"]);
    expect(content).toEqual([]);
    expect([direct[0]!.ranges.at(0)?.start, direct[0]!.ranges.at(-1)?.end]).toEqual([0, 17]);
    expect(direct[0]!.hint).toBeUndefined();
    expect(direct[0]!.entry.group).toBe("done");
    expect(direct[2]!.ranges).toEqual([]);
    expect(direct[2]!.hint).toMatchObject({ field: "description", label: "Brief" });
  });

  it("keeps a task the server found by its chat or ledger, ranked after the direct matches", () => {
    const matches = {
      said: { source: "user", snippet: "Rotate the signing key today.", quality: 1 },
      noted: { source: "ledger", label: "Decision", snippet: "Rotate the signing key monthly." },
      replied: { source: "assistant", snippet: "The signing key is rotated." },
      named: { source: "assistant", snippet: "Signing key rotation is done." },
      gone: { source: "user", snippet: "A signing key for a task that is not loaded." },
    } as const;
    const { direct, content } = search(
      [
        task("replied", { title: "Restart workers" }),
        task("noted", { title: "Security review" }),
        task("named", { title: "Signing key rotation" }),
        task("said", { title: "Harden releases" }),
        task("unrelated", { title: "Billing export" }),
      ],
      "signing key",
      matches,
    );
    expect(ids(direct)).toEqual(["named"]);
    expect(direct[0]).toMatchObject({ content: false, serverMatch: matches.named });
    expect(ids(content)).toEqual(["said", "noted", "replied"]);
    expect(content.map((row) => [row.hint?.field, row.hint?.label, row.content])).toEqual([
      ["user", "You", true],
      ["ledger", "Decision", true],
      ["assistant", "Assistant", true],
    ]);
    const said = content[0]!.hint!.ranges;
    expect([said.at(0)?.start, said.at(-1)?.end]).toEqual([11, 22]);
  });

  it("counts the other tab's matches only when this one has none", () => {
    const nodes = [
      task("work", { title: "Passport scanner" }),
      task("trip", { title: "Renew the passport", domain: "personal" }),
      task("visa", { title: "Visa photos", domain: "personal" }),
    ];
    const chat = { visa: { source: "user", snippet: "Bring the passport too." } } as const;
    expect(search(nodes, "passport")).toMatchObject({
      otherDomain: "personal",
      otherDomainCount: 0,
    });
    const empty = search(nodes, "passport", chat, { cluster: "Elsewhere" });
    expect(ids(empty.direct)).toEqual([]);
    // The cluster belongs to this tab, so it does not narrow the other one.
    expect(empty).toMatchObject({ otherDomain: "personal", otherDomainCount: 2 });
    expect(search(nodes, "scanner", {}, { domainScope: "personal" })).toMatchObject({
      otherDomain: "factory",
      otherDomainCount: 1,
    });
  });

  it("uses the server's hits only while they answer a query the box still holds part of", () => {
    const matches = { a: { source: "user" as const, snippet: "signing key" } };
    const state = { matches, loading: false, query: "signing k" };
    expect(searchMatchesFor("signing key", state)).toBe(matches);
    expect(searchMatchesFor("Signing", state)).toBe(matches);
    expect(searchMatchesFor("billing", state)).toBeUndefined();
    expect(searchMatchesFor("", state)).toBeUndefined();
    expect(searchMatchesFor("signing", { ...state, query: "" })).toBeUndefined();
    expect(searchMatchesFor("signing", undefined)).toBeUndefined();
  });
});
