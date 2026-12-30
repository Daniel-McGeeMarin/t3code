import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDigest, FactoryGraphNode } from "@t3tools/contracts/factory";
import { expect, it } from "vite-plus/test";
import {
  factoryOverview,
  factorySlice,
  factorySlices,
  overviewReport,
  taskAnswers,
  taskStopKey,
} from "./factoryOverview.ts";
import { graphIndex, listIndex } from "./taskGraph.ts";

const at = "2026-12-20T12:00:00.000Z";
const fresh = { status: "fresh", asOf: at } as const;
const task = (id: string, patch: Partial<FactoryGraphNode> = {}) =>
  ({
    id,
    title: id,
    owner: "sam",
    kind: "task",
    domain: "factory",
    priority: "p2",
    effectivePriority: "p2",
    mode: "ship",
    autonomy: "auto",
    status: "open",
    triageState: "placed",
    project: null,
    description: "",
    acceptance: null,
    origin: null,
    deadlineAt: null,
    threadStatus: null,
    unlocksCount: 0,
    unlocksIds: [],
    blockedBy: [],
    parentId: null,
    reportSummary: null,
    updatedAt: at,
    starterPrompt: null,
    contextPacket: null,
    proposedPrereqs: [],
    reportRef: null,
    revision: 1,
    ...patch,
  }) as FactoryGraphNode;

it("puts every open task in one slice, and counts exactly what each slice lists", () => {
  const index = graphIndex({
    environmentId: EnvironmentId.make("factory"),
    primaryOwner: "sam",
    nodes: [
      task("asks", { state: "waiting_human", effectivePriority: "p0" }),
      // A failure outranks a more urgent question.
      task("broke", { state: "waiting_human", pauseKind: "mess_report" }),
      task("mine", { autonomy: "human" }),
      task("theirs", { autonomy: "human", owner: "alex" }),
      task("naps", { state: "sleeping", effectivePriority: "p0" }),
      task("builds", { state: "running", unlocksIds: ["later"] }),
      task("ships", { state: "waiting_release" }),
      task("later", { state: "ready", blockedBy: ["builds"], owner: "alex" }),
      task("next", { state: "ready" }),
      task("shelved", { state: "parked", triageState: "parked" }),
      task("errand", { domain: "personal", autonomy: "human" }),
    ],
    completedNodes: [task("shipped", { state: "done", status: "done", doneAt: at })],
    edges: [{ from: "builds", to: "later", kind: "blocks" }],
    intakeCount: 0,
    leverageRanking: [],
    activeSlots: { used: 0, cap: 4 },
    sources: {
      checkin: fresh,
      pager: fresh,
      threads: fresh,
      workflows: fresh,
      handoffs: fresh,
      outgoing: fresh,
    },
    updatedAt: at,
  });
  const model = factoryOverview(index);
  const ids = (slice: (typeof factorySlices)[number]) => model[slice].map(({ task }) => task.id);
  expect(Object.fromEntries(factorySlices.map((slice) => [slice, ids(slice)]))).toEqual({
    needs_you: ["broke", "asks"],
    owned: ["mine"],
    // A sleeping task holds its place behind the ones an agent works on.
    running: ["builds", "naps"],
    shipping: ["ships"],
    queued: ["next", "later"],
  });
  expect(model).toMatchObject({ waiting: 1, parked: 1 });
  const listed = listIndex(index);
  for (const slice of factorySlices)
    for (const { task } of model[slice]) expect(factorySlice(task, listed)).toBe(slice);
  for (const id of ["theirs", "shelved", "errand", "shipped"])
    expect(factorySlice(listed.tasks.get(id)!, listed)).toBeNull();
});

it("leads the summary with a failure nobody is asked about yet, inside the same height", () => {
  const finished = (taskId: string, doneAt: string) => ({
    taskId,
    title: taskId,
    repo: null,
    lane: null,
    priority: "p2" as const,
    doneOutcome: "merged",
    threadId: null,
    doneAt,
    turnsTotal: 1,
  });
  const mess = (taskId: string) => ({
    kind: "mess_report" as const,
    taskId,
    title: taskId,
    repo: null,
    pauseKind: "mess_report" as const,
    whatBroke: null,
    messSummary: null,
    blastRadius: null,
    threadId: null,
    prNumber: null,
    prUrl: null,
    occurredAt: at,
  });
  const digest = {
    messesAndAlerts: [mess("asked"), mess("settled"), mess("older")],
    shipped: [1, 3, 5].map((hour) => ({
      ...finished(`ship-${hour}`, `2026-12-20T0${hour}:00:00.000Z`),
      mergedSha: null,
      prNumber: null,
      prUrl: null,
      reviewRounds: 1,
    })),
    completedOps: [{ ...finished("op-4", "2026-12-20T04:00:00.000Z"), doneReason: null }],
  } as unknown as FactoryDigest;
  const report = overviewReport(digest, new Set(["asked"]), 5);
  expect(report.messes.map(({ taskId }) => taskId)).toEqual(["settled"]);
  expect(report.receipts.map(({ taskId }) => taskId)).toEqual(["ship-5", "op-4", "ship-3"]);
  expect(report).toMatchObject({ finished: 4, more: 1 });
});

it("letters the answers with the recommended one first, and tells one stop from the next", () => {
  const stopped = {
    id: "task-101",
    humanQuestion: "Which cache?",
    humanOptions: ["Memory", "Disk", "None"],
    humanRecommended: "Disk",
    turnsTotal: 2,
  };
  expect(taskAnswers(stopped)).toEqual([
    { option: "Disk", letter: "A", recommended: true },
    { option: "Memory", letter: "B", recommended: false },
    { option: "None", letter: "C", recommended: false },
  ]);
  expect(taskStopKey({ ...stopped })).toBe(taskStopKey(stopped));
  // The same question after another turn is a new stop, so an old answer does not cover it.
  expect(taskStopKey({ ...stopped, turnsTotal: 3 })).not.toBe(taskStopKey(stopped));
});
