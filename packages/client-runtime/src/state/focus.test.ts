import {
  canDismissIncident,
  type FactoryOpsStrip,
  type FactoryTaskSnapshot,
  type FocusIncident,
  type FocusItem,
} from "@t3tools/contracts/factory";
import {
  DEFAULT_FACTORY_ROSTER_SETTINGS,
  decodeSparseServerSettings,
  encodeSparseServerSettings,
} from "@t3tools/contracts/settings";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createTaskLinkAtoms } from "./taskLinks.ts";
import { describe, expect, it } from "vite-plus/test";
import { previewThreads } from "../threadRowPreviewThreads.ts";
import {
  latestFactoryChatStart,
  matchesGraphAction,
  readFocusServer,
  FocusRequestError,
} from "./factory.ts";
import {
  addToRoster,
  boardRoster,
  factoryRosterServer,
  lineupChange,
  factoryRegeneration,
  pinToQueueTop,
  unpinFromQueue,
  reorderQueuePinned,
  lineupAttentionState,
  fillRoster,
  isThreadMutedByRoster,
  removeFromRoster,
  resizeRoster,
  resolveFactoryRoster,
  rosterHasOpenSlot,
  rosterWrite,
  selectChatThreads,
  isFactoryManagerThread,
  selectFocus,
  taskRosterKey,
  threadRosterKey,
  selectPersonalTasks,
  focusBadgeLabel,
  focusLanes,
  focusRowKey,
  focusRowLabel,
  focusShelfStatus,
  isFactoryThread,
  isFocusTaskRow,
  isFocusThreadRow,
  settlementTask,
  taskPriorityTag,
  supportsFocus,
  canStartFactoryChat,
  focusCountdown,
  createFocusInterruptTracker,
  preferredGraphEnvironment,
  defaultFocusExpansion,
  visibleFocusRows,
  pendingDecisions,
  threadActions,
  type FocusRow,
  type FocusScopedProject,
  type FocusServer,
  type FocusThreadRow,
} from "./focus.ts";
import {
  customerWatchSummary,
  findWatchItem,
  groupWatchByPhase,
  selectWatchCoverage,
  selectWatchHealth,
  watchBottomLine,
  watchClock,
  watchStartedAt,
  watchHealthLabel,
  createWatchTransitionTracker,
  selectCustomerWatch,
  selectCustomerWatchHistory,
} from "./warRoom.ts";

const rowId = (row: FocusRow) => (row.kind === "task" ? row.nodeId : row.thread.id);
const lineup = DEFAULT_FACTORY_ROSTER_SETTINGS;
const lockedRoster = (...locked: string[]) => ({
  ...lineup,
  size: Math.max(4, locked.length),
  locked,
});
const chatKey = (id: string, environmentId: string = "one") => `thread:${environmentId}:${id}`;

const now = "2026-12-14T10:23:00.000Z";
const a = EnvironmentId.make("one"),
  b = EnvironmentId.make("two");
const sample = previewThreads({
  environmentId: a,
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(now),
  random: null,
})[0]!.thread;
const shell = (id: string, environmentId = a, isFactory = true) => ({
  ...sample,
  environmentId,
  id: ThreadId.make(id),
  isFactory,
  runtime: null,
  pinnedAt: null,
  latestRun: null,
  latestUserAuthoredMessageAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  snoozedUntil: null,
});
function item(id: string, kind: FocusItem["kind"], environmentId = a): FocusItem {
  return {
    id,
    kind,
    environmentId,
    source: kind === "incident" ? "pager" : "threads",
    threadId: ThreadId.make(id),
    title: id,
    revision: "1",
    options:
      kind === "incident"
        ? [{ id: "undo", label: "Undo", recommended: false, requireReason: true }]
        : [],
    recommendation: "Review",
    consequenceOfDelay: "",
    incidentId: kind === "incident" ? id : null,
    deadlineAt: null,
  };
}
const fresh = { status: "fresh", asOf: now } as const;
function board(environmentId = a, needsYou: readonly FocusItem[] = []): FactoryOpsStrip {
  return {
    environmentId,
    needsYou,
    updatedAt: now,
    incidents: needsYou
      .filter((item) => item.incidentId)
      .map((item) => ({
        id: item.id,
        title: item.title,
        whatBroke: item.title,
        generation: item.id,
        priority: "p0",
        evidenceRev: 1,
        startedAt: now,
        closedAt: null,
        state: "OPEN",
        mitigations: [],
      })),
    activeSlots: { items: [], used: 0, cap: 2 },
    sources: {
      pager: fresh,
      checkin: fresh,
      threads: fresh,
      workflows: fresh,
      handoffs: fresh,
      outgoing: fresh,
    },
  };
}
it("uses Factory lineup, queue pins, and lineup size from board.factoryBoard and sends only task ids", () => {
  const local = {
    ...DEFAULT_FACTORY_ROSTER_SETTINGS,
    size: 2,
    locked: ["node:old"],
    queuePinned: ["node:stale"],
  };
  const fromBoard = (lineup: string[], queuePinned: string[] = [], lineupSize?: number) =>
    boardRoster(local, {
      ...board(),
      factoryBoard: {
        running: [],
        needsYou: [],
        lineup,
        queuePinned,
        ...(lineupSize !== undefined ? { lineupSize } : {}),
      },
    });
  const before = fromBoard(["second", "first"], ["pin-a", "pin-b"], 6);
  expect(before.locked).toEqual(["node:second", "node:first"]);
  expect(before.queuePinned).toEqual(["node:pin-a", "node:pin-b"]);
  expect(before.size).toBe(6);
  const after = fromBoard([], ["pin-b"], 5);
  expect(after.locked).toEqual([]);
  expect(after.queuePinned).toEqual(["node:pin-b"]);
  expect(after.size).toBe(5);
  const edit = lineupChange(a, before, after);
  expect(edit).toEqual({
    environmentId: a,
    action: "set_lineup",
    size: 5,
    before: ["second", "first"],
    after: [],
    queuePinnedBefore: ["pin-a", "pin-b"],
    queuePinnedAfter: ["pin-b"],
  });
  expect(matchesGraphAction(edit, { environmentId: a, nodeId: null })).toBe(true);
  expect(boardRoster(local, null).locked).toEqual([]);
  expect(boardRoster(local, null).queuePinned).toEqual([]);
  expect(boardRoster(local, board()).locked).toEqual([]);
  expect(boardRoster(local, board()).queuePinned).toEqual([]);
});

const live = (data = board()): FocusServer => ({
  environmentId: data.environmentId,
  status: "live",
  board: data,
});

describe("Focus", () => {
  it("refreshes the board and graph once a new Factory chat starts running", () => {
    const lineage = { ...sample.lineage, factoryEnrollmentMessageId: MessageId.make("first") };
    const started = DateTime.makeUnsafe(now);
    const plain = { lineage: sample.lineage, latestRunStartedAt: started };
    const queued = { lineage, latestRunStartedAt: null };
    expect(latestFactoryChatStart([plain, queued])).toBe(0);
    const running = { lineage, latestRunStartedAt: started };
    expect(latestFactoryChatStart([running, plain])).toBe(Date.parse(now));
    expect(latestFactoryChatStart([plain, running])).toBe(Date.parse(now));
  });

  it("labels automatic tasks queued and merges lineup history outside the active roster", () => {
    const historyThread = {
      ...shell("history-thread"),
      updatedAt: "2026-12-14T10:20:00.000Z",
    };
    const history = {
      nodeId: "history-task",
      title: "History task",
      state: "done" as const,
      autonomy: "human" as const,
      lane: "repair" as const,
      priority: "p1",
      project: null,
      starterPrompt: null,
      threadId: historyThread.id,
      environmentId: a,
      firstAddedAt: "2026-12-14T09:00:00.000Z",
      lastAddedAt: "2026-12-14T09:10:00.000Z",
      lastRemovedAt: "2026-12-14T09:30:00.000Z",
      lastReason: "done" as const,
      lastActivityAt: "2026-12-14T09:30:00.000Z",
      updatedAt: "2026-12-14T09:20:00.000Z",
      revision: 1,
    };
    const task = (nodeId: string, autonomy: "auto" | "human") => ({
      environmentId: a,
      nodeId,
      title: nodeId,
      domain: "factory" as const,
      kind: "task" as const,
      autonomy,
      lane: "product" as const,
      starterPrompt: "Prompt",
      runnable: true,
      priority: "p1",
      unlocksCount: 0,
      mode: "ship" as const,
      starterReady: true,
      project: null,
      deadlineAt: null,
      updatedAt: now,
      revision: 1,
    });
    const view = selectFocus({
      servers: [
        live({
          ...board(),
          readyTasks: [task("automatic", "auto"), task("interactive", "human")],
          lineupHistory: [history],
        }),
        live({ ...board(b), lineupHistory: [history] }),
      ],
      threads: [historyThread],
      now,
      roster: { ...lineup, size: 1, locked: [taskRosterKey("interactive")] },
    });
    const rows = [...view.shelves.now.rows, ...view.shelves.waiting.rows];
    expect(rows.find((row) => row.kind === "task" && row.nodeId === "automatic")?.badgeKind).toBe(
      "queued",
    );
    expect(rows.find((row) => row.kind === "task" && row.nodeId === "interactive")?.badgeKind).toBe(
      "start",
    );
    expect(view.lineupHistory.map((row) => row.nodeId)).toEqual(["history-task"]);
    expect(view.lineupHistory[0]?.thread?.id).toBe(historyThread.id);
    expect(view.lineupHistory[0]?.factoryEnvironmentId).toBe(a);

    // An optimistically re-added history task leaves history immediately even before it reappears as a candidate.
    const readdedView = selectFocus({
      servers: [
        live({
          ...board(b),
          lineupHistory: [
            history,
            {
              ...history,
              nodeId: "cross-env-history",
              environmentId: a,
              threadId: historyThread.id,
            },
          ],
        }),
      ],
      threads: [historyThread],
      now,
      roster: { ...lineup, size: 2, locked: [taskRosterKey("history-task")] },
    });
    expect(readdedView.lineupHistory.map((row) => row.nodeId)).toEqual(["cross-env-history"]);
    expect(readdedView.lineupHistory[0]?.factoryEnvironmentId).toBe(b);
    expect(readdedView.lineupHistory[0]?.environmentId).toBe(a);
  });

  it("offers regeneration only for idle automatically started open Factory chats", () => {
    const chat = shell("chat");
    const automatic = {
      ...chat,
      source: { ...chat.source, creationSource: "server" as const, activeRunId: null },
    };
    const link = {
      environmentId: a,
      threadId: chat.id,
      nodeId: "task",
      mode: "ship",
      domain: "factory",
      phase: "working",
    } as const;
    const servers = [live({ ...board(b), taskLinks: [link] })];
    const request = factoryRegeneration(servers, automatic);
    expect(request).toEqual({
      environmentId: b,
      input: { action: "regenerate", environmentId: b, nodeId: "task", threadId: chat.id },
    });
    expect(matchesGraphAction(request!.input, { environmentId: b, nodeId: "task" })).toBe(false);
    expect(factoryRegeneration([], automatic)).toBeNull();
    const manual = {
      ...chat,
      source: { ...chat.source, creationSource: "web" as const, activeRunId: null },
    };
    expect(factoryRegeneration(servers, manual)).toBeNull();
    const workflow = { ...manual, id: ThreadId.make("workflow:step") };
    expect(
      factoryRegeneration(
        [live({ ...board(), taskLinks: [{ ...link, threadId: workflow.id }] })],
        workflow,
      ),
    ).not.toBeNull();
    expect(
      factoryRegeneration(servers, {
        ...automatic,
        source: { ...automatic.source, activeRunId: RunId.make("active") },
      }),
    ).toBeNull();
    for (const change of [
      { domain: "personal" },
      { phase: "completed" },
      { primary: false },
    ] as const) {
      expect(
        factoryRegeneration([live({ ...board(), taskLinks: [{ ...link, ...change }] })], automatic),
      ).toBeNull();
    }
  });

  it("keeps a pinned task on its replacement when the settled chat still has a link", () => {
    const current = shell("new");
    const prior = { ...shell("old"), settledAt: now, settledOverride: "settled" as const };
    const link = { nodeId: "task", domain: "factory", mode: "ship", phase: "working" } as const;
    const taskLinks = [
      { ...link, threadId: current.id },
      { ...link, threadId: prior.id, primary: false },
    ];
    const view = selectFocus({
      servers: [live({ ...board(), taskLinks })],
      roster: lockedRoster("node:task"),
      threads: [current, prior],
      now,
    });
    expect(view.shelves.now.rows.map(rowId)).toEqual(["new"]);
    expect(view.shelves.waiting.rows).toEqual([]);
  });

  it("uses the preferred ready, personal and linked task labels while the graph loads", () => {
    const row = {
      environmentId: b,
      nodeId: "tk-abc123",
      title: "Check the queue",
      landmark: "Queue",
      starterReady: true,
      priority: "p2",
      mode: "probe",
      unlocksCount: 0,
      updatedAt: now,
      revision: 1,
      project: "tools",
      deadlineAt: null,
    } as const;
    const first = live({
      ...board(a),
      readyTasks: [{ ...row, environmentId: a, landmark: "Old" }],
    });
    const second = live({
      ...board(b),
      readyTasks: [row],
      personalTasks: [{ ...row, nodeId: "tk-abc456", landmark: "Book room", starterReady: false }],
      taskLinks: [
        {
          threadId: ThreadId.make("current"),
          nodeId: "tk-abc789",
          mode: "ship",
          phase: "proving",
          settlement: { landmark: "Run tests", revision: 1 },
        },
      ],
    });
    const registry = AtomRegistry.make();
    const servers = Atom.make([first, second]);
    const preferred = Atom.make(b);
    const requested: EnvironmentId[] = [];
    const pending = Atom.make(AsyncResult.initial());
    const links = createTaskLinkAtoms(
      {
        servers,
        graph: ({ environmentId }) => {
          requested.push(environmentId);
          return pending;
        },
      },
      preferred,
    );
    try {
      expect(registry.get(links.forMarkdown("Plain chat")).size).toBe(0);
      expect(requested).toEqual([]);
      const message = links.forMarkdown("tk-abc123 `tk-abc456` <t3-task://tk-abc789> tk-ffffff");
      const tasks = registry.get(message);
      expect(requested).toEqual([b]);
      expect(tasks.size).toBe(3);
      expect(tasks.get(row.nodeId)).toMatchObject({
        label: "Queue",
        title: row.title,
        phase: "starter",
        domain: "factory",
        project: "tools",
      });
      expect(tasks.get("tk-abc456")).toMatchObject({
        label: "Book room",
        phase: "ready",
        domain: "personal",
      });
      expect(tasks.get("tk-abc789")).toMatchObject({ label: "Run tests", phase: "proving" });
      registry.set(preferred, a);
      expect(registry.get(message).get(row.nodeId)?.label).toBe("Old");
      expect(requested).toEqual([b, a]);
    } finally {
      registry.dispose();
    }
  });

  it("routes graph and lineup edits to the live Factory even with a different primary", () => {
    const local = live();
    const factory = live({
      ...board(b),
      factoryBoard: {
        running: [],
        needsYou: [],
        lineup: ["first"],
        queuePinned: ["p1"],
        lineupSize: 4,
      },
    });
    const policy = { loadBalancingEnabled: true, loadBalancingWeights: { [a]: 100 } };
    const configs = new Map([[a, { environment: { alwaysOn: true } }]]);
    const servers = [local, factory];
    expect(preferredGraphEnvironment(servers, a, policy, configs)).toBe(b);
    const server = factoryRosterServer(servers, a)!;
    const saved = boardRoster(lineup, server.board);
    expect(saved.locked).toEqual(["node:first"]);
    expect(saved.queuePinned).toEqual(["node:p1"]);
    // Web and mobile send seats, queue pins, and lineup size to Factory, never to local settings.
    expect(rosterWrite(server.environmentId, saved, addToRoster(saved, "node:next"))).toEqual({
      kind: "lineup",
      input: {
        action: "set_lineup",
        environmentId: b,
        before: ["first"],
        after: ["first", "next"],
      },
    });
    const pinned = pinToQueueTop(saved, "node:next");
    expect(rosterWrite(server.environmentId, saved, pinned)).toEqual({
      kind: "lineup",
      input: {
        action: "set_lineup",
        environmentId: b,
        before: ["first"],
        after: ["first"],
        queuePinnedBefore: ["p1"],
        queuePinnedAfter: ["next", "p1"],
      },
    });
    const wider = resizeRoster(saved, 1);
    expect(rosterWrite(server.environmentId, saved, wider)).toEqual({
      kind: "lineup",
      input: {
        action: "set_lineup",
        environmentId: b,
        size: 5,
        before: ["first"],
        after: ["first"],
      },
    });

    const cached = { ...factory, status: "stale" as const };
    expect(preferredGraphEnvironment([local, cached], a, policy, configs)).toBe(b);
    const other = live({
      ...board(),
      factoryHealth: {
        connected: true,
        unlaunchableCount: 0,
        runningCount: 0,
        queuedCount: 0,
        escalatedCount: 0,
        shippedCount: 0,
        doomLoopWarnings: 0,
        longAutoWarnings: 0,
        lanes: [],
        items: [],
      },
    });
    expect(canStartFactoryChat([other], a)).toBe(true);
    expect(canStartFactoryChat([other], b)).toBe(false);
    expect(canStartFactoryChat([other], null)).toBe(false);
    expect(canStartFactoryChat([local], a)).toBe(false);
    expect(canStartFactoryChat([{ ...other, status: "stale" }], a)).toBe(false);
    expect(
      canStartFactoryChat(
        [live({ ...board(), factoryHealth: { ...other.board!.factoryHealth!, connected: false } })],
        a,
      ),
    ).toBe(false);
    const disabled = { ...policy, loadBalancingEnabled: false };
    expect(preferredGraphEnvironment([cached, other], b, disabled)).toBe(a);
    expect(factoryRosterServer([other, factory], b)).toBe(factory);
    expect(factoryRosterServer([local], a)).toBe(local);
  });

  it("breaks graph ties in favor of a live always-on server, then a registered one", () => {
    const local = live();
    const cloud = live(board(b));
    const configs = new Map([[b, { environment: { alwaysOn: true } }]]);
    const policy = { loadBalancingEnabled: true, loadBalancingWeights: {} };
    expect(preferredGraphEnvironment([local, cloud], a, policy, configs)).toBe(b);
    const disabled = { ...policy, loadBalancingEnabled: false };
    expect(
      preferredGraphEnvironment([local, { ...cloud, status: "offline" }], a, disabled, configs),
    ).toBe(b);
    configs.set(a, { environment: { alwaysOn: true } });
    expect(
      preferredGraphEnvironment([{ ...local, status: "loading" }, cloud], a, disabled, configs),
    ).toBe(b);
  });

  it("routes the graph to the highest-weighted live host and honors primary fallback", () => {
    const local = live();
    const cloud = live(board(b));
    const policy = { loadBalancingEnabled: true, loadBalancingWeights: { [a]: 0, [b]: 100 } };
    expect(preferredGraphEnvironment([local, cloud], a, policy)).toBe(b);
    for (const status of ["offline", "loading"] as const) {
      const servers = [local, { ...cloud, status }];
      expect(preferredGraphEnvironment(servers, a, policy)).toBe(b);
      expect(
        preferredGraphEnvironment(servers, a, {
          ...policy,
          loadBalancingWeights: { [a]: 1, [b]: 100 },
        }),
      ).toBe(a);
    }
    expect(
      preferredGraphEnvironment([cloud, local], a, { ...policy, loadBalancingEnabled: false }),
    ).toBe(a);
    expect(
      preferredGraphEnvironment([cloud, local], a, { ...policy, loadBalancingWeights: {} }),
    ).toBe(a);
    expect(
      preferredGraphEnvironment([cloud, local], a, {
        ...policy,
        loadBalancingWeights: { [a]: 0, [b]: 0 },
      }),
    ).toBe(a);
  });
  it("keeps a combined view and falls back to All when filtering to an older server", () => {
    expect(supportsFocus([])).toBe(false);
    expect(supportsFocus([live(), live(board(b))])).toBe(true);
    expect(supportsFocus([live()], b)).toBe(false);
    expect(supportsFocus([live()], a)).toBe(true);
  });
  it("offers Factory gate choices and notifications even when the legacy feed is down", () => {
    const request = {
      ...item("factory:gate", "needs_human"),
      source: "checkin" as const,
      options: [{ id: "resume", label: "Resume", recommended: true, requireReason: false }],
    };
    const input = board(a, [request]);
    const server = live({
      ...input,
      sources: { ...input.sources, checkin: { status: "offline", asOf: null } },
      factoryBoard: { needsYou: ["gate"], running: [], lineup: [] },
    });
    expect(threadActions([server], request, null).current).toEqual({ item: request, fresh: true });
    const tracker = createFocusInterruptTracker();
    tracker([live()]);
    expect(tracker([server])).toEqual([request]);
  });

  const factoryGate = (
    change: Partial<FactoryTaskSnapshot> = {},
    locked = false,
  ): FactoryOpsStrip => {
    const request = {
      ...item("worker", "needs_human"),
      id: "factory:gate",
      source: "checkin" as const,
    };
    const snapshot: FactoryTaskSnapshot = {
      id: "gate",
      title: "Prepare rollout",
      state: "waiting_human",
      autonomy: "human",
      brief: null,
      acceptance: null,
      repo: null,
      autoStart: true,
      starterTurn: "plan",
      waitFor: null,
      waitDeadlineAt: null,
      sleepUntil: null,
      sleepReason: null,
      humanQuestion: "Proceed?",
      humanRecommended: null,
      turnsTotal: 1,
      turnsWarning: false,
      nonMergeStreak: 0,
      isEmergency: false,
      incidentKey: null,
      emergencyDismissedAt: null,
      alarmState: "none",
      alarmFireAt: null,
      turns: [
        {
          id: "first",
          taskId: "gate",
          role: "plan",
          turnSeq: 1,
          state: "ended",
          ending: "needs_human",
          threadId: request.threadId,
          environmentId: a,
          threadBookmarkMsgId: null,
          reuseThread: false,
          brief: null,
          triggeredBy: null,
          startedAt: null,
          endedAt: now,
        },
      ],
      ...change,
    };
    return {
      ...board(a, [request]),
      factoryBoard: { lineup: locked ? ["gate"] : [], needsYou: ["gate"], running: [] },
      board: {
        emergencies: [],
        needsYou: [snapshot],
        running: [],
        sleeping: [],
        waitingRelease: [],
        ready: [],
        providers: [],
        founderOverrides: [],
        turnsWarnings: [],
      },
      taskLinks: [
        {
          nodeId: "gate",
          threadId: request.threadId,
          domain: "factory",
          mode: "probe",
          phase: null,
        },
      ],
    };
  };

  it("routes Factory waits consistently with and without a chat and interrupts only for attention", () => {
    const turn = factoryGate().board!.needsYou[0]!.turns![0]!;
    const cases: [Partial<FactoryTaskSnapshot>, boolean, "needs_you" | "planned"][] = [
      [{ autonomy: "auto" }, false, "needs_you"],
      [{}, false, "planned"],
      [{ blockingDownstreamCount: 1 }, false, "needs_you"],
      [{ turns: [{ ...turn, role: "execute" }] }, false, "needs_you"],
      [{ prUrl: "https://example.com/pr/3" }, false, "needs_you"],
      [{}, true, "needs_you"],
      [{ autonomy: "auto" }, true, "needs_you"],
    ];
    for (const [patch, locked, badgeKind] of cases) {
      const lane = locked ? "now" : "waiting";
      const strip = factoryGate(patch, locked);
      const servers = [live(strip)];
      const tracker = createFocusInterruptTracker();
      tracker([live()]);
      expect(tracker(servers)).toEqual(badgeKind === "planned" ? [] : strip.needsYou);
      const worker = { ...shell("worker"), settledAt: now };
      const gated = {
        ...strip,
        taskLinks: [],
        needsYou: [],
        gatedTasks: [
          {
            nodeId: "gate",
            environmentId: a,
            title: "Prepare rollout",
            priority: "p2",
            unlocksCount: 0,
            mode: "probe" as const,
            starterReady: true,
            project: null,
            deadlineAt: null,
            updatedAt: now,
            revision: 1,
          },
        ],
      };
      for (const view of [
        selectFocus({ servers, threads: [worker], now }),
        selectFocus({ servers: [live({ ...strip, needsYou: [] })], threads: [worker], now }),
        selectFocus({ servers: [live({ ...strip, taskLinks: [] })], threads: [worker], now }),
        selectFocus({ servers: [live(gated)], threads: [], now }),
      ]) {
        expect(view.settled).toEqual([]);
        expect(view.shelves[lane].rows).toMatchObject([{ badgeKind }]);
        expect(focusLanes.flatMap((key) => view.shelves[key].rows)).toHaveLength(1);
        if (badgeKind === "planned")
          expect(view.shelves.waiting.rows[0]).not.toHaveProperty("wall");
      }
      if (!locked) {
        const pinnedView = selectFocus({
          servers: [
            live({
              ...strip,
              factoryBoard: { ...strip.factoryBoard!, queuePinned: ["gate"] },
            }),
          ],
          threads: [worker],
          now,
        });
        expect(pinnedView.settled).toEqual([]);
        expect(pinnedView.shelves.waiting.rows).toMatchObject([{ badgeKind, queuePinned: true }]);
        expect(focusLanes.flatMap((key) => pinnedView.shelves[key].rows)).toHaveLength(1);
        if (badgeKind === "planned")
          expect(pinnedView.shelves.waiting.rows[0]).not.toHaveProperty("wall");
      }
    }
    expect(focusBadgeLabel("planned")).toBe("Planned");
  });

  it("prefers live task evidence over a stale copy on a second server", () => {
    const stale: FocusServer = {
      status: "stale",
      environmentId: b,
      board: { ...board(b), board: factoryGate({ autonomy: "auto" }).board! },
    };
    const threads = [shell("worker")];
    const servers = [stale, live(factoryGate())];
    expect(selectFocus({ servers, threads, now }).shelves.waiting.rows).toMatchObject([
      { badgeKind: "planned" },
    ]);
    const tracker = createFocusInterruptTracker();
    tracker([live()]);
    expect(tracker(servers)).toEqual([]);
  });

  it("keeps prompts and other alerts visible alongside a planned gate", () => {
    const strip = factoryGate();
    for (const [prompt, badgeKind] of [
      [{ hasPendingApprovals: true }, "approval"],
      [{ hasPendingUserInput: true }, "needs_you"],
      [{ pendingGuestMessageCount: 1 }, "needs_you"],
    ] as const) {
      const view = selectFocus({
        servers: [live(strip)],
        threads: [{ ...shell("worker"), ...prompt }],
        now,
      });
      expect(view.shelves.waiting.rows).toMatchObject([{ thread: { id: "worker" }, badgeKind }]);
    }
    for (const alert of [
      item("worker", "needs_human"),
      {
        ...item("worker", "decision"),
        source: "workflows" as const,
        options: item("choice", "incident").options,
      },
    ]) {
      const view = selectFocus({
        servers: [live({ ...strip, needsYou: [...strip.needsYou, alert] })],
        threads: [shell("worker")],
        now,
      });
      expect(view.shelves.waiting.rows).toMatchObject([
        { thread: { id: "worker" }, badgeKind: "needs_you" },
      ]);
    }
    const tracker = createFocusInterruptTracker();
    tracker([live(strip)]);
    const escalated = live({ ...strip, taskLinks: [{ ...strip.taskLinks![0]!, unlocksCount: 1 }] });
    expect(tracker([escalated])).toEqual(strip.needsYou);
    expect(
      selectFocus({
        servers: [escalated],
        threads: [shell("worker")],
        now,
      }).shelves.waiting.rows,
    ).toMatchObject([{ thread: { id: "worker" }, badgeKind: "needs_you" }]);
  });

  it("puts requests outside the lineup ahead of other queued work, behind pins, with no shelf of their own", () => {
    const ask = (id: string) => ({ ...shell(id), hasPendingUserInput: true });
    const input = {
      threads: [
        { ...shell("busy"), remoteWorking: true },
        shell("idle"),
        ...["a", "b", "c"].map(ask),
        shell("pinned"),
      ],
      servers: [live()],
      now,
    };
    const view = selectFocus({
      ...input,
      roster: { ...lineup, queuePinned: [chatKey("pinned")] },
    });
    expect(Object.keys(view.shelves)).toEqual([...focusLanes]);
    expect(view.shelves.waiting.rows.map(rowId)).toEqual(["pinned", "a", "b", "c", "busy", "idle"]);
    expect(focusShelfStatus(view, "waiting")).toBe("(6)");
    expect(view.shelves.now.rows).toEqual([]);
    expect(focusShelfStatus(view, "now")).toBe(0);
  });

  it("keeps every genuine request and ignores passive alerts", () => {
    const decision = { ...item("choice", "decision"), options: item("action", "incident").options };
    const requests = [
      decision,
      item("agent", "needs_human"),
      item("old", "deadline"),
      item("advice", "decision"),
      item("passive", "handoff"),
    ];
    const threads = [
      ...requests.map((i) => shell(i.id)),
      { ...shell("input"), hasPendingUserInput: true },
      { ...shell("approval"), hasPendingApprovals: true },
      { ...shell("guest"), pendingGuestMessageCount: 1 },
    ];
    const servers = [live(board(a, requests)), live(board(b, [item("agent", "needs_human", b)]))];
    const view = selectFocus({
      threads: [...threads, shell("agent", b)],
      servers,
      now,
    });
    expect(
      view.shelves.waiting.rows
        .filter((r) => r.badgeKind === "needs_you" || r.badgeKind === "approval")
        .map((r) => (r.kind === "thread" ? r.thread.environmentId + ":" + r.thread.id : r.nodeId)),
    ).toEqual(["one:choice", "one:agent", "one:input", "one:approval", "one:guest", "two:agent"]);
    expect(view.shelves.working.rows).toEqual([]);
    expect(pendingDecisions(servers, b, ThreadId.make("agent"))[0]?.item.kind).toBe("needs_human");
    // A request whose chat is gone leaves the shelves complete.
    const missing = selectFocus({ servers, threads: [], now });
    expect(focusLanes.map((lane) => missing.shelves[lane].status)).toEqual([
      "live",
      "live",
      "live",
    ]);
    expect(focusShelfStatus(missing, "now")).toBe(0);
  });
  it("deduplicates a worker gate and a related request by task across the lineup boundary", () => {
    const worker = shell("worker");
    const related = shell("related");
    const gate = {
      ...item("worker", "needs_human"),
      id: "factory:job",
      source: "checkin" as const,
    };
    const servers = [
      live({
        ...board(a, [gate, item("related", "needs_human")]),
        factoryBoard: { needsYou: ["job"], running: ["job"], lineup: [] },
        taskLinks: [worker, related].map((thread) => ({
          threadId: thread.id,
          nodeId: "job",
          domain: "factory" as const,
          mode: "ship" as const,
          phase: "working" as const,
          primary: thread === worker,
        })),
      }),
    ];
    const input = { servers, threads: [worker, related], now };
    for (const ordered of [
      [worker, related],
      [related, worker],
    ]) {
      const off = selectFocus({ ...input, threads: ordered });
      expect(off.shelves.waiting.rows).toMatchObject([
        { thread: worker, rosterKey: "node:job", inRoster: false, badgeKind: "needs_you" },
      ]);
      expect(fillRoster(DEFAULT_FACTORY_ROSTER_SETTINGS, off.shelves.waiting.rows).locked).toEqual([
        "node:job",
      ]);
    }
    const on = selectFocus({ ...input, roster: lockedRoster("node:job") });
    expect(on.shelves.waiting.rows).toEqual([]);
    expect(on.shelves.now.rows).toMatchObject([
      { thread: worker, lineupState: "needs_you", badgeKind: "needs_you" },
    ]);
    // Missing or archived Factory-linked threads keep Lineup live and fall back to the board.needsYou snapshot
    // (real servers omit linked tasks from gatedTasks).
    const gatedStrip = {
      ...board(a, [gate]),
      factoryBoard: { needsYou: ["job"], running: [], lineup: [] },
      board: {
        emergencies: [],
        needsYou: [
          {
            id: "job",
            title: "Unblock job",
            brief: null,
            acceptance: null,
            state: "waiting_human" as const,
            autonomy: "auto" as const,
            repo: null,
            priority: "p1" as const,
            revision: 1,
            autoStart: true,
            starterTurn: null,
            waitFor: null,
            waitDeadlineAt: null,
            sleepUntil: null,
            sleepReason: null,
            humanQuestion: null,
            humanRecommended: null,
            turnsTotal: 1,
            turnsWarning: false,
            nonMergeStreak: 0,
            isEmergency: false,
            incidentKey: null,
            alarmState: "none" as const,
            alarmFireAt: null,
            emergencyDismissedAt: null,
          },
        ],
        running: [],
        sleeping: [],
        waitingRelease: [],
        ready: [],
        providers: [],
        founderOverrides: [],
        turnsWarnings: [],
      },
      taskLinks: [
        {
          threadId: worker.id,
          nodeId: "job",
          domain: "factory" as const,
          mode: "ship" as const,
          phase: "working" as const,
          primary: true,
        },
      ],
      gatedTasks: [],
    };
    for (const allThreads of [[], [{ ...worker, archivedAt: now }]]) {
      const fallback = selectFocus({
        servers: [live(gatedStrip)],
        threads: [],
        allThreads,
        now,
      });
      expect(fallback.shelves.now.status).toBe("live");
      expect(fallback.shelves.waiting.rows).toMatchObject([
        { kind: "task", nodeId: "job", rosterKey: "node:job", badgeKind: "needs_you" },
      ]);
    }
  });
  it("shows a threadless gate once across boards, even if the task is also ready", () => {
    const gate = {
      environmentId: a,
      nodeId: "triage",
      title: "Choose a priority",
      priority: "p2",
      unlocksCount: 0,
      mode: "probe" as const,
      starterReady: false,
      project: null,
      deadlineAt: null,
      updatedAt: now,
      revision: 1,
    };
    const servers = [a, b].map((environmentId) =>
      live({
        ...board(environmentId),
        readyTasks: [gate],
        factoryBoard: {
          needsYou: ["triage", "intake"],
          running: [],
          lineup: [],
        },
        gatedTasks: [gate],
      }),
    );
    const input = { servers, threads: [], now };
    const { shelves } = selectFocus(input);
    expect(shelves.waiting.rows).toMatchObject([{ nodeId: "triage", badgeKind: "needs_you" }]);
    const human = live({ ...board(), gatedTasks: [{ ...gate, autonomy: "human" }] });
    expect(selectFocus({ ...input, servers: [human] }).shelves.waiting.rows).toMatchObject([
      { nodeId: "triage", badgeKind: "planned" },
    ]);
    const locked = selectFocus({ ...input, roster: lockedRoster("node:triage") });
    expect(locked.shelves.now.rows).toMatchObject([
      { nodeId: "triage", slot: 1, badgeKind: "needs_you" },
    ]);
    expect(locked.shelves.waiting.rows).toEqual([]);
  });
  it("shows decision before Clear request and suppresses retired plan/review composer bars", () => {
    const clear = {
      ...item("one", "needs_human"),
      options: [{ id: "clear", label: "Clear request", recommended: false, requireReason: false }],
    };
    const decision = {
      ...item("one", "decision"),
      id: "answer",
      options: item("choice", "incident").options,
    };
    const reviewBar = {
      ...item("one", "review_budget"),
      id: "review-bar",
      options: item("choice", "incident").options,
    };
    const planBar = {
      ...item("one", "send_to_work"),
      id: "plan-bar",
      options: item("choice", "incident").options,
    };
    const servers = [live(board(a, [clear, decision]))];
    expect(threadActions(servers, clear, null).current?.item).toEqual(decision);
    expect(threadActions(servers, clear, clear.id).index).toBe(1);
    const retired = [
      live({
        ...board(a, [clear, reviewBar, planBar]),
        factoryThreadIds: [clear.threadId],
      }),
    ];
    expect(threadActions(retired, clear, null).pages.map(({ item: i }) => i.id)).toEqual([
      clear.id,
    ]);
  });
  it("keeps internal workflow steps out of Focus unless explicitly staged, linked or asking for help", () => {
    const internal = shell("workflow:summary");
    const running = {
      ...shell("step"),
      runtime: sample.runtime,
      workflowRun: { environmentId: a, runId: "r", workflow: "check", step: "run" },
    };
    const staged = shell("workflow:staged");
    const linked = shell("workflow:linked");
    const blocked = shell("workflow:blocked");
    const servers = [
      live({
        ...board(a, [item(blocked.id, "needs_human")]),
        stages: [{ threadId: staged.id, stage: "plan", updatedAt: now, runId: null }],
        taskLinks: [
          { threadId: linked.id, nodeId: "task", mode: "ship", phase: "ready_for_review" },
        ],
        reviews: [
          {
            threadId: internal.id,
            runId: null,
            goal: "Check",
            whatChanged: "Verified the release package.",
            verifiedStatus: "Passed",
            sharpestRisk: "None",
            safeToClose: null,
          },
        ],
      }),
    ];
    const { shelves } = selectFocus({
      servers,
      roster: lockedRoster(chatKey(staged.id), "node:task", chatKey(blocked.id)),
      threads: [
        internal,
        running,
        { ...internal, id: ThreadId.make("workflow:pin"), pinnedAt: now },
        staged,
        linked,
        blocked,
      ],
      now,
    });
    expect(shelves.now.rows.map((r) => [rowId(r), r.badgeKind])).toEqual([
      [staged.id, "plan"],
      [linked.id, "review"],
      [blocked.id, "needs_you"],
    ]);
    expect(shelves.working.rows).toEqual([]);
    expect(shelves.waiting.rows).toEqual([]);
  });
  it("surfaces new approvals after settlement while respecting a snoozed question", () => {
    const view = selectFocus({
      roster: lockedRoster(chatKey("approval")),
      threads: [
        { ...shell("approval"), settledAt: now, hasPendingApprovals: true },
        { ...shell("settled"), settledAt: now, pinnedAt: now },
        {
          ...shell("later"),
          hasPendingUserInput: true,
          pendingUserInputAt: now,
          snoozedAt: now,
          snoozedUntil: "2026-12-15T00:00:00Z",
        },
      ],
      servers: [live()],
      now,
    });
    expect(view.shelves.waiting.rows).toEqual([]);
    expect(view.shelves.now.rows).toMatchObject([
      { slot: 1, lineupState: "needs_you", badgeKind: "approval", thread: { id: "approval" } },
    ]);
  });
  it("lists completed Factory tasks newest first without duplicating requests or locked members", () => {
    const older = { ...shell("older"), settledAt: "2026-12-12T12:00:00.000Z", updatedAt: now };
    const linked = {
      ...shell("linked", a, false),
      settledOverride: "settled" as const,
      settledAt: null,
      updatedAt: "2026-12-13T12:00:00.000Z",
    };
    const recent = { ...shell("recent"), updatedAt: now, pinnedAt: now };
    const taskLinks: FactoryOpsStrip["taskLinks"] = [
      "older",
      "linked",
      "recent",
      "archived",
      "deleted",
      "locked",
      "parked",
      "open",
    ].map((id) => ({
      threadId: ThreadId.make(id),
      nodeId: id,
      mode: "ship",
      domain: "factory",
      phase: id === "parked" ? null : id === "open" ? "working" : "completed",
    }));
    const servers = [
      live({ ...board(a, [item("incident", "incident")]), taskLinks }),
      live(board(b)),
    ];
    const view = selectFocus({
      servers,
      now,
      roster: lockedRoster("node:locked", chatKey("active"), chatKey("approval")),
      scopedProjectKeys: new Set([a + ":" + recent.projectId]),
      threads: [
        older,
        recent,
        linked,
        { ...shell("personal", a, false), settledAt: now },
        { ...shell("other-project", b), settledAt: now },
        { ...shell("incident"), settledAt: now },
        { ...shell("archived"), settledAt: now, archivedAt: now },
        { ...shell("deleted"), settledAt: now, deletedAt: now },
        { ...shell("approval"), settledAt: now, hasPendingApprovals: true },
        { ...shell("locked"), settledAt: now },
        { ...shell("parked"), settledAt: now },
        { ...shell("open"), settledAt: now },
        { ...shell("unlinked"), settledAt: now },
        { ...shell("active"), pinnedAt: now },
      ],
    });
    expect(view.settled.map((thread) => thread.id)).toEqual([
      "recent",
      "parked",
      "open",
      "unlinked",
      "linked",
      "older",
    ]);
    expect(view.shelves.waiting.rows).toEqual([]);
    expect(view.shelves.now.rows.map(rowId)).toEqual(["locked", "active", "approval"]);
    const clean = selectFocus({
      servers: [live({ ...board(), taskLinks: taskLinks.filter((t) => t.threadId === recent.id) })],
      now,
      threads: [recent],
    });
    expect(clean.empty).toBe(true);
    expect(clean.settled).toEqual([recent]);
  });
  it("keeps settled Factory history in scope after task links expire and resurfaces live work", () => {
    const old = { ...shell("old"), settledAt: "2026-12-10T00:00:00Z" };
    const recent = { ...shell("recent"), settledOverride: "settled" as const, updatedAt: now };
    const view = selectFocus({
      servers: [live({ ...board(a, [item("help", "needs_human")]), factoryThreadIds: [old.id] })],
      now,
      roster: lockedRoster(chatKey("locked")),
      scopedProjectKeys: new Set([a + ":" + old.projectId]),
      threads: [
        { ...old, isFactory: false },
        { ...shell("chat", a, false), settledAt: now },
        { ...shell("workflow:quiet", a, false), settledAt: now },
        { ...shell("elsewhere", b), settledAt: now },
        { ...shell("locked"), settledAt: now },
        { ...shell("help"), settledAt: now },
        { ...shell("approval"), settledAt: now, hasPendingApprovals: true },
        { ...shell("busy"), settledAt: now, remoteWorking: true },
        recent,
      ],
    });
    expect(view.settled.map((thread) => thread.id)).toEqual(["recent", "old"]);
    expect(view.shelves.now.rows.map(rowId)).toEqual(["locked"]);
    expect(view.shelves.waiting.rows.map(rowId)).toEqual(["help", "approval", "busy"]);
  });
  it("separates every live customer generation from personal slots and ignores closed or unauthorized evidence", () => {
    const notices = Array.from({ length: 7 }, (_, i) => item("issue" + i, "incident"));
    const source = board(a, notices);
    const incidents = source.incidents.map((v, i) => ({
      ...v,
      state: ["OPEN", "OWNED", "CONTAINED", "PROVED", "FIX_VERIFIED", "ESCALATED", "CLOSED"][i]!,
      threadId: notices[i]!.threadId,
      ...(i === 2 ? { hotpatch: { active: true, summary: "Moved traffic" } } : {}),
    }));
    const servers = [
      live({ ...source, incidents }),
      live({ ...board(b), incidents: incidents.map((i) => ({ ...i, evidenceRev: 0 })) }),
    ];
    const view = selectFocus({
      servers,
      threads: notices.map((n) => ({ ...shell(n.id), pinnedAt: now })),
      now,
    });
    // A pending decision leads, then the response order: fire, guard, mitigated.
    expect(view.watch.map((i) => [i.incident.state, i.phase, i.tone])).toEqual([
      ["ESCALATED", "active_fire", "red"],
      ["OPEN", "active_fire", "amber"],
      ["OWNED", "active_fire", "amber"],
      ["CONTAINED", "on_guard", "green"],
      ["PROVED", "on_guard", "green"],
      ["FIX_VERIFIED", "mitigated", "green"],
    ]);
    expect(view.watch.every((i) => i.decision === null && i.undos.length === 0)).toBe(true);
    expect(customerWatchSummary(view.watch)).toEqual({
      needsDecision: 1,
      activeFire: 2,
      onGuard: 2,
      mitigated: 1,
      total: 6,
      hasEmergency: true,
    });
    expect(groupWatchByPhase(view.watch).on_guard).toHaveLength(2);
    expect(customerWatchSummary([])).toEqual({
      needsDecision: 0,
      activeFire: 0,
      onGuard: 0,
      mitigated: 0,
      total: 0,
      hasEmergency: false,
    });
    expect(view.watch[0]?.thread?.environmentId).toBe(a);
    expect(selectCustomerWatchHistory(servers)).toHaveLength(7);
    expect(view.shelves.waiting.rows).toHaveLength(1);
    expect(selectCustomerWatch([{ ...servers[0]!, status: "unauthorized" }])).toEqual([]);
  });
  it("reads the pager's waiting flag and close outcome before any legacy state, and pins a responder's question to its incident", () => {
    const notice = { ...item("issue", "incident"), source: "workflows" as const };
    const source = board(a, [notice]);
    const incident = {
      ...source.incidents[0]!,
      needsDecision: true,
      verdict: "needs_human" as const,
      activeAlarms: 0,
      state: "ESCALATED",
    };
    const fire = { ...incident, needsDecision: false, phase: "active_fire" as const };
    const watch = (...incidents: FocusIncident[]) =>
      selectCustomerWatch([live({ ...board(a), incidents })]);
    // A fire stays a fire once its alarms clear. Only the pager closes it.
    expect(watch({ ...fire, waitingForHuman: true })).toMatchObject([
      { verdict: "needs_human", phase: "active_fire", tone: "red" },
    ]);
    // The flag outranks a legacy state that disagrees. Without it, the state still escalates.
    expect(watch({ ...fire, waitingForHuman: false })).toMatchObject([
      { verdict: "diagnosing", phase: "active_fire", tone: "amber" },
    ]);
    expect(watch(fire)).toMatchObject([{ verdict: "needs_human" }]);
    const closed = { ...fire, phase: "closed" as const, state: "CLOSED", closedAt: now };
    const history = (closeOutcome: NonNullable<FocusIncident["closeOutcome"]>) =>
      selectCustomerWatchHistory([
        live({ ...board(a), customerWatchHistory: [{ ...closed, closeOutcome }] }),
      ])[0]?.verdict;
    expect(history("dismissed_by_human")).toBe("false_alarm");
    expect(history("customer_code")).toBe("false_alarm");
    expect(history("fixed")).toBe("resolved");
    // One rule decides the dismiss button on every client and the route on the server.
    const running = { id: "4", summary: "drain", revertible: true, expiresAt: null };
    for (const waitingForHuman of [true, false]) {
      const canDismissWith = (status: FocusIncident["mitigations"][number]["status"]) =>
        canDismissIncident({
          ...fire,
          waitingForHuman,
          mitigations: [
            { ...running, status: "reverted" },
            { ...running, id: "5", status },
          ],
        });
      expect(canDismissIncident({ ...fire, waitingForHuman })).toBe(true);
      expect(canDismissIncident({ ...fire, waitingForHuman, phase: "on_guard" })).toBe(true);
      for (const status of ["intent", "applied", "verified", "unknown", "expired"] as const)
        expect(canDismissWith(status), status).toBe(false);
      expect(canDismissWith("failed")).toBe(true);
      expect(canDismissWith("reverted")).toBe(true);
    }
    expect(canDismissIncident({ ...fire, phase: "mitigated" })).toBe(false);
    expect(canDismissIncident({ ...closed, closeOutcome: "fixed" })).toBe(false);
    expect(canDismissIncident({ ...fire, evidenceRev: null })).toBe(false);
    const open = [
      live({ ...source, incidents: [{ ...incident, activeAlarms: 1, state: "OPEN" }] }),
    ];
    expect(selectCustomerWatch(open)[0]).toMatchObject({
      tone: "red",
      verdict: "needs_human",
      phase: "active_fire",
      decision: { id: notice.id },
    });
    // A stale snapshot shows the incident and offers no answer.
    expect(selectCustomerWatch([{ ...open[0]!, status: "stale" }])[0]).toMatchObject({
      stale: true,
      decision: null,
    });
  });
  it("opens the active turn on its owning server and rejects unrelated or queued redirects", () => {
    const start = { action: "start", environmentId: a, nodeId: "job" } as const;
    const result = { environmentId: b, nodeId: "job", threadId: ThreadId.make("active") };
    expect(matchesGraphAction(start, result)).toBe(true);
    expect(matchesGraphAction(start, { ...result, nodeId: "other" })).toBe(false);
    expect(matchesGraphAction(start, { ...result, queued: true })).toBe(false);
    expect(matchesGraphAction({ ...start, resumeThreadId: ThreadId.make("stale") }, result)).toBe(
      false,
    );
  });
  it("accepts remote incident chats only with a thread and no task", () => {
    const chat = {
      action: "incident_chat",
      environmentId: a,
      generation: "fire",
      evidenceRev: 3,
    } as const;
    const result = { environmentId: b, nodeId: null, threadId: ThreadId.make("diagnosis") };
    expect(matchesGraphAction(chat, result)).toBe(true);
    expect(matchesGraphAction(chat, { ...result, nodeId: "other" })).toBe(false);
    expect(matchesGraphAction(chat, { environmentId: b, nodeId: null })).toBe(false);
    expect(matchesGraphAction({ ...chat, action: "dismiss_incident" }, result)).toBe(false);
    expect(matchesGraphAction({ ...chat, action: "silence_incident" }, result)).toBe(false);
  });
  it("keeps incidents live and names the blind detector when coverage is degraded", () => {
    const source = board(a, [item("incident", "incident")]);
    const incident = {
      ...source.incidents[0]!,
      state: "on_guard",
      phase: "on_guard" as const,
      hotpatch: { id: "4", active: true, summary: "host drain · hst_one" },
      mitigations: [
        {
          id: "4",
          summary: "host drain · hst_one",
          status: "applied" as const,
          revertible: true,
          expiresAt: null,
        },
      ],
      mergedIncidents: [{ id: "dup", generation: "dup", title: "Duplicate", startedAt: now }],
    };
    const undo = { ...item("mitigation:4", "incident"), incidentId: incident.id };
    const degraded = live({
      ...source,
      needsYou: [undo, { ...undo, id: "mitigation:5" }],
      incidents: [
        {
          ...incident,
          mitigations: [
            ...incident.mitigations,
            {
              ...incident.mitigations[0]!,
              id: "5",
              summary: "flag revert · kill:global:global:cache",
            },
          ],
        },
      ],
      sources: {
        ...source.sources,
        pager: { ...fresh, detectors: { total: 7, degraded: ["ours"] } },
      },
    });
    const [watched] = selectCustomerWatch([degraded]);
    expect(watched).toMatchObject({
      stale: false,
      phase: "on_guard",
      tone: "green",
      decision: null,
      undos: [{ id: "mitigation:4" }, { id: "mitigation:5" }],
    });
    expect(selectWatchHealth([degraded])).toEqual({ degraded: ["ours"], total: 7 });
    expect(watchHealthLabel({ degraded: ["ours"], total: 7 })).toBe("1 detector degraded");
    expect(selectWatchHealth([live(source)])).toBeNull();
    expect(selectWatchHealth([{ ...degraded, status: "stale" }])).toBeNull();
    // Coverage also answers when every detector is healthy, so the count can be shown.
    expect(selectWatchCoverage([degraded])).toEqual({ degraded: ["ours"], total: 7 });
    const healthy = live({
      ...source,
      sources: { ...source.sources, pager: { ...fresh, detectors: { total: 17, degraded: [] } } },
    });
    expect(selectWatchCoverage([healthy])).toEqual({ degraded: [], total: 17 });
    expect(selectWatchHealth([healthy])).toBeNull();
    expect(selectWatchCoverage([live(source)])).toBeNull();
    expect(selectWatchCoverage([{ ...healthy, status: "stale" }])).toBeNull();
    expect(selectFocus({ servers: [degraded], threads: [], now }).watchHealth).toEqual({
      degraded: ["ours"],
      total: 7,
    });
    // A link to a merged duplicate lands on the incident that absorbed it.
    expect(findWatchItem([watched!], "dup")).toBe(watched);
    expect(findWatchItem([watched!], "missing")).toBeUndefined();
  });
  it("runs an outage clock in minutes, then hours, then days", () => {
    expect(watchClock(247_000)).toBe("4:07");
    expect(watchClock(4_272_900)).toBe("1:11:12");
    expect(watchClock(-5_000)).toBe("0:00");
    expect(watchClock(90_000_000)).toBe("1d 1h");
    const incident = { startedAt: "2026-12-16T12:00:00.000Z" };
    expect(watchStartedAt(incident)).toBe(incident.startedAt);
    expect(
      watchStartedAt({
        ...incident,
        bottomLine: {
          customers: [],
          affectedJobs: null,
          startedAt: "2026-12-16T11:58:00.000Z",
          endedAt: null,
        },
      }),
    ).toBe("2026-12-16T11:58:00.000Z");
  });
  it("states who was affected and how long the outage lasted in Pacific time", () => {
    const incident = board(a, [item("incident", "incident")]).incidents[0]!;
    const line = (bottomLine: NonNullable<typeof incident.bottomLine>, phase = "mitigated") =>
      watchBottomLine(
        { incident: { ...incident, bottomLine }, phase: phase as "mitigated" | "active_fire" },
        "2026-12-16T15:45:30.000Z",
      );
    expect(
      line({
        customers: ["Acme", "Globex"],
        affectedJobs: 14,
        startedAt: "2026-12-16T15:38:00.000Z",
        endedAt: "2026-12-16T15:42:12.000Z",
      }),
    ).toEqual({
      who: "Acme, Globex",
      jobs: "14 jobs",
      window: "07:38–07:42 PT",
      duration: "4m 12s",
      ongoing: false,
    });
    expect(
      line(
        {
          customers: ["A", "B", "C", "D", "E"],
          affectedJobs: 1,
          startedAt: "2026-12-16T15:38:00.000Z",
          endedAt: null,
        },
        "active_fire",
      ),
    ).toEqual({
      who: "A, B, C and 2 more",
      jobs: "1 job",
      window: "Since 07:38 PT",
      duration: "7m",
      ongoing: true,
    });
    expect(
      line({
        customers: [],
        affectedJobs: null,
        startedAt: "2026-12-15T07:58:00.000Z",
        endedAt: "2026-12-15T09:02:00.000Z",
      }),
    ).toMatchObject({
      who: "Customer not identified",
      jobs: null,
      window: "Dec 14 23:58–Dec 15 01:02 PT",
      duration: "1h 4m",
    });
    expect(
      line({ customers: ["Acme"], affectedJobs: null, startedAt: now, endedAt: null }),
    ).toMatchObject({ duration: null, ongoing: false });
  });
  it("reports safe and escalated transitions once across refreshes and replicas, never from stale snapshots", () => {
    const changes = createWatchTransitionTracker();
    const source = board(a, [item("incident", "incident")]);
    const state = (value: string) =>
      live({ ...source, incidents: source.incidents.map((i) => ({ ...i, state: value })) });
    expect(changes([state("OWNED")])).toEqual([]);
    expect(changes([{ ...state("CONTAINED"), status: "stale" }])).toEqual([]);
    expect(changes([state("CONTAINED"), state("CONTAINED")]).map((i) => i.tone)).toEqual(["green"]);
    expect(changes([state("FIX_VERIFIED")])).toEqual([]);
    expect(changes([state("ESCALATED")]).map((i) => i.tone)).toEqual(["red"]);
    expect(changes([state("ESCALATED")])).toEqual([]);
    expect(createWatchTransitionTracker()([state("PROVED")])).toEqual([]);
  });
  it("joins a newer pager revision to the linked machine without replaying older transitions", () => {
    const incident = board(a, [item("incident", "incident")]).incidents[0]!;
    const chat = { environmentId: a, threadId: ThreadId.make("diagnosis") };
    const first = live({ ...board(a), incidents: [{ ...incident, ...chat }] });
    const fresh = live({
      ...board(b),
      incidents: [{ ...incident, state: "FIX_VERIFIED", evidenceRev: 2 }],
    });
    const changes = createWatchTransitionTracker();
    expect(changes([first])).toEqual([]);
    expect(changes([first, fresh])).toMatchObject([{ thread: chat, tone: "green" }]);
    expect(selectCustomerWatchHistory([fresh, first])).toMatchObject([
      { thread: chat, tone: "green", replicas: [b] },
    ]);
    expect(changes([first])).toEqual([]);
    expect(changes([first, fresh])).toEqual([]);
    expect(
      selectCustomerWatchHistory([{ ...first, status: "unauthorized" }, fresh])[0]?.thread,
    ).toBeNull();
    const ask = live({ ...board(b), incidents: [{ ...incident, needsDecision: true }] });
    expect(selectCustomerWatch([ask, first])[0]?.tone).toBe("red");
    expect(selectCustomerWatch([first, ask])[0]?.tone).toBe("red");
  });
  it("clears fires into recent history once, even when a replica still reports an escalation", () => {
    const initial = board(a, [item("incident", "incident")]).incidents[0]!;
    const fire = live({ ...board(), incidents: [{ ...initial, state: "ESCALATED" }] });
    const changes = createWatchTransitionTracker();
    expect(changes([fire])).toEqual([]);
    expect(changes([{ ...fire, status: "offline" }])).toEqual([]);
    const closed = { ...initial, state: "NOT_OURS", closedAt: now };
    const recent = live({ ...board(b), customerWatchHistory: [closed] });
    expect(changes([recent, fire])).toMatchObject([{ verdict: "false_alarm", tone: "green" }]);
    expect(selectCustomerWatch([fire, recent])).toEqual([]);
    expect(changes([fire])).toEqual([]);
    expect(changes([recent])).toEqual([]);
    expect(
      selectCustomerWatchHistory([
        live({ ...recent.board!, updatedAt: "2026-12-15T10:24:00.000Z" }),
      ]),
    ).toEqual([]);
  });
  it("labels routine errands without hiding urgent priorities", () => {
    expect(taskPriorityTag("p0", true)).toBe("p0");
    expect(taskPriorityTag("p1", true)).toBe("p1");
    expect(taskPriorityTag("p2", true)).toBe("errand");
    expect(taskPriorityTag("p3", false)).toBe("p3");
    expect(taskPriorityTag(undefined, undefined)).toBeUndefined();
  });
  it("keeps check deadlines on waiting rows in the unified queue", () => {
    const threads = [shell("later"), shell("first")];
    const stages = threads.map(({ id }, i) => ({
      threadId: id,
      stage: "waiting" as const,
      runId: null,
      updatedAt: now,
      waitingOn: "Checks",
      checkAfter: i ? "2026-12-14T11:00:00Z" : "2026-12-14T08:00:00-08:00",
    }));
    const { shelves } = selectFocus({
      servers: [live({ ...board(), stages })],
      threads,
      now,
      roster: { ...lineup, benched: [chatKey("later"), chatKey("first")] },
    });
    expect(shelves.waiting.rows.map(rowId)).toEqual(["later", "first"]);
    expect(shelves.waiting.rows[1]?.deadlineAt).toBe(stages[1]?.checkAfter);
  });
  it("keeps active errands badge-free and requires evidence for review after completion", () => {
    const active = {
      ...shell("manual"),
      latestUserAuthoredMessageAt: now,
      runtime: sample.runtime,
    };
    const tagged = { ...active, source: { ...active.source, tags: ["errand"] } };
    const triaged = { ...active, id: ThreadId.make("triaged") };
    const servers = [
      live({
        ...board(),
        taskLinks: [
          {
            threadId: triaged.id,
            nodeId: "linked",
            mode: "ship",
            phase: null,
            priority: "P3",
            errand: true,
          },
        ],
      }),
    ];
    const threads = [tagged, triaged];
    const view = selectFocus({
      servers,
      threads,
      now,
      roster: lockedRoster("node:linked", chatKey("manual")),
    });
    expect(view.shelves.now.rows.map((r) => [rowId(r), r.badgeKind])).toEqual([
      ["triaged", undefined],
      ["manual", undefined],
    ]);
    expect(view.shelves.working.rows).toEqual([]);
    expect(view.shelves.now.rows[0]).toMatchObject({ priority: "p3", errand: true });
    const completed = threads.map((t) => ({
      ...t,
      runtime: null,
      latestRun: {
        runId: RunId.make("done"),
        status: "completed" as const,
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        assistantMessageId: null,
      },
    }));
    const queued = selectFocus({ servers, threads: completed, now }).shelves.waiting.rows;
    expect(queued.map(rowId)).toEqual(["triaged", "manual"]);
    expect(queued.some((row) => row.badgeKind === "review")).toBe(false);
  });
  it("merges Review, Plan, and threadless Start tasks into one lineup and keeps the overflow off it", () => {
    const reviews = Array.from({ length: 6 }, (_, i) => shell("review" + i));
    const threads = [shell("plan-top"), ...reviews, shell("approval")];
    const data: FactoryOpsStrip = {
      ...board(a, [item("approval", "needs_human")]),
      taskLinks: [
        {
          threadId: ThreadId.make("plan-top"),
          nodeId: "lever",
          mode: "probe",
          phase: "idle",
          planReady: true,
          priority: "p0",
          unlocksCount: 2,
        },
        ...reviews.map((r, i) => ({
          threadId: r.id,
          nodeId: r.id,
          mode: "ship" as const,
          phase: "ready_for_review" as const,
          priority: i === 5 ? "p0" : i === 4 ? "p1" : "p2",
          unlocksCount: i === 5 ? 5 : 0,
        })),
      ],
      readyTasks: [
        {
          environmentId: a,
          nodeId: "task-unstarted",
          title: "Unstarted high-priority task",
          landmark: "Ship cache",
          priority: "p0",
          unlocksCount: 3,
          mode: "ship",
          starterReady: true,
          project: null,
          deadlineAt: null,
          updatedAt: now,
          revision: 1,
        },
      ],
    };
    const input = { servers: [live(data)], threads, now };
    const queue = selectFocus(input).shelves.waiting.rows;
    const roster = fillRoster(lineup, queue);
    const view = selectFocus({ ...input, roster });
    expect(focusLanes).toEqual(["now", "waiting", "working"]);
    expect(view.shelves.waiting.rows[0]).toMatchObject({
      thread: { id: "approval" },
      badgeKind: "needs_you",
    });
    expect(view.roster).toMatchObject({ size: 4, filled: 4, emptySlots: 0 });
    expect(view.shelves.now.rows.map((r) => [r.slot, rowId(r), r.badgeKind])).toEqual([
      [1, "review5", "review"],
      [2, "task-unstarted", "start"],
      [3, "plan-top", "plan"],
      [4, "review4", "review"],
    ]);
    expect(isFocusTaskRow(view.shelves.now.rows[1]!)).toBe(true);
    expect(lineupAttentionState(view.shelves.now.rows[1]!)).toBe("unstarted");
    expect(isFocusThreadRow(view.shelves.now.rows[0]!)).toBe(true);
    expect(focusBadgeLabel("review")).toBe("Review");
    expect(focusBadgeLabel("plan")).toBe("Plan");
    expect(focusBadgeLabel("start")).toBe("Start");
    expect(visibleFocusRows(view, "waiting", defaultFocusExpansion)).toEqual([]);
    const waiting = visibleFocusRows(view, "waiting", { ...defaultFocusExpansion, waiting: true });
    expect(waiting).toHaveLength(5);
    expect(waiting.every((row) => row.slot === undefined)).toBe(true);
    const next = selectFocus({
      roster,
      servers: [live({ ...data, shipping: [reviews[5]!.id] })],
      threads: threads.map((t) =>
        t.id === "review4" ? { ...t, snoozedUntil: "2026-12-15T00:00:00Z" } : t,
      ),
      now,
    });
    // Shipping and snoozing both preserve the saved slot.
    expect(rowId(next.shelves.waiting.rows[0]!)).toBe("approval");
    expect(next.shelves.now.rows.map((r) => [rowId(r), r.badgeKind])).toEqual([
      ["review5", undefined],
      ["task-unstarted", "start"],
      ["plan-top", "plan"],
      ["review4", "review"],
    ]);
  });
  it("ranks the queue by queueTopAt, priority, unlocks, lever, then age", () => {
    const tasks = [
      { id: "ordinary", priority: "p2", unlocksCount: 90 },
      { id: "recent", priority: "p0", unlocksCount: 0 },
      { id: "important", priority: "p1", unlocksCount: 30 },
      { id: "lever", priority: "p0", unlocksCount: 0 },
      { id: "plan", priority: "p0", unlocksCount: 8 },
      { id: "review", priority: "p0", unlocksCount: 5 },
    ];
    const data: FactoryOpsStrip = {
      ...board(),
      taskLinks: tasks.map(({ id, priority, unlocksCount }) => ({
        threadId: ThreadId.make(id),
        nodeId: id,
        mode: "ship",
        priority,
        unlocksCount,
        coreLever: id === "lever",
        phase: id === "review" ? "ready_for_review" : "idle",
        planReady: true,
      })),
    };
    const threads = tasks.map(({ id }, i) => ({
      ...shell(id),
      updatedAt: DateTime.formatIso(DateTime.makeUnsafe(Date.parse(now) - i * 60000)),
    }));
    const { shelves } = selectFocus({ servers: [live(data)], threads, now });
    expect(shelves.now.rows).toEqual([]);
    expect(shelves.waiting.rows.map(rowId)).toEqual([
      "plan",
      "review",
      "lever",
      "recent",
      "important",
      "ordinary",
    ]);
    const boosted = data.taskLinks!.map((link, i) =>
      i < 2 ? { ...link, queueTopAt: i === 0 ? now : "2026-12-14T09:00:00Z" } : link,
    );
    const next = selectFocus({ servers: [live({ ...data, taskLinks: boosted })], threads, now });
    expect(next.shelves.waiting.rows.slice(0, 4).map(rowId)).toEqual([
      "ordinary",
      "recent",
      "plan",
      "review",
    ]);
  });

  it("caps Fill at the lineup size and leaves newly released slots empty", () => {
    const ids = ["c1", "c2", "c3", "c4", "c5", "c6"];
    const taskLinks: FactoryOpsStrip["taskLinks"] = [
      ...ids.map((id) => ({
        threadId: ThreadId.make(id),
        nodeId: id,
        mode: "ship" as const,
        priority: "p2",
        phase: "idle" as const,
        planReady: true,
        // A cram from before the lineup no longer jumps the queue or overfills it.
        crammedAt: now,
      })),
      {
        threadId: ThreadId.make("queued"),
        nodeId: "queued",
        mode: "ship" as const,
        priority: "p3",
        phase: "idle" as const,
        planReady: true,
        queueTopAt: now,
      },
    ];
    const run = (done: string[], roster = lineup) =>
      selectFocus({
        servers: [live({ ...board(), taskLinks })],
        roster,
        threads: taskLinks.map(({ threadId }) => ({
          ...shell(threadId),
          settledAt: done.includes(threadId) ? now : null,
        })),
        now,
      });
    const roster = fillRoster(lineup, run([]).shelves.waiting.rows);
    const full = run([], roster);
    expect(full.shelves.now.rows.map(rowId)).toEqual(["queued", "c1", "c2", "c3"]);
    expect(full.roster).toMatchObject({ size: 4, filled: 4 });
    expect(full.shelves.waiting.rows.map(rowId)).toEqual(["c4", "c5", "c6"]);
    const drained = run(["c1", "c2", "c3", "c4"], lockedRoster("node:queued"));
    expect(drained.shelves.now.rows.map(rowId)).toEqual(["queued"]);
    expect(drained.shelves.waiting.rows.map(rowId)).toEqual(["c5", "c6"]);
    expect(drained.roster).toMatchObject({ filled: 1, emptySlots: 3 });
    expect(rosterHasOpenSlot(drained.roster)).toBe(true);
  });
  it("keeps a review in unified Now through Replan, including exhausted review budgets", () => {
    const request = {
      ...item("review", "review_budget"),
      options: item("choice", "incident").options,
    };
    const data = {
      ...board(),
      taskLinks: [
        {
          threadId: request.threadId,
          nodeId: "rev",
          mode: "probe" as const,
          phase: "ready_for_review" as const,
          priority: "p0",
        },
      ],
    };
    const threads = [
      shell("review"),
      ...Array.from({ length: 6 }, (_, i) => ({
        ...shell("other" + i),
        hasActionableProposedPlan: true,
      })),
    ];
    const roster = lockedRoster(
      "node:rev",
      chatKey("other0"),
      chatKey("other1"),
      chatKey("other2"),
    );
    const before = selectFocus({
      servers: [live({ ...data, needsYou: [request] })],
      threads,
      now,
      roster,
    });
    expect(before.shelves.waiting.rows.map(rowId)).not.toContain("review");
    expect(before.shelves.now.rows[0]).toMatchObject({
      slot: 1,
      badgeKind: "review",
      thread: { id: "review" },
    });
    const after = selectFocus({
      roster,
      servers: [live({ ...data, planning: [request.threadId] })],
      threads: threads.map((thread) => ({ ...thread, hasActionableProposedPlan: true })),
      now,
    });
    expect(after.shelves.now.rows[0]).toMatchObject({
      slot: 1,
      badgeKind: "plan",
      thread: { id: "review" },
    });
    expect(after.shelves.now.rows.map(rowId)).toHaveLength(4);
    expect(after.shelves.waiting.rows).toHaveLength(3);
  });
  it("keeps waiting and background work quiet until a live request needs attention", () => {
    const thread = {
      ...shell("finished"),
      latestRun: { ...sample.latestRun!, status: "completed" as const, completedAt: now },
    };
    const row: FocusThreadRow = {
      kind: "thread",
      thread,
      rank: 1,
      inRoster: true,
      rosterKey: "node:first",
      receded: false,
      deadlineAt: null,
    };
    expect(lineupAttentionState(row)).toBe("your_turn");
    expect(
      lineupAttentionState({
        ...row,
        thread: { ...thread, runtime: { ...sample.runtime!, status: "idle" } },
      }),
    ).toBe("your_turn");
    for (const stage of ["review", "plan", "working", "shipping"] as const) {
      expect(lineupAttentionState({ ...row, stage })).toBe("your_turn");
      expect(focusRowLabel({ ...row, stage })).toBeNull();
    }
    expect(lineupAttentionState({ ...row, stage: "waiting" })).toBe("agent_busy");
    expect(focusRowLabel({ ...row, stage: "waiting" })).toBe("Waiting");
    for (const busy of [
      { ...row, externalWait: true },
      { ...row, thread: { ...thread, blockedOnThreadWait: true } },
      { ...row, thread: { ...thread, runningSubagentCount: 1 } },
      {
        ...row,
        thread: { ...thread, runtime: { ...sample.runtime!, status: "waiting" as const } },
      },
      {
        ...row,
        thread: {
          ...thread,
          pendingBackgroundTasks: [{ taskId: "one", kind: "subagent" as const }],
        },
      },
      {
        ...row,
        thread: { ...thread, runtime: { ...sample.runtime!, status: "preparing" as const } },
      },
    ]) {
      expect(lineupAttentionState({ ...busy, badgeKind: "review" })).toBe("agent_busy");
    }
    expect(lineupAttentionState({ ...row, stage: "waiting", wall: "needs_human" })).toBe(
      "needs_you",
    );
    expect(lineupAttentionState({ ...row, wall: "decision" })).toBe("needs_you");
    expect(lineupAttentionState({ ...row, thread: { ...thread, hasPendingApprovals: true } })).toBe(
      "needs_you",
    );
  });
  it("keeps members in their slots while they work and badges only the ones waiting on a decision", () => {
    const old = DateTime.formatIso(DateTime.makeUnsafe(Date.parse(now) - 25 * 60_000));
    const active = {
      ...shell("active"),
      runtime: sample.runtime,
      latestUserAuthoredMessageAt: old,
      pinnedAt: old,
    };
    const stage = (name: "waiting" | "working" | "shipping" | "review" | "plan") => ({
      threadId: ThreadId.make(name),
      stage: name,
      runId: null,
      updatedAt: now,
    });
    const packet = {
      ...stage("review"),
      verdict: "Ready to ship",
      whatChanged: "Rebuilt the cache",
      risk: "Cold starts",
    };
    const overview = {
      ...packet,
      goal: "Build cache",
      safeToClose: null,
      verifiedStatus: "Passed",
      sharpestRisk: packet.risk,
    };
    const stages = [
      stage("working"),
      { ...stage("waiting"), waitingOn: "CI checks" },
      stage("shipping"),
      stage("plan"),
      packet,
    ];
    const slots = [active, ...stages.slice(0, 3).map((s) => shell(s.threadId))].map((t, i) => ({
      ...item(t.id, "decision"),
      source: "checkin" as const,
      lane: "now" as const,
      activeSlot: i + 1,
    }));
    const servers = [
      live({
        ...board(),
        stages,
        activeSlots: { items: slots, used: 4, cap: 4 },
        taskLinks: stages.slice(0, 3).map((s) => ({
          threadId: s.threadId,
          nodeId: s.threadId,
          mode: "probe" as const,
          phase: "ready_for_review" as const,
        })),
        reviews: [overview],
      }),
    ];
    const plan = { ...active, id: ThreadId.make("plan"), latestUserAuthoredMessageAt: now };
    const threads = [
      active,
      plan,
      { ...shell("working"), runtime: sample.runtime },
      { ...shell("waiting"), hasActionableProposedPlan: true },
      { ...shell("shipping"), remoteWorking: true },
      shell("review"),
    ];
    const roster = lockedRoster(
      chatKey("active"),
      chatKey("plan"),
      "node:working",
      "node:waiting",
      "node:shipping",
      chatKey("review"),
    );
    const { shelves } = selectFocus({ servers, threads, now, roster });
    expect(shelves.now.rows.map((r) => [rowId(r), r.badgeKind])).toEqual([
      ["active", undefined],
      ["plan", undefined],
      ["working", undefined],
      ["waiting", undefined],
      ["shipping", undefined],
      ["review", "review"],
    ]);
    expect(shelves.working.rows).toEqual([]);
    expect(focusRowLabel(shelves.now.rows[2]!)).toBe("Working");
    expect(focusRowLabel(shelves.now.rows[3]!)).toBe("Waiting · CI checks");
    const finished = selectFocus({
      servers,
      threads: threads.map((thread) => ({
        ...thread,
        runtime: null,
        remoteWorking: false,
        latestRun: { ...sample.latestRun!, status: "completed" as const, completedAt: now },
      })),
      now,
      roster,
    });
    for (const index of [2, 4]) {
      const row = finished.shelves.now.rows[index]!;
      expect(row).toMatchObject({ lineupState: "your_turn", badgeKind: "your_turn" });
      expect(focusRowLabel(row)).toBeNull();
    }
    expect(focusRowLabel(finished.shelves.now.rows[3]!)).toBe("Waiting · CI checks");
    const longPlan = {
      ...plan,
      latestRun: {
        runId: RunId.make("long-plan"),
        startedAt: old,
        requestedAt: old,
        completedAt: null,
        status: "running" as const,
        assistantMessageId: null,
      },
    };
    expect(
      selectFocus({ servers, threads: [longPlan], now, roster }).shelves.now.rows.map((r) => [
        rowId(r),
        r.badgeKind,
      ]),
    ).toEqual([["plan", undefined]]);
    expect(
      shelves.now.rows.flatMap((r) => (r.kind === "thread" && r.overview ? [r.overview] : [])),
    ).toEqual([overview]);
    const later = selectFocus({
      roster,
      servers,
      threads: [
        { ...plan, latestUserAuthoredMessageAt: old },
        { ...shell("working"), hasPendingApprovals: true },
      ],
      now,
    });
    expect(later.shelves.now.rows.map((r) => [rowId(r), r.badgeKind])).toEqual([
      ["plan", undefined],
      ["working", "approval"],
    ]);
    expect(later.shelves.waiting.rows).toEqual([]);
    expect(later.shelves.working.rows).toEqual([]);
  });
  it("uses the lineup size as the exact cap and keeps the queue collapsed", () => {
    const slots = Array.from({ length: 4 }, (_, i) => ({
      ...item("slot" + i, "decision"),
      source: "checkin" as const,
      lane: "now" as const,
      activeSlot: i + 1,
    }));
    const threads = [
      { ...shell("extra"), pinnedAt: now, runtime: sample.runtime },
      ...slots.map((s) => shell(s.id)),
      { ...shell("steering"), latestUserAuthoredMessageAt: now },
    ];
    const servers = [live({ ...board(), activeSlots: { items: slots, used: 4, cap: 4 } })];
    const roster = lockedRoster(
      chatKey("extra"),
      chatKey("slot0"),
      chatKey("slot1"),
      chatKey("slot2"),
    );
    const view = selectFocus({ servers, threads, now, roster });
    expect(view.shelves.now.rows.map(rowId)).toEqual(["extra", "slot0", "slot1", "slot2"]);
    expect(view.shelves.waiting.rows.map(rowId)).toEqual(["slot3", "steering"]);
    expect(view.shelves.working.rows).toEqual([]);
    const benched = selectFocus({
      servers,
      threads,
      now,
      roster: removeFromRoster(roster, chatKey("extra")),
    });
    expect(benched.shelves.now.rows.map(rowId)).toEqual(["slot0", "slot1", "slot2"]);
    expect(benched.shelves.waiting.rows.map(rowId)).toEqual(["extra", "slot3", "steering"]);
    expect(visibleFocusRows(benched, "waiting", defaultFocusExpansion)).toEqual([]);
    expect(
      selectFocus({ servers: [live()], threads, now }).shelves.waiting.rows.map(rowId),
    ).toEqual(["extra", "slot0", "slot1", "slot2", "slot3", "steering"]);
  });
  describe("roster", () => {
    const ready = (nodeId: string, priority: string) => ({
      environmentId: a,
      nodeId,
      title: nodeId,
      priority,
      unlocksCount: 0,
      mode: "ship" as const,
      starterReady: true,
      project: null,
      deadlineAt: null,
      updatedAt: now,
      revision: 1,
    });
    const link = (id: string, priority: string) => ({
      threadId: ThreadId.make(id),
      nodeId: id,
      mode: "ship" as const,
      phase: "ready_for_review" as const,
      priority,
    });
    const reviews = ["r1", "r2", "r3", "r4"];
    const data: FactoryOpsStrip = {
      ...board(),
      taskLinks: reviews.map((id) => link(id, "p1")),
      readyTasks: [ready("next", "p2"), ready("later", "p3")],
    };
    const threads = reviews.map((id) => shell(id));
    const fullRoster = lockedRoster(...reviews.map(taskRosterKey));
    const select = (
      roster = lineup,
      input: { data?: FactoryOpsStrip; threads?: ReturnType<typeof shell>[] } = {},
    ) =>
      selectFocus({
        servers: [live(input.data ?? data)],
        threads: input.threads ?? threads,
        now,
        roster,
      });
    const ids = (rows: readonly FocusRow[]) => rows.map(rowId);

    it("keeps an unlinked chat in Queue and ranks running work above unstarted tasks", () => {
      const thread = shell("unlinked");
      const servers = [
        live({
          ...board(),
          readyTasks: [ready("next", "p2"), { ...ready("first", "p3"), queueTopAt: now }],
        }),
      ];
      const queue = (running: boolean) =>
        selectFocus({
          servers,
          now,
          threads: [
            { ...thread, remoteWorking: running },
            shell("workflow:internal"),
            { ...shell("later"), snoozedAt: now, snoozedUntil: "2026-12-15T00:00:00Z" },
          ],
        }).shelves.waiting.rows;
      expect(ids(queue(false))).toEqual(["first", "next", "unlinked"]);
      expect(ids(queue(true))).toEqual(["first", "unlinked", "next"]);
    });

    it("decodes old atomic rosters and round-trips manual queue order", () => {
      const legacy = { size: 5, locked: [], benched: [], emptySlots: 0 };
      const settings = decodeSparseServerSettings({ factoryRoster: legacy });
      expect(settings.factoryRoster).toEqual({ ...legacy, queuePinned: [] });
      const factoryRoster = pinToQueueTop(settings.factoryRoster, "node:next");
      expect(
        decodeSparseServerSettings(encodeSparseServerSettings({ ...settings, factoryRoster }))
          .factoryRoster,
      ).toEqual(factoryRoster);
    });

    it("orders manual pins above promotions and all other off-roster work by importance", () => {
      const base = { ...lineup, locked: reviews.map(taskRosterKey) };
      const promoted = {
        ...data,
        readyTasks: [...data.readyTasks!, { ...ready("promoted", "p3"), queueTopAt: now }],
      };
      const queue = (settings: typeof lineup) =>
        select(settings, { data: promoted }).shelves.waiting.rows;
      const top = pinToQueueTop(pinToQueueTop(base, "node:later"), "node:later");
      expect(top.queuePinned).toEqual(["node:later"]);
      expect(ids(queue(top))).toEqual(["later", "promoted", "next"]);
      expect(queue(top).map((row) => !!row.queuePinned)).toEqual([true, true, false]);
      const moved = reorderQueuePinned(top, ["node:promoted", "node:later"]);
      expect(ids(queue(moved))).toEqual(["promoted", "later", "next"]);
      expect(ids(queue(unpinFromQueue(moved, "node:later")))).toEqual([
        "promoted",
        "next",
        "later",
      ]);
    });

    it("syncs queuePinned & lineup size across machines and surfaces pinned unstarted & waiting_human tasks above Working", () => {
      const workingThread = { ...shell("work-thread", a), isFactory: true };
      const waitingHumanThread = { ...shell("wh-thread", a), isFactory: true };
      const unstartedSnapshot = {
        id: "unstarted-1",
        title: "Unstarted pinned task",
        brief: "Start this first",
        acceptance: null,
        state: "unstarted" as const,
        repo: "org/app",
        priority: "p3" as const,
        revision: 1,
        autoStart: false,
        starterTurn: null,
        waitFor: null,
        waitDeadlineAt: null,
        sleepUntil: null,
        sleepReason: null,
        humanQuestion: null,
        humanRecommended: null,
        turnsTotal: 0,
        turnsWarning: false,
        nonMergeStreak: 0,
        isEmergency: false,
        incidentKey: null,
        alarmState: "none" as const,
        alarmFireAt: null,
        emergencyDismissedAt: null,
      };
      const factoryStrip = {
        ...board(a, [
          {
            ...item("wh-thread", "needs_human"),
            id: "factory:wh-task",
            source: "checkin" as const,
          },
        ]),
        factoryBoard: {
          needsYou: ["wh-task"],
          running: ["work-task"],
          lineup: [],
          queuePinned: ["unstarted-1", "wh-task"],
          lineupSize: 6,
        },
        board: {
          emergencies: [],
          needsYou: [],
          running: [],
          sleeping: [],
          waitingRelease: [],
          ready: [unstartedSnapshot],
          providers: [],
          founderOverrides: [],
          turnsWarnings: [],
        },
        stages: [
          { threadId: workingThread.id, stage: "working" as const, runId: null, updatedAt: now },
        ],
        taskLinks: [
          {
            ...link("work-thread", "p0"),
            nodeId: "work-task",
            domain: "factory" as const,
            phase: "working" as const,
          },
          {
            ...link("wh-thread", "p2"),
            nodeId: "wh-task",
            domain: "factory" as const,
            phase: null,
          },
        ],
        readyTasks: [ready("other-ready", "p0")],
      };
      // Machine B has completely stale local settings.json; boardRoster ignores local queuePinned/size.
      const machineBLocal = {
        size: 2,
        locked: ["node:stale-seat"],
        queuePinned: ["node:stale-pin"],
        benched: [],
        emptySlots: 0,
      };
      const hydrated = boardRoster(machineBLocal, factoryStrip);
      expect(hydrated.size).toBe(6);
      expect(hydrated.locked).toEqual([]);
      expect(hydrated.queuePinned).toEqual(["node:unstarted-1", "node:wh-task"]);

      const view = selectFocus({
        servers: [live(factoryStrip)],
        threads: [workingThread, waitingHumanThread],
        roster: hydrated,
        now,
      });
      expect(view.roster.size).toBe(6);
      // A pinned waiting_human task leads the Queue in pin order, so it stays visible and unpinnable.
      expect(view.shelves.waiting.rows.map((r) => r.rosterKey)).toEqual([
        "node:unstarted-1",
        "node:wh-task",
        "node:work-task",
        "node:other-ready",
      ]);
      expect(view.shelves.waiting.rows[0]).toMatchObject({
        kind: "task",
        nodeId: "unstarted-1",
        badgeKind: "start",
        queuePinned: true,
      });
      expect(view.shelves.waiting.rows[1]).toMatchObject({
        kind: "thread",
        rosterKey: "node:wh-task",
        badgeKind: "needs_you",
        queuePinned: true,
      });
      expect(view.shelves.waiting.rows[2]).toMatchObject({
        kind: "thread",
        rosterKey: "node:work-task",
      });
      expect(view.shelves.waiting.rows[2]?.queuePinned).toBeUndefined();
    });

    it("keeps pinned waiting_human tasks visible in Queue even with a live Factory snapshot while unpinned stalls stay in Blocked", () => {
      const pinnedThread = { ...shell("pinned-wh", a), isFactory: true };
      const unpinnedThread = { ...shell("unpinned-wh", a), isFactory: true };
      const makeWaitingSnapshot = (id: string, threadId: ThreadId | null): FactoryTaskSnapshot => ({
        id,
        title: `Task ${id}`,
        brief: null,
        acceptance: null,
        state: "waiting_human",
        autonomy: "auto",
        repo: "Daniel-McGeeMarin/t3code",
        priority: "p1",
        revision: 1,
        autoStart: true,
        starterTurn: null,
        waitFor: null,
        waitDeadlineAt: null,
        sleepUntil: null,
        sleepReason: null,
        humanQuestion: "Ready to ship?",
        humanRecommended: "Ship",
        turnsTotal: 2,
        turnsWarning: false,
        nonMergeStreak: 0,
        isEmergency: false,
        incidentKey: null,
        alarmState: "none",
        alarmFireAt: null,
        emergencyDismissedAt: null,
        ...(threadId
          ? {
              turns: [
                {
                  id: `${id}-turn-1`,
                  taskId: id,
                  role: "execute",
                  turnSeq: 1,
                  state: "ended",
                  ending: "needs_human",
                  threadId,
                  environmentId: a,
                  threadBookmarkMsgId: null,
                  reuseThread: false,
                  brief: null,
                  triggeredBy: null,
                  startedAt: null,
                  endedAt: now,
                },
              ],
            }
          : {}),
      });
      const strip: FactoryOpsStrip = {
        ...board(a, [
          {
            ...item("pinned-wh", "needs_human"),
            id: "factory:td-pinned",
            source: "checkin",
          },
          {
            ...item("unpinned-wh", "needs_human"),
            id: "factory:td-unpinned",
            source: "checkin",
          },
        ]),
        factoryBoard: {
          needsYou: ["td-pinned", "td-unpinned", "td-threadless-wh", "td-remote-wh"],
          running: [],
          lineup: [],
          queuePinned: ["td-pinned", "td-threadless-wh", "td-remote-wh"],
          lineupSize: 4,
        },
        board: {
          emergencies: [],
          needsYou: [
            makeWaitingSnapshot("td-pinned", pinnedThread.id),
            makeWaitingSnapshot("td-unpinned", unpinnedThread.id),
            makeWaitingSnapshot("td-threadless-wh", null),
            makeWaitingSnapshot("td-remote-wh", null),
          ],
          running: [],
          sleeping: [],
          waitingRelease: [],
          ready: [],
          providers: [],
          founderOverrides: [],
          turnsWarnings: [],
        },
        // A pinned waiting_human task whose thread isn't loaded still arrives in readyTasks.
        readyTasks: [ready("td-remote-wh", "p1")],
        taskLinks: [
          {
            ...link("pinned-wh", "p1"),
            nodeId: "td-pinned",
            domain: "factory",
            phase: null,
          },
          {
            ...link("unpinned-wh", "p1"),
            nodeId: "td-unpinned",
            domain: "factory",
            phase: null,
          },
        ],
      };
      const view = selectFocus({
        servers: [live(strip)],
        threads: [pinnedThread, unpinnedThread],
        now,
      });
      expect(view.shelves.waiting.rows.map((row) => row.rosterKey)).toEqual([
        "node:td-pinned",
        "node:td-threadless-wh",
        "node:td-remote-wh",
        "node:td-unpinned",
      ]);
      expect(view.shelves.waiting.rows[3]).toMatchObject({ badgeKind: "needs_you" });
      expect(view.shelves.waiting.rows[0]).toMatchObject({
        kind: "thread",
        rosterKey: "node:td-pinned",
        badgeKind: "needs_you",
        wall: "needs_human",
        queuePinned: true,
      });
      expect(view.shelves.waiting.rows[1]).toMatchObject({
        kind: "task",
        nodeId: "td-threadless-wh",
        badgeKind: "needs_you",
        queuePinned: true,
      });
      expect(view.shelves.waiting.rows[2]).toMatchObject({
        kind: "task",
        nodeId: "td-remote-wh",
        badgeKind: "needs_you",
        queuePinned: true,
      });
    });

    it("keeps pinned threadless unstarted tasks visible in Queue when a matching project scope filter is active", () => {
      const t3Project: FocusScopedProject = {
        environmentId: a,
        id: ProjectId.make("proj-t3code"),
        title: "t3code",
        workspaceRoot: "/home/xia/t3code",
        repositoryIdentity: {
          canonicalKey: "github.com/pingdotgg/t3code",
          displayName: "pingdotgg/t3code",
          owner: "pingdotgg",
          name: "t3code",
          rootPath: "/home/xia/t3code",
          origin: {
            canonicalKey: "github.com/daniel-mcgeemarin/t3code",
            displayName: "Daniel-McGeeMarin/t3code",
          },
        },
      };
      const ciBaseProject: FocusScopedProject = {
        environmentId: a,
        id: ProjectId.make("proj-ci-base"),
        title: "graphide-ci-base",
        workspaceRoot: "/home/xia/Documents/startup/Graphide/graphide-ci-base",
        repositoryIdentity: {
          canonicalKey: "github.com/graphidehq/graphide-ci-base",
          displayName: "GraphideHQ/graphide-ci-base",
          owner: "GraphideHQ",
          name: "graphide-ci-base",
        },
      };
      const localOnlyProject: FocusScopedProject = {
        environmentId: a,
        id: ProjectId.make("proj-local-t3"),
        title: "t3code",
        workspaceRoot: "/home/xia/local/t3code",
        repositoryIdentity: null,
      };
      const makeUnstarted = (id: string, repo: string | null): FactoryTaskSnapshot => ({
        id,
        title: `Task ${id}`,
        brief: "Do the work",
        acceptance: null,
        state: "unstarted",
        repo,
        priority: "p2",
        revision: 1,
        autoStart: false,
        starterTurn: null,
        waitFor: null,
        waitDeadlineAt: null,
        sleepUntil: null,
        sleepReason: null,
        humanQuestion: null,
        humanRecommended: null,
        turnsTotal: 0,
        turnsWarning: false,
        nonMergeStreak: 0,
        isEmergency: false,
        incidentKey: null,
        alarmState: "none",
        alarmFireAt: null,
        emergencyDismissedAt: null,
      });
      const t3Thread = {
        ...shell("t3-waiting", a),
        isFactory: true,
        projectId: t3Project.id,
      };
      const strip: FactoryOpsStrip = {
        ...board(a, [
          {
            ...item("t3-waiting", "needs_human"),
            id: "factory:t3-wh",
            source: "checkin",
          },
        ]),
        factoryBoard: {
          needsYou: ["t3-wh"],
          running: [],
          lineup: [],
          queuePinned: [
            "t3-fork-pin",
            "t3-ssh-pin",
            "t3-label-pin",
            "t3-short-pin",
            "t3-wh",
            "ci-base-pin",
            "wrong-org-pin",
            "no-repo-pin",
          ],
          lineupSize: 4,
        },
        board: {
          emergencies: [],
          needsYou: [
            {
              ...makeUnstarted("t3-wh", "Daniel-McGeeMarin/t3code"),
              state: "waiting_human",
              autonomy: "auto",
            },
          ],
          running: [],
          sleeping: [],
          waitingRelease: [],
          ready: [
            makeUnstarted("t3-fork-pin", "Daniel-McGeeMarin/t3code"),
            makeUnstarted("t3-ssh-pin", "ssh://git@github.com/Daniel-McGeeMarin/t3code.git"),
            makeUnstarted("t3-label-pin", "Daniel-McGeeMarin/t3code"),
            makeUnstarted("t3-short-pin", "t3code"),
            makeUnstarted("ci-base-pin", "GraphideHQ/graphide-ci-base"),
            makeUnstarted("wrong-org-pin", "OtherOrg/t3code"),
            makeUnstarted("no-repo-pin", null),
          ],
          providers: [],
          founderOverrides: [],
          turnsWarnings: [],
        },
        // Overlapping readyTasks row carries a cluster label (`project`) while the Factory snapshot carries `repo`.
        readyTasks: [
          {
            ...ready("t3-label-pin", "p2"),
            project: "Client UI",
          },
        ],
        taskLinks: [
          {
            ...link("t3-waiting", "p1"),
            nodeId: "t3-wh",
            domain: "factory",
            phase: null,
          },
        ],
      };

      const t3Scoped = selectFocus({
        servers: [live(strip)],
        threads: [t3Thread],
        scopedProjectKeys: new Set([`${a}:${t3Project.id}`]),
        projects: [t3Project, ciBaseProject],
        now,
      });
      expect(t3Scoped.shelves.waiting.rows.map((row) => row.rosterKey)).toEqual([
        "node:t3-fork-pin",
        "node:t3-ssh-pin",
        "node:t3-label-pin",
        "node:t3-short-pin",
        "node:t3-wh",
      ]);
      expect(t3Scoped.shelves.waiting.rows.every((row) => row.queuePinned)).toBe(true);

      const ciScoped = selectFocus({
        servers: [live(strip)],
        threads: [t3Thread],
        scopedProjectKeys: new Set([`${a}:${ciBaseProject.id}`]),
        projects: [t3Project, ciBaseProject],
        now,
      });
      expect(ciScoped.shelves.waiting.rows.map((row) => row.rosterKey)).toEqual([
        "node:ci-base-pin",
      ]);

      // Without repositoryIdentity, a short name matches the local project but an owner-qualified repo does not.
      const localOnlyScoped = selectFocus({
        servers: [live(strip)],
        threads: [t3Thread],
        scopedProjectKeys: new Set([`${a}:${localOnlyProject.id}`]),
        projects: [localOnlyProject],
        now,
      });
      expect(localOnlyScoped.shelves.waiting.rows.map((row) => row.rosterKey)).toEqual([
        "node:t3-short-pin",
      ]);

      // Empty scope hides every thread and threadless task.
      const emptyScoped = selectFocus({
        servers: [live(strip)],
        threads: [t3Thread],
        scopedProjectKeys: new Set(),
        projects: [t3Project, ciBaseProject],
        now,
      });
      expect(focusLanes.flatMap((lane) => emptyScoped.shelves[lane].rows)).toEqual([]);
    });

    it("keeps pinned open tasks visible when their primary thread is settled or archived and skips parked pins on Fill", () => {
      const settledThread = { ...shell("settled-pin", a), isFactory: true, settledAt: now };
      const archivedThread = { ...shell("archived-pin", a), isFactory: true, archivedAt: now };
      const parkedSnapshot = {
        id: "parked-pin",
        title: "Parked pinned task",
        brief: null,
        acceptance: null,
        state: "parked" as const,
        repo: "org/app",
        priority: "p1" as const,
        revision: 1,
        autoStart: false,
        starterTurn: null,
        waitFor: null,
        waitDeadlineAt: null,
        sleepUntil: null,
        sleepReason: null,
        humanQuestion: null,
        humanRecommended: null,
        turnsTotal: 0,
        turnsWarning: false,
        nonMergeStreak: 0,
        isEmergency: false,
        incidentKey: null,
        alarmState: "none" as const,
        alarmFireAt: null,
        emergencyDismissedAt: null,
      };
      const strip = {
        ...board(a),
        factoryBoard: {
          needsYou: [],
          running: [],
          lineup: [],
          queuePinned: ["parked-pin", "settled-task", "archived-task"],
          lineupSize: 2,
        },
        board: {
          emergencies: [],
          needsYou: [],
          running: [],
          sleeping: [],
          waitingRelease: [],
          ready: [parkedSnapshot],
          providers: [],
          founderOverrides: [],
          turnsWarnings: [],
        },
        taskLinks: [
          {
            ...link("settled-pin", "p2"),
            nodeId: "settled-task",
            domain: "factory" as const,
            phase: null,
          },
          {
            ...link("archived-pin", "p2"),
            nodeId: "archived-task",
            domain: "factory" as const,
            phase: null,
          },
        ],
        readyTasks: [ready("archived-task", "p2"), ready("open-next", "p2")],
      };
      const roster = boardRoster(DEFAULT_FACTORY_ROSTER_SETTINGS, strip);
      const view = selectFocus({
        servers: [live(strip)],
        threads: [settledThread],
        allThreads: [settledThread, archivedThread],
        roster,
        now,
      });
      expect(view.shelves.waiting.rows.map((row) => row.rosterKey)).toEqual([
        "node:parked-pin",
        "node:settled-task",
        "node:archived-task",
        "node:open-next",
      ]);
      expect(view.shelves.waiting.rows[0]).toMatchObject({
        kind: "task",
        parked: true,
        queuePinned: true,
      });
      expect(view.shelves.waiting.rows[1]).toMatchObject({ kind: "thread", queuePinned: true });
      expect(view.shelves.waiting.rows[2]).toMatchObject({
        kind: "task",
        nodeId: "archived-task",
        queuePinned: true,
      });
      // Fill must skip parked pinned tasks (Factory rejects parked seats) and fill open tasks instead.
      const filled = fillRoster(roster, view.shelves.waiting.rows);
      expect(filled.locked).toEqual(["node:settled-task", "node:archived-task"]);
    });

    it.each([a, b])("fills a locked seat before its thread arrives on %s", (environmentId) => {
      const thread = shell("attempt", environmentId);
      const input = {
        now,
        threads: [],
        servers: [
          live({
            ...board(),
            taskLinks: [
              {
                ...link("attempt", "p2"),
                environmentId,
                nodeId: "job",
                domain: "factory" as const,
                phase: "working" as const,
              },
            ],
            readyTasks: [{ ...ready("job", "p2"), autonomy: "auto" as const, runnable: false }],
          }),
        ],
      };
      expect(selectFocus(input).shelves.waiting.rows).toEqual([]);
      const roster = lockedRoster("node:job");
      const pending = selectFocus({ ...input, roster });
      expect(pending.roster.filled).toBe(1);
      expect(pending.shelves.now.rows).toMatchObject([
        { kind: "task", nodeId: "job", badgeKind: "queued", slot: 1 },
      ]);
      const launched = selectFocus({ ...input, roster, allThreads: [thread] });
      expect(launched.roster.filled).toBe(1);
      expect(launched.shelves.now.rows).toMatchObject([{ kind: "thread", thread, slot: 1 }]);
      expect(launched.shelves.waiting.rows).toEqual([]);
    });

    it("retains a finished lock from older shells until explicit unlock, even when settled", () => {
      const member = { ...shell("finished", a, false), settledAt: now };
      const servers = [
        live({
          ...board(),
          taskLinks: [{ ...link("finished", "p2"), domain: "factory", phase: "completed" }],
          readyTasks: [ready("finished", "p2")],
        }),
      ];
      const input = { servers, threads: [], allThreads: [member], now };
      const locked = addToRoster(lineup, "node:finished");
      const before = selectFocus({ ...input, roster: locked });
      expect(before.shelves.now.rows).toMatchObject([{ taskCompleted: true, inRoster: true }]);
      expect(before.shelves.waiting.rows).toEqual([]);
      expect(before.settled).toEqual([]);
      const after = selectFocus({ ...input, roster: removeFromRoster(locked, "node:finished") });
      expect(after.roster.emptySlots).toBe(4);
      expect(after.empty).toBe(true);
      expect(after.settled).toEqual([member]);
      expect(after.shelves.waiting.rows).toEqual([]);
      for (const hidden of [
        { ...member, archivedAt: now },
        { ...member, deletedAt: now },
      ]) {
        for (const roster of [locked, lineup]) {
          const view = selectFocus({ ...input, roster, allThreads: [hidden] });
          expect(view.roster.filled).toBe(0);
          expect(view.shelves.waiting.rows).toEqual([]);
        }
      }
    });

    it("keeps every unlocked candidate in Queue until Fill, even when a higher priority blocker arrives", () => {
      const initial = select();
      expect(initial.empty).toBe(false);
      expect(initial.roster).toMatchObject({ filled: 0, emptySlots: 4 });
      expect(ids(initial.shelves.waiting.rows)).toEqual([...reviews, "next", "later"]);

      const filled = fillRoster(lineup, initial.shelves.waiting.rows);
      expect(filled).toEqual(fullRoster);
      const refreshed = select(filled, {
        data: {
          ...data,
          stages: [{ threadId: threads[0]!.id, stage: "working", runId: null, updatedAt: now }],
          readyTasks: [...data.readyTasks!, { ...ready("blocker", "p0"), unlocksCount: 10 }],
        },
      });
      expect(refreshed.shelves.now.rows.map((r) => [r.slot, rowId(r)])).toEqual([
        [1, "r1"],
        [2, "r2"],
        [3, "r3"],
        [4, "r4"],
      ]);
      expect(ids(refreshed.shelves.waiting.rows)).toEqual(["blocker", "next", "later"]);
      const missing = select(filled, { threads: threads.slice(1) });
      expect(ids(missing.shelves.now.rows)).toEqual(["r2", "r3", "r4"]);
      expect(missing.roster.emptySlots).toBe(1);
    });

    it("fills from pins and then Queue order, leaving benched rows until last", () => {
      const removed = removeFromRoster(fullRoster, "node:r2");
      expect(removeFromRoster(removed, "node:r2")).toEqual(removed);
      expect(removed).toMatchObject({
        locked: ["node:r1", "node:r3", "node:r4"],
        benched: ["node:r2"],
        emptySlots: 1,
      });
      const view = select(removed);
      expect(view.roster).toMatchObject({ filled: 3, emptySlots: 1 });
      expect(ids(view.shelves.waiting.rows)).toEqual(["r2", "next", "later"]);
      expect(fillRoster(removed, view.shelves.waiting.rows).locked).toEqual([
        ...removed.locked,
        "node:next",
      ]);
      const pinned = pinToQueueTop(removed, "node:later");
      const filled = fillRoster(pinned, select(pinned).shelves.waiting.rows);
      expect(filled).toEqual({
        ...removed,
        locked: [...removed.locked, "node:later"],
        queuePinned: [],
        emptySlots: 0,
      });
      expect(addToRoster(filled, "node:next")).toEqual(filled);
      const benchOnly = select(removed, { data: { ...data, readyTasks: [] } });
      expect(fillRoster(removed, benchOnly.shelves.waiting.rows)).toEqual(
        lockedRoster(...removed.locked, "node:r2"),
      );
    });

    it("shows off-lineup requests in the Queue and keeps members in their slots without changing notifications", () => {
      const asking = (roster: typeof lineup, kind: "needs_human" | "approval" | "review") => {
        const servers = [
          live({
            ...data,
            needsYou: kind === "needs_human" ? [item("r2", "needs_human")] : [],
          }),
        ];
        const all = threads.map((t) =>
          t.id === "r2" && kind === "approval" ? { ...t, hasPendingApprovals: true } : t,
        );
        const view = selectFocus({ servers, threads: all, now, roster });
        const muted = isThreadMutedByRoster(all[1]!, servers, view.roster.keys);
        return { view, muted };
      };
      const benched = removeFromRoster(fullRoster, taskRosterKey("r2"));
      for (const kind of ["needs_human", "approval", "review"] as const) {
        const { view, muted } = asking(benched, kind);
        expect(ids(view.shelves.now.rows)).not.toContain("r2");
        expect(view.shelves.waiting.rows[0]).toMatchObject({
          thread: { id: "r2" },
          badgeKind: kind === "needs_human" ? "needs_you" : kind,
        });
        expect(muted).toBe(true);
      }
      for (const kind of ["needs_human", "approval"] as const) {
        const { view, muted } = asking(fullRoster, kind);
        expect(ids(view.shelves.waiting.rows)).not.toContain("r2");
        expect(ids(view.shelves.now.rows)).toEqual(["r1", "r2", "r3", "r4"]);
        expect(view.shelves.now.rows[1]).toMatchObject({
          inRoster: true,
          slot: 2,
          lineupState: "needs_you",
          badgeKind: kind === "approval" ? "approval" : "needs_you",
        });
        expect(view.roster.filled).toBe(4);
        expect(muted).toBe(false);
      }
      // A chat outside the Factory is never gated.
      expect(isThreadMutedByRoster(shell("chat", a, false), [live(data)], new Set())).toBe(false);
    });

    it("keeps a working member in its slot and a removed one quiet in the queue", () => {
      const stages = [
        { threadId: ThreadId.make("r1"), stage: "working" as const, runId: null, updatedAt: now },
      ];
      const busy = { ...data, stages };
      const view = selectFocus({
        servers: [live(busy)],
        threads: threads.map((thread) =>
          thread.id === "r1" ? { ...thread, runtime: sample.runtime } : thread,
        ),
        now,
        roster: fullRoster,
      });
      expect(view.shelves.now.rows.map((row) => [row.slot, rowId(row), row.badgeKind])).toEqual([
        [1, "r1", undefined],
        [2, "r2", "review"],
        [3, "r3", "review"],
        [4, "r4", "review"],
      ]);
      expect(focusRowLabel(view.shelves.now.rows[0]!)).toBe("Working");
      const benched = select(removeFromRoster(fullRoster, taskRosterKey("r1")), { data: busy });
      expect(ids(benched.shelves.waiting.rows)).toContain("r1");
      expect(ids(benched.shelves.now.rows)).toEqual(["r2", "r3", "r4"]);
    });

    it("grows with open slots and trims only trailing locks when shrinking", () => {
      const grown = resizeRoster(fullRoster, 1);
      expect(select(grown).roster).toMatchObject({ size: 5, filled: 4, emptySlots: 1 });
      expect(resizeRoster(grown, -1)).toEqual(fullRoster);
      const shrunk = resizeRoster(fullRoster, -1);
      expect(shrunk).toEqual({
        ...lineup,
        size: 3,
        locked: ["node:r1", "node:r2", "node:r3"],
        benched: ["node:r4"],
      });
      expect(ids(select(shrunk).shelves.waiting.rows)).toEqual(["r4", "next", "later"]);
      expect(resizeRoster({ ...lineup, size: 12 }, 1).size).toBe(12);
      expect(resizeRoster({ ...lineup, size: 1 }, -1).size).toBe(1);
    });

    it("deals one slot across link changes, including duplicate locks on a settled thread", () => {
      const chat = { ...shell("chat"), settledAt: now };
      const task = { ...link("chat", "p1"), nodeId: "job", phase: "completed" as const };
      const linked = [live({ ...board(), taskLinks: [task] })];
      const unlinked = [live(board())];
      const view = (servers: FocusServer[], ...keys: string[]) =>
        selectFocus({
          servers,
          threads: [chat, shell("next")],
          roster: lockedRoster(...keys, chatKey("next")),
          now,
        });
      const raw = chatKey("chat");
      const cold = selectFocus({
        servers: unlinked,
        threads: [],
        allThreads: [chat],
        roster: lockedRoster(raw),
        now,
      });
      expect(cold.shelves.now.rows.map(rowId)).toEqual(["chat"]);
      const node = taskRosterKey("job");
      for (const result of [
        view(unlinked, raw),
        view(linked, raw),
        view(linked, node),
        view(linked, raw, node),
        view(linked, node, raw),
        view(unlinked, raw, node),
      ]) {
        expect(result.shelves.now.rows.map((row) => [rowId(row), row.slot])).toEqual([
          ["chat", 1],
          ["next", 2],
        ]);
        expect(result.roster).toMatchObject({ filled: 2, emptySlots: 2 });
        expect(result.settled).toEqual([]);
        expect(result.shelves.waiting.rows).toEqual([]);
      }
      const resolved = resolveFactoryRoster(lockedRoster(raw, node, chatKey("chat", b)), linked);
      expect(removeFromRoster(resolved, node)).toMatchObject({
        locked: [chatKey("chat", b)],
        emptySlots: 1,
      });
      expect(isThreadMutedByRoster(chat, linked, new Set([raw]))).toBe(false);
    });

    it("keeps a locked Start task in its slot once its chat appears", () => {
      const locked = lockedRoster("node:later", "node:r1", "node:r2", "node:r3");
      const before = select(locked);
      expect(before.shelves.now.rows.map((row) => [row.slot, rowId(row), row.kind])).toEqual([
        [1, "later", "task"],
        [2, "r1", "thread"],
        [3, "r2", "thread"],
        [4, "r3", "thread"],
      ]);
      const started: FactoryOpsStrip = {
        ...data,
        readyTasks: [ready("next", "p2")],
        taskLinks: [
          ...data.taskLinks!,
          { threadId: ThreadId.make("spawned"), nodeId: "later", mode: "ship", phase: null },
        ],
        stages: [
          { threadId: ThreadId.make("spawned"), stage: "working", runId: null, updatedAt: now },
        ],
      };
      const spawned = shell("spawned");
      const after = select(locked, { data: started, threads: [...threads, spawned] });
      expect(after.shelves.now.rows.map((row) => [row.slot, rowId(row), row.rosterKey])).toEqual([
        [1, "spawned", "node:later"],
        [2, "r1", "node:r1"],
        [3, "r2", "node:r2"],
        [4, "r3", "node:r3"],
      ]);
      expect(threadRosterKey(spawned, [live(started)])).toBe("node:later");
      expect(threadRosterKey(shell("loose"), [live(started)])).toBe(chatKey("loose"));
    });

    it("shares the lineup across every project and shows only the scoped part of it", () => {
      const scoped = selectFocus({
        servers: [live(data)],
        threads,
        now,
        roster: fullRoster,
        scopedProjectKeys: new Set<string>(),
      });
      expect(scoped.roster).toMatchObject({ size: 4, filled: 4 });
      expect(focusLanes.flatMap((lane) => scoped.shelves[lane].rows)).toEqual([]);
    });
  });
  it("puts a fresh plan in Now ahead of an old brief and queues overflow into Queue when four slots are taken", () => {
    const task = shell("plan");
    const plan = {
      ...board(),
      planning: [task.id],
      taskLinks: [
        {
          threadId: task.id,
          nodeId: "1",
          mode: "probe" as const,
          phase: "ready_for_review" as const,
        },
      ],
    };
    const view = selectFocus({
      servers: [live(plan)],
      threads: [task],
      now,
      roster: lockedRoster("node:1"),
    });
    expect(view.shelves.now.rows[0]).toMatchObject({ badgeKind: "plan", thread: { id: task.id } });
    const slots = Array.from({ length: 4 }, (_, i) => ({
      ...item("slot" + i, "decision"),
      source: "checkin" as const,
      lane: "now" as const,
      activeSlot: i + 1,
    }));
    const full = selectFocus({
      servers: [
        live({
          ...plan,
          activeSlots: { items: slots, used: 4, cap: 4 },
          taskLinks: [
            ...plan.taskLinks,
            ...slots.map((s) => ({
              threadId: s.threadId,
              nodeId: s.id,
              mode: "ship" as const,
              priority: "p0",
              phase: "idle" as const,
            })),
          ],
        }),
      ],
      roster: lockedRoster(...slots.map((slot) => taskRosterKey(slot.id))),
      threads: [task, ...slots.map((s) => shell(s.id))],
      now,
    });
    expect(full.shelves.now.rows).toHaveLength(4);
    expect(full.shelves.waiting.rows[0]).toMatchObject({ thread: { id: task.id } });
  });
  it("requires a current, substantive overview or an explicit review signal regardless of duration and author", () => {
    const finished = (id: string, seconds: number) => ({
      ...shell(id),
      latestRun: {
        runId: RunId.make(id),
        status: "completed" as const,
        requestedAt: now,
        startedAt: DateTime.formatIso(DateTime.makeUnsafe(Date.parse(now) - seconds * 1000)),
        completedAt: now,
        assistantMessageId: null,
      },
    });
    const probe = finished("probe", 45);
    const pending = shell("pending");
    const threads = [
      finished("fast", 119),
      finished("slow", 120),
      probe,
      pending,
      { ...finished("child", 1), source: { ...sample.source, createdBy: "agent" as const } },
      { ...finished("settled", 130), settledAt: now },
      { ...finished("snooze", 130), snoozedUntil: "2026-12-15T00:00:00Z" },
    ];
    const brief = {
      goal: "Release",
      whatChanged: "Built and verified the new release package.",
      verifiedStatus: "Green",
      sharpestRisk: "Nothing recorded",
      safeToClose: null,
      threadId: probe.id,
      runId: "probe",
    };
    const servers = [
      live({
        ...board(),
        reviews: [
          brief,
          { ...brief, threadId: ThreadId.make("fast"), runId: "old" },
          {
            ...brief,
            threadId: ThreadId.make("slow"),
            runId: "slow",
            whatChanged: "No change summary recorded.",
          },
          { ...brief, threadId: ThreadId.make("child"), runId: "child", whatChanged: "Copy that." },
        ],
        taskLinks: [
          { threadId: probe.id, nodeId: "1", mode: "probe", phase: null },
          { threadId: pending.id, nodeId: "2", mode: "ship", phase: "ready_for_review" },
        ],
      }),
    ];
    const view = selectFocus({ servers, threads, now });
    const reviews = view.shelves.waiting.rows.filter((row) => row.badgeKind === "review");
    expect(reviews.map(rowId)).toEqual(["probe", "pending"]);
    expect(reviews[0]).toMatchObject({ overview: brief });
  });
  it("opens a direct child request in its real thread while respecting project and machine scope", () => {
    const child = shell("child");
    const servers = [live(board(a, [item("child", "needs_human")])), live(board(b))];
    const input = {
      servers,
      roster: lockedRoster(chatKey("child")),
      threads: [shell("parent")],
      allThreads: [child, shell("parent")],
      now,
    };
    const scope = new Set([a + ":" + child.projectId]);
    const scopedRow = selectFocus({ ...input, scopedProjectKeys: scope }).shelves.now.rows[0];
    expect(scopedRow && isFocusThreadRow(scopedRow) ? scopedRow.thread : null).toBe(child);
    expect(selectFocus({ ...input, environmentId: b }).empty).toBe(true);
    expect(selectFocus({ ...input, scopedProjectKeys: new Set(["one:other"]) }).empty).toBe(true);
    // An archived chat's leftover request never marks the lineup partial.
    const archived = selectFocus({ ...input, allThreads: [{ ...child, archivedAt: now }] });
    expect(archived.shelves.now.status).toBe("live");
    expect(archived.shelves.waiting.status).toBe("live");
  });
  it("ignores offline workflows only when a live server in scope supplies them", () => {
    const offline = { status: "offline", asOf: null } as const;
    const local = board();
    const sources = { ...local.sources, workflows: offline };
    const secondary = live({ ...local, sources });
    const primary = live(board(b));
    const input = { servers: [secondary, primary], threads: [], now };
    const merged = selectFocus(input);
    expect(merged.retry).toEqual([]);

    const scoped = selectFocus({ ...input, environmentId: a });
    expect(scoped.retry).toEqual([a]);
    const both = selectFocus({ ...input, servers: [secondary, live({ ...board(b), sources })] });
    expect(both.retry).toEqual([a, b]);
    const cached = selectFocus({ ...input, servers: [secondary, { ...primary, status: "stale" }] });
    expect(cached.retry).toEqual([a, b]);

    for (const source of ["threads", "pager", "checkin", "workflows"] as const) {
      const failure = source === "workflows" ? { ...fresh, status: "stale" as const } : offline;
      const failed = live({ ...local, sources: { ...sources, [source]: failure } });
      const view = selectFocus({ ...input, servers: [failed, primary] });
      const degraded = source === "threads" || source === "checkin";
      expect(view.shelves.now.status).toBe(degraded ? "partial" : "live");
      expect(view.shelves.waiting.status).toBe(degraded ? "partial" : "live");
      expect(view.empty).toBe(!degraded);
      expect(view.retry).toEqual([a]);
    }
  });

  it("has no counts during loading, cached failure, 401 or partial data and never verifies a false empty", () => {
    const ready = board();
    expect(readFocusServer(a, AsyncResult.initial(), true)?.status).toBe("loading");
    expect(readFocusServer(a, AsyncResult.success(ready), false)?.status).toBe("stale");
    expect(readFocusServer(a, AsyncResult.success(board(b)), true)?.status).toBe("offline");
    const fail = (status: number) =>
      AsyncResult.failure<FactoryOpsStrip, FocusRequestError>(
        Cause.fail(new FocusRequestError({ status, message: "error" })),
      );
    expect(readFocusServer(a, fail(503), true)?.status).toBe("offline");
    expect(readFocusServer(a, fail(401), true)?.status).toBe("unauthorized");
    expect(readFocusServer(a, fail(404), true)).toBeNull();
    const stale = readFocusServer(
      a,
      AsyncResult.failure(Cause.fail("offline"), {
        previousSuccess: Option.some(AsyncResult.success(ready)),
      }),
      true,
    )!;
    expect(stale).toMatchObject({ board: ready, status: "stale" });
    for (const server of [
      stale,
      readFocusServer(a, fail(503), true)!,
      readFocusServer(a, fail(401), true)!,
    ]) {
      const view = selectFocus({ servers: [server], threads: [], now });
      expect(view.empty).toBe(false);
      expect(view.shelves.now.status).toEqual(server.status);
    }
    const without = (source: "pager" | "checkin") =>
      selectFocus({
        servers: [
          live({
            ...ready,
            sources: { ...ready.sources, [source]: { status: "offline", asOf: null } },
          }),
        ],
        threads: [],
        now,
      });
    expect(without("checkin").empty).toBe(false);
    expect(without("checkin").shelves.now.status).toBe("partial");
    // The lineup does not read the pager, so losing it only offers Retry.
    expect(without("pager")).toMatchObject({ empty: true, retry: [a] });
    expect(selectFocus({ servers: [live()], threads: [], now }).empty).toBe(true);
  });
  it("never surfaces stale or read-only decisions as human blockers", () => {
    const stale = {
      ...item("old", "decision"),
      source: "workflows" as const,
      staleEvidence: true as const,
    };
    const current = { ...item("new", "decision"), source: "workflows" as const };
    const servers = [live(board(a, [stale, current]))];
    const { shelves } = selectFocus({ servers, threads: [shell("old"), shell("new")], now });
    expect(shelves.now.status).toBe("live");
    expect(shelves.waiting.status).toBe("live");
    expect(shelves.waiting.rows.map((row) => row.badgeKind)).not.toContain("needs_you");
    expect(shelves.working.rows).toEqual([]);
    expect(pendingDecisions(servers, a, stale.threadId)[0]?.fresh).toBe(false);
    expect(pendingDecisions(servers, a, current.threadId)[0]?.fresh).toBe(true);
  });
  it("uses four natural slots independent of the source cap and labels absolute Pacific times", () => {
    const slots = ["a", "b", "c", "waiting"].map((id) => ({
      id,
      threadId: ThreadId.make(id),
      title: id,
      environmentId: a,
      source: "checkin" as const,
      deadlineAt: null,
      lane: id === "waiting" ? ("waiting" as const) : ("now" as const),
    }));
    const threads = slots.map((i) => shell(i.id));
    const servers = [live({ ...board(), activeSlots: { used: 3, cap: 2, items: slots } })];
    const roster = lockedRoster(...slots.map((slot) => chatKey(slot.id)));
    const { shelves } = selectFocus({ servers, threads, now, roster });
    expect(shelves.now.rows.map(rowId)).toEqual(["a", "b", "c", "waiting"]);
    expect(shelves.working.rows).toEqual([]);
    expect(
      selectFocus({ servers, threads: threads.slice(0, 2), now, roster }).roster,
    ).toMatchObject({
      size: 4,
      filled: 2,
    });
    expect(focusCountdown("2026-12-14T13:23:00.000Z", now)).toMatchObject({
      text: "in 3h",
      title: expect.stringContaining("5:23 AM PT"),
    });
    expect(focusCountdown("2026-12-14T10:11:00.000Z", now)?.text).toBe("12m late");
  });
  it("never repeats an interrupt for a refresh, changed wording, or reconnect", () => {
    const tracker = createFocusInterruptTracker();
    const ask = item("agent", "needs_human");
    const next = live(board(a, [ask, item("late", "deadline")]));
    expect(tracker([live()])).toEqual([]);
    expect(tracker([next])).toEqual([ask]);
    expect(tracker([{ ...next, status: "offline", board: null }])).toEqual([]);
    expect(tracker([live(board(a, [{ ...ask, revision: "2" }]))])).toEqual([]);
    expect(tracker([live(board(a, [ask, item("new", "incident")]))]).map((v) => v.id)).toEqual([]);
  });
  it("never admits non-factory chats into Factory shelves and surfaces personalTasks sorted for Chats", () => {
    const factoryThread = shell("factory-work", a, true);
    const normalChat = {
      ...shell("normal-chat", a, false),
      pinnedAt: now,
      latestUserAuthoredMessageAt: now,
    };
    const strip: FactoryOpsStrip = {
      ...board(a),
      factoryThreadIds: [factoryThread.id],
      stages: [
        { threadId: factoryThread.id, isFactory: true, stage: "plan", runId: null, updatedAt: now },
      ],
      readyTasks: [
        {
          environmentId: a,
          nodeId: "f1",
          title: "Factory build",
          domain: "factory",
          kind: "task",
          priority: "p1",
          unlocksCount: 1,
          mode: "ship",
          starterReady: true,
          project: "core",
          deadlineAt: null,
          updatedAt: now,
          revision: 1,
        },
      ],
      personalTasks: [
        {
          environmentId: a,
          nodeId: "p-low",
          title: "Later personal task",
          domain: "personal",
          kind: "task",
          priority: "p2",
          unlocksCount: 0,
          mode: "probe",
          starterReady: false,
          project: null,
          deadlineAt: null,
          updatedAt: "2026-12-14T10:00:00.000Z",
          revision: 1,
        },
        {
          environmentId: a,
          nodeId: "p-goal",
          title: "Unblocked personal goal",
          domain: "personal",
          kind: "goal",
          priority: "p0",
          unlocksCount: 0,
          mode: "probe",
          starterReady: false,
          project: null,
          deadlineAt: null,
          updatedAt: "2026-12-14T09:00:00.000Z",
          revision: 2,
        },
        {
          environmentId: a,
          nodeId: "p-cram",
          title: "Crammed personal task",
          domain: "personal",
          kind: "task",
          priority: "p3",
          unlocksCount: 0,
          crammedAt: "2026-12-14T10:15:00.000Z",
          mode: "probe",
          starterReady: false,
          project: null,
          deadlineAt: null,
          updatedAt: "2026-12-14T08:00:00.000Z",
          revision: 3,
        },
      ],
    };
    const servers: FocusServer[] = [{ environmentId: a, status: "live", board: strip }];
    const view = selectFocus({
      servers,
      threads: [factoryThread, normalChat],
      now,
    });
    expect(view.shelves.waiting.rows.map(rowId)).toEqual(["f1", "factory-work"]);
    expect(view.shelves.working.rows).toEqual([]);
    // Chats lists the other world, and trusts the board over a shell that predates its flag.
    const stale = shell("factory-work", a, false);
    expect(selectChatThreads([factoryThread, normalChat, stale], servers)).toEqual([normalChat]);
    expect(selectChatThreads([factoryThread, normalChat], [])).toEqual([normalChat]);
    expect(
      isFactoryManagerThread(
        { environmentId: a, threadId: normalChat.id },
        {
          environmentId: a,
          threadId: normalChat.id,
        },
      ),
    ).toBe(true);
    expect(
      selectChatThreads([factoryThread, normalChat], servers, {
        environmentId: a,
        threadId: normalChat.id,
      }),
    ).toEqual([]);
    const personal = selectPersonalTasks({ servers });
    expect(personal.map((t) => [t.nodeId, t.taskKind])).toEqual([
      ["p-cram", "task"],
      ["p-goal", "goal"],
      ["p-low", "task"],
    ]);
  });

  it("deduplicates shared Check-In readyTasks and personalTasks across connected environments and suppresses cross-env linked tasks", () => {
    const sharedFactoryTask = (env: EnvironmentId) => ({
      environmentId: env,
      nodeId: "shared-factory",
      title: "Shared factory task",
      domain: "factory" as const,
      kind: "task" as const,
      priority: "p1",
      unlocksCount: 1,
      mode: "ship" as const,
      starterReady: true,
      project: "core",
      deadlineAt: null,
      updatedAt: now,
      revision: 1,
    });
    const startedFactoryTask = (env: EnvironmentId) => ({
      ...sharedFactoryTask(env),
      nodeId: "already-linked",
      title: "Already started on host B",
    });
    const sharedPersonalTask = (env: EnvironmentId) => ({
      environmentId: env,
      nodeId: "shared-personal",
      title: "Shared personal errand",
      domain: "personal" as const,
      kind: "task" as const,
      priority: "p2",
      unlocksCount: 0,
      mode: "probe" as const,
      starterReady: false,
      project: null,
      deadlineAt: null,
      updatedAt: now,
      revision: 1,
    });
    const startedPersonalTask = (env: EnvironmentId) => ({
      ...sharedPersonalTask(env),
      nodeId: "linked-personal",
      title: "Linked personal errand",
    });
    const hostA = live({
      ...board(a),
      readyTasks: [sharedFactoryTask(a), startedFactoryTask(a)],
      personalTasks: [sharedPersonalTask(a), startedPersonalTask(a)],
    });
    const hostB = live({
      ...board(b),
      taskLinks: [
        {
          threadId: ThreadId.make("running-factory"),
          nodeId: "already-linked",
          mode: "ship",
          phase: "idle",
        },
        {
          threadId: ThreadId.make("running-personal"),
          nodeId: "linked-personal",
          mode: "probe",
          phase: "idle",
        },
      ],
      readyTasks: [sharedFactoryTask(b)],
      personalTasks: [sharedPersonalTask(b)],
    });
    const runningFactory = shell("running-factory", b, true);
    const view = selectFocus({
      servers: [hostA, hostB],
      threads: [runningFactory],
      preferredEnvironmentId: b,
      now,
    });
    expect(view.shelves.waiting.rows.map(rowId)).toEqual(["shared-factory", "running-factory"]);
    const nowRow = view.shelves.waiting.rows[0];
    expect(nowRow?.kind).toBe("task");
    if (nowRow?.kind === "task") {
      expect(nowRow.nodeId).toBe("shared-factory");
      expect(nowRow.environmentId).toBe(b);
      expect(focusRowKey(nowRow)).toBe("task:shared-factory");
    }

    const personal = selectPersonalTasks({
      servers: [hostA, hostB],
      preferredEnvironmentId: b,
    });
    expect(personal.map((t) => [t.nodeId, t.environmentId])).toEqual([["shared-personal", b]]);

    // A live fresh server still beats a preferred server whose board is stale.
    const staleB: FocusServer = { ...hostB, status: "stale" };
    const staleFallback = selectFocus({
      servers: [staleB, hostA],
      threads: [runningFactory],
      preferredEnvironmentId: b,
      now,
    });
    const fallbackRow = staleFallback.shelves.waiting.rows[0];
    expect(fallbackRow?.kind).toBe("task");
    if (fallbackRow?.kind === "task") {
      expect(fallbackRow.environmentId).toBe(a);
    }
  });

  it("admits threads with isFactory=false when linked to an open domain=factory task and keeps idle/working locked members in Lineup", () => {
    const idleLinked = shell("idle-linked", a, false);
    const workingLinked = {
      ...shell("working-linked", a, false),
      latestRun: {
        runId: RunId.make("run-1"),
        status: "running" as const,
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        assistantMessageId: null,
      },
    };
    const normalChat = shell("plain-chat", a, false);
    const strip: FactoryOpsStrip = {
      ...board(a),
      // Deliberately omit both linked threads from factoryThreadIds to test older-server resilience too.
      factoryThreadIds: [],
      taskLinks: [
        {
          threadId: idleLinked.id,
          nodeId: "f-idle",
          domain: "factory",
          mode: "ship",
          phase: "idle",
          priority: "p0",
        },
        {
          threadId: workingLinked.id,
          nodeId: "f-working",
          domain: "factory",
          mode: "ship",
          phase: "working",
          priority: "p0",
        },
      ],
      readyTasks: [
        {
          environmentId: a,
          nodeId: "f-unstarted",
          title: "Unstarted task",
          domain: "factory",
          kind: "task",
          priority: "p1",
          unlocksCount: 0,
          mode: "ship",
          starterReady: true,
          project: "Core",
          deadlineAt: null,
          updatedAt: now,
          revision: 1,
        },
      ],
    };
    const servers: FocusServer[] = [{ environmentId: a, status: "live", board: strip }];
    // Linked Factory threads leave Chats cleanly without vanishing into a black hole.
    expect(selectChatThreads([idleLinked, workingLinked, normalChat], servers)).toEqual([
      normalChat,
    ]);
    const view = selectFocus({
      servers,
      threads: [],
      allThreads: [idleLinked, workingLinked, normalChat],
      roster: {
        size: 3,
        locked: ["node:f-working", "node:f-idle"],
        benched: [],
        emptySlots: 0,
      },
      now,
    });
    expect(view.shelves.now.rows.map(rowId)).toEqual(["working-linked", "idle-linked"]);
    expect(view.shelves.waiting.rows.map(rowId)).toEqual(["f-unstarted"]);
  });

  it("treats Factory threads living on another computer as first-class across Lineup, Queue, Chats, and settlement", () => {
    const remoteThread = shell("remote-packing", b, false);
    const remoteChat = shell("remote-chat", b, false);
    const strip: FactoryOpsStrip = {
      ...board(a),
      factoryThreadIds: [],
      taskLinks: [
        {
          environmentId: b,
          threadId: remoteThread.id,
          nodeId: "cross-machine-task",
          domain: "factory",
          mode: "ship",
          phase: "idle",
          priority: "p1",
          settlement: { landmark: "Packing", revision: 4 },
        },
      ],
    };
    const servers: FocusServer[] = [{ environmentId: a, status: "live", board: strip }];

    expect(isFactoryThread(remoteThread, servers)).toBe(true);
    expect(isFactoryThread(remoteChat, servers)).toBe(false);
    expect(selectChatThreads([remoteThread, remoteChat], servers)).toEqual([remoteChat]);
    expect(threadRosterKey(remoteThread, servers)).toBe("node:cross-machine-task");
    expect(settlementTask(servers, b, remoteThread.id)?.doneInput).toMatchObject({
      environmentId: a,
      nodeId: "cross-machine-task",
    });

    const view = selectFocus({
      servers,
      threads: [remoteThread, remoteChat],
      allThreads: [remoteThread, remoteChat],
      roster: {
        size: 4,
        locked: ["node:cross-machine-task"],
        benched: [],
        emptySlots: 0,
      },
      now,
    });
    expect(view.shelves.now.rows.map(rowId)).toEqual(["remote-packing"]);
    expect(view.shelves.now.status).toBe("live");
  });
});
