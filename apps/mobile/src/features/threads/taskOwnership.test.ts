import type { FactorySlice } from "@t3tools/client-runtime/state/factory-overview";
import {
  graphIndex,
  initialGraphFilter,
  listIndex,
  openBlockers,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FactoryGraphAction,
  type FactoryTurn,
  type FactoryGraphResponse,
} from "@t3tools/contracts/factory";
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
  tapChat,
  turnDestination,
} from "./factoryRun";
import { buildFlow, flowNesting, searchMatchesFor, type SearchMatches } from "./taskGraphFlow";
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
  slice?: FactorySlice,
  domainScope: "factory" | "personal" = "factory",
) {
  const built = buildFlow(
    data,
    graphIndex(data),
    { ...initialGraphFilter, allOwners: true, domainScope, slice: slice ?? null },
    Date.parse(stamp),
  );
  return { ...built, ids: [...built.cards.keys()].toSorted() };
}

it("filters the graph to one slice and counts each chip", () => {
  const data = graph(
    [
      task("mine", { autonomy: "human" }),
      task("robot", { autonomy: "auto", mode: "ship" }),
      // An older server sends no autonomy, so the mode decides.
      task("legacy-robot", { mode: "ship" }),
      task("unsorted", { autonomy: "unclassified" }),
      task("parent", { autonomy: "auto" }),
      task("building", { autonomy: "auto", state: "running" }),
      task("releasing", { autonomy: "auto", state: "waiting_release" }),
      // A subtask normally nests in its parent, which would hide it from the Needs you chip.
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
  expect(all.sliceCounts).toEqual({ needs_you: 2, owned: 2, running: 1, shipping: 1, queued: 3 });
  // The teammate's task counts toward All only, and finished work toward nothing.
  expect(all.sliceTotal).toBe(10);
  expect(all.ids).toContain("shipped");
  expect(all.ids).not.toContain("stuck-child");

  expect(flow(data, "owned").ids).toEqual(["mine", "unsorted"]);
  expect(flow(data, "queued").ids).toEqual(["legacy-robot", "parent", "robot"]);
  expect(flow(data, "running").ids).toEqual(["building"]);
  expect(flow(data, "shipping").ids).toEqual(["releasing"]);
  expect(flow(data, "needs_you").ids).toEqual(["raised-hand", "stuck-child"]);
  // Personal work has no slices, so a filter left over from the Factory tab hides nothing.
  expect(flow(data, "queued", "personal").ids).toEqual(["errand"]);
});

it("opens the latest work chat in every state and resolves each bookmarked turn on its own machine", () => {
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
  expect(runLabel(node)).toBe("Building · turn 2");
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
    expect(showTaskStatus(run, environmentId)).toBe(false);
    expect(currentChat(run, environmentId)).toEqual(ref);
    if (state === "waiting_release") expect(runLabel(run)).toBe("Shipping → Prod");
    const unseen = nodeRun(task("unseen", { state }))!;
    expect(showTaskStatus(unseen, environmentId)).toBe(true);
    expect(currentChat(unseen, environmentId)).toBeNull();
  }
  expect(nodeRun(task("personal", { domain: "personal" }))).toBeNull();
  expect(taskOwner(task("theirs", { autonomy: "human" }), true)).toBe("teammate");
});

it("leads a tap past review chats to the work, and to details when there is no chat to open", () => {
  const chat = (id: string) => ({ environmentId, threadId: ThreadId.make(id) });
  const turn = (turnSeq: number, role: FactoryTurn["role"], patch: Partial<FactoryTurn> = {}) => ({
    id: `turn-${turnSeq}`,
    taskId: "build",
    turnSeq,
    role,
    brief: null,
    threadId: ThreadId.make(`chat-${turnSeq}`),
    environmentId: null,
    threadBookmarkMsgId: null,
    reuseThread: false,
    state: "ended" as const,
    ending: "handoff" as const,
    triggeredBy: null,
    startedAt: stamp,
    endedAt: stamp,
    ...patch,
  });
  const turns = [turn(1, "plan"), turn(2, "execute"), turn(3, "review")];
  const tap = (node: Task) => tapChat(node, graphIndex(graph([node])), environmentId);
  for (const state of [
    "running",
    "waiting_human",
    "sleeping",
    "waiting_release",
    "ready",
    "done",
    "parked",
  ] as const) {
    // The node keeps the chat linked last, which here is the review's.
    expect(tap(task("build", { state, turns, threadId: turns[2]!.threadId }))).toEqual(
      chat("chat-2"),
    );
  }
  const reviewing = task("build", {
    state: "running",
    turns: [...turns.slice(0, 2), turn(3, "review", { state: "active", ending: null })],
  });
  expect(tap(reviewing)).toEqual(chat("chat-2"));
  // The review an agent runs now still belongs to its task.
  expect(
    factoryRuns([], graph([reviewing])).threads.get(scopedThreadKey(chat("chat-3")))?.task.id,
  ).toBe("build");

  expect(tap(task("only-review", { state: "done", turns: [turns[2]!] }))).toEqual(chat("chat-3"));
  expect(tap(task("linked", { state: "sleeping", threadId: ThreadId.make("linked") }))).toEqual(
    chat("linked"),
  );
  expect(tap(task("unstarted", { state: "ready" }))).toBeNull();
  expect(tap(task("theirs", { state: "running", turns, owner: "ben" }))).toBeNull();
  expect(tap(task("errand", { domain: "personal", turns }))).toBeNull();
  // Its chat has to be resumed first, which a tap must not do.
  expect(
    tap(task("settled", { threadId: ThreadId.make("settled"), threadStatus: "settled" })),
  ).toBeNull();
});

it("labels a shipping task by its live delivery phase and falls back without one", () => {
  const shipping = (patch: Partial<Task> = {}) =>
    nodeRun(
      task("ship", { state: "waiting_release", waitFor: { target: "prod_live" }, ...patch }),
    )!;
  for (const [phase, label] of [
    ["review", "Shipping · In Review"],
    ["ci_checks", "Shipping · CI Checks"],
    ["queueing", "Shipping · Queueing"],
    ["merge_queue", "Shipping · Merge Queue"],
    ["rolling_dev", "Shipping · Dev"],
    ["rolling_prod", "Shipping · Prod"],
    ["release_paused", "Shipping · Release Paused"],
  ] as const) {
    expect(runLabel(shipping({ delivery: { phase } }))).toBe(label);
  }
  expect(runLabel(shipping())).toBe("Shipping → Prod");
  expect(runLabel(shipping({ delivery: null }))).toBe("Shipping → Prod");
  const blocked = shipping({ delivery: { phase: "review" }, waitOnTasks: ["other"] });
  expect(runLabel(blocked)).toBe("Waiting on tasks");

  // A live phase is enough to draw the shipping view; only a bare wait needs the full task.
  const bare = shipping({ waitFor: null, turnsTotal: 0 });
  expect(needsRunDetail(bare)).toBe(true);
  expect(needsRunDetail({ ...bare, delivery: { phase: "merge_queue" } })).toBe(false);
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

function search(data: FactoryGraphResponse, query: string, matches?: SearchMatches) {
  const built = buildFlow(
    data,
    graphIndex(data),
    { ...initialGraphFilter, allOwners: true, query },
    Date.parse(stamp),
    matches,
    Date.parse(stamp),
  );
  const ids = (hits: NonNullable<typeof built.searchResults>["direct"]) =>
    hits.map((hit) => hit.card.task.id);
  return {
    ...built,
    direct: ids(built.searchResults!.direct),
    content: ids(built.searchResults!.content),
    hit: (id: string) =>
      [...built.searchResults!.direct, ...built.searchResults!.content].find(
        (candidate) => candidate.card.task.id === id,
      )!,
  };
}

it("leaves the timeline bands alone until there is a query", () => {
  const data = graph([task("open")], [task("shipped", { status: "done", doneAt: stamp })]);
  const plain = flow(data);
  expect(plain.searchResults).toBeUndefined();
  expect(plain.sections.map((section) => section.band)).toEqual(["completed", "frontier"]);
});

it("ranks search results by relevance, so an exact title leads from Done or a low priority", () => {
  const data = graph(
    [
      task("urgent", {
        title: "Tune the retry budget",
        description: "Covers the upload quota path too.",
        priority: "p0",
        effectivePriority: "p0",
      }),
      task("partial", { title: "Raise the upload quota for nightly runs", priority: "p1" }),
      task("unrelated", { title: "Rename the worker pool" }),
    ],
    [
      task("exact", {
        title: "Upload quota",
        status: "done",
        doneAt: "2026-11-01T16:00:00Z",
        priority: "p3",
        effectivePriority: "p3",
      }),
    ],
  );
  const found = search(data, "upload quota");
  expect(found.sections).toEqual([]);
  expect(found.direct).toEqual(["exact", "partial", "urgent"]);
  expect(found.content).toEqual([]);
  expect(found.hit("exact").band).toBe("completed");
  expect(found.hit("exact").ranges).toEqual([
    { start: 0, end: 6 },
    { start: 7, end: 12 },
  ]);
  // A match outside the title names the field and quotes it.
  expect(found.hit("urgent").ranges).toEqual([]);
  expect(found.hit("urgent").hint).toMatchObject({ label: "Brief" });
  // Several words in any order, and a typo, still find the task.
  expect(search(data, "quota nightly").direct).toEqual(["partial"]);
  expect(search(data, "nightly qouta").direct).toEqual(["partial"]);
});

it("keeps a task the server found in a linked chat or ledger, under its own heading", () => {
  const data = graph([
    task("named", { title: "Quota alarm", project: "Billing" }),
    task("chat", { title: "Rename the worker pool", project: "Runners" }),
    task("ledger", { title: "Trim the image", project: "Runners" }),
    task("summary", { title: "Pin the toolchain" }),
    task("other", { title: "Unrelated", domain: "personal" }),
  ]);
  const threadId = ThreadId.make("thread-earlier-turn");
  const matches: SearchMatches = {
    chat: { source: "user", label: "You", snippet: "raise the quota first", threadId, hits: 2 },
    ledger: { source: "ledger", label: "Decision", snippet: "Keep the quota at ten" },
    summary: {
      source: "field",
      field: "acceptance",
      label: "Acceptance",
      snippet: "The quota holds for a week.",
    },
    other: { source: "assistant", label: "Assistant", snippet: "the quota was the limit" },
    gone: { source: "user", snippet: "a quota nobody tracks" },
  };
  // Without the server's hits the local fields find one task.
  expect(search(data, "quota").direct).toEqual(["named"]);

  const found = search(data, "quota", matches);
  // A field the server matched belongs with the task's own matches, not with the chats.
  expect(found.direct).toEqual(["named", "summary"]);
  expect(found.content).toEqual(["chat", "ledger"]);
  expect(found.hit("chat").serverMatch).toMatchObject({ source: "user", threadId });
  expect(found.hit("chat").hint).toMatchObject({ text: "raise the quota first" });
  expect(found.hit("summary").hint).toMatchObject({ label: "Acceptance" });
  // The tabs and cluster chips count the same tasks the list shows.
  expect(found.counts).toEqual({ factory: 4, personal: 1 });
  expect(found.sliceTotal).toBe(4);
  expect(
    Object.fromEntries(
      found.clusters.filter(({ count }) => count > 0).map(({ name, count }) => [name, count]),
    ),
  ).toEqual({ Billing: 1, Runners: 2 });
});

it("drops server hits once the typed query no longer relates to the one they answered", () => {
  const matches: SearchMatches = { a: { source: "user", snippet: "raise the quota" } };
  expect(searchMatchesFor(matches, "quota", "quota")).toBe(matches);
  expect(searchMatchesFor(matches, "quot", " Quota alarm")).toBe(matches);
  expect(searchMatchesFor(matches, "quota alarm", "quo")).toBe(matches);
  expect(searchMatchesFor(matches, "quota", "runner")).toBeUndefined();
  expect(searchMatchesFor(matches, "", "quota")).toBeUndefined();
  expect(searchMatchesFor(matches, "quota", "")).toBeUndefined();
  expect(searchMatchesFor(undefined, "quota", "quota")).toBeUndefined();
});

it("keeps unstarted dependency waits visible, promotes attention children, and formats waiting labels", () => {
  const data = graph([
    task("phase-1", { state: "running", autonomy: "auto" }),
    task("phase-2", {
      state: "unstarted",
      triageState: "intake",
      autonomy: "auto",
      blockedBy: ["phase-1"],
    }),
    task("mess", {
      parentId: "phase-2",
      state: "waiting_human",
      pauseKind: "mess_report",
    }),
    task("fire", {
      parentId: "phase-2",
      state: "running",
      isEmergency: true,
    }),
  ]);
  const built = buildFlow(data, graphIndex(data), initialGraphFilter, Date.parse(stamp));
  expect(
    built.sections.map(({ band, rows }) => [
      band,
      rows.flatMap((row) => row.cards.map((card) => card.task.id)).toSorted(),
    ]),
  ).toEqual([
    ["frontier", ["fire", "mess", "phase-1"]],
    ["blocked", ["phase-2"]],
  ]);
  expect(built.cards.get("phase-2")?.eligible).toBe(false);
  expect(runLabel(nodeRun(task("phase-2", { state: "ready" }))!, 2)).toBe("Waiting on 2");
  expect(runLabel(nodeRun(task("phase-2", { state: "unstarted" }))!, 1)).toBe("Waiting on 1");
  expect(runLabel(nodeRun(task("phase-2", { state: "ready" }))!)).toBe("Ready");

  // Filtered views share the timeline's flat nesting policy with the inspector.
  const filteredData = graph([
    task("parent", { state: "ready", autonomy: "auto", blockedBy: ["child"] }),
    task("child", {
      parentId: "parent",
      state: "unstarted",
      triageState: "intake",
      autonomy: "human",
    }),
  ]);
  const sliceFilter = { ...initialGraphFilter, slice: "queued" as const };
  const filteredIndex = listIndex(graphIndex(filteredData));
  const filteredFlow = buildFlow(
    filteredData,
    graphIndex(filteredData),
    sliceFilter,
    Date.parse(stamp),
  );
  const inspectorNesting = flowNesting(filteredIndex, sliceFilter);
  expect(openBlockers(filteredIndex.tasks.get("parent")!, filteredIndex, inspectorNesting)).toEqual(
    filteredFlow.cards.get("parent")?.blockers,
  );
  expect(filteredFlow.cards.get("parent")?.blockers).toEqual(["child"]);
});
