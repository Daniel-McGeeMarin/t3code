import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FactoryTaskState,
  type FactoryBoard,
  type FactoryIncident,
  type FactoryIncidentChat,
  type FactoryIncidentFix,
  type FactoryOpsStrip,
  type FactoryTaskSnapshot,
  type FactoryTurn,
} from "@t3tools/contracts/factory";
import { describe, expect, it } from "vite-plus/test";
import { scopedThreadKey } from "../environment/scoped.ts";
import {
  activeEmergencies,
  activeIncidents,
  activeTurn,
  alarmLabel,
  buildEmergencyThreadDisplayIndex,
  canInterruptWait,
  canReopenTask,
  cleanEmergencyTitle,
  compactAlarmLabel,
  compactIncidentAlarmLabel,
  deliveryPhaseLabel,
  deliveryPipelineSteps,
  deliveryPrLink,
  deliveryStageElapsed,
  emergencySummary,
  evictionAction,
  factoryLogStatus,
  findIncidentByRef,
  findIncidentForTaskOrThread,
  fleetAllIncidents,
  fleetEmergencies,
  fleetHudEmergencies,
  fleetHudIncidents,
  fleetIncidents,
  fleetMessReports,
  fleetOverrides,
  fleetUnmatchedActiveEmergencies,
  formatDigestItemManagerPrompt,
  formatDigestManagerPrompt,
  groupRings,
  hasFactoryIncidentFeed,
  hasFactoryRoom,
  incidentActiveFix,
  incidentAffectedCustomersSummary,
  incidentAlarmLabel,
  incidentAlertsLabel,
  incidentChatForThread,
  incidentChildChats,
  incidentCommanderThread,
  incidentContextChatLinks,
  incidentCustomersLabel,
  incidentDowntimeMs,
  incidentFixStageLabel,
  incidentFixThread,
  incidentHasActiveAlert,
  incidentHasActiveThread,
  incidentHeaderChatButtons,
  incidentLeadFixMeta,
  incidentLivePhase,
  incidentPrimaryChat,
  incidentRoom,
  incidentSummary,
  incidentThreadKeys,
  isParkablePlanTask,
  isReleasePaused,
  isReviewTurn,
  latestWorkChat,
  latestWorkTurn,
  lineupHistoryStatus,
  nonPrimaryWorkChatNotice,
  overrideMutations,
  overrideTouches,
  pendingOverrides,
  providerCommands,
  releasePauseReason,
  replyAction,
  resolveEmergencyThreadDisplay,
  reviewTurns,
  summarizeHudEmergencyGroup,
  summarizeHudIncidentGroup,
  taskEmergencyChildChats,
  taskEmergencyHasActiveThread,
  taskEmergencyLivePhase,
  taskOwnsThread,
  taskPrimaryChat,
  taskProgress,
  taskTurnLabel,
  troubledProviders,
  turnLabel,
  turnThread,
  turnsAlert,
  waitLabel,
  workTurnChatInfo,
  workTurns,
} from "./factoryBoard.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import type { FocusServer } from "./focusServer.ts";

const a = EnvironmentId.make("a");
const b = EnvironmentId.make("b");
const stamp = "2026-12-14T16:00:00Z";
const now = Date.parse(stamp);
const fresh = { status: "fresh", asOf: stamp } as const;

function turn(turnSeq: number, role: FactoryTurn["role"], patch: Partial<FactoryTurn> = {}) {
  return {
    id: "turn-" + turnSeq,
    taskId: "t1",
    turnSeq,
    role,
    brief: null,
    threadId: ThreadId.make("thread-" + turnSeq),
    environmentId: null,
    threadBookmarkMsgId: null,
    reuseThread: false,
    state: "ended",
    ending: "handoff",
    triggeredBy: null,
    startedAt: stamp,
    endedAt: stamp,
    ...patch,
  } satisfies FactoryTurn;
}

function task(id: string, patch: Partial<FactoryTaskSnapshot> = {}): FactoryTaskSnapshot {
  return {
    id,
    title: id,
    brief: null,
    acceptance: null,
    state: "running",
    repo: null,
    autoStart: true,
    starterTurn: "execute",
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
    emergencyDismissedAt: null,
    alarmState: "none",
    alarmFireAt: null,
    ...patch,
  };
}

function board(patch: Partial<FactoryBoard> = {}): FactoryBoard {
  return {
    emergencies: [],
    needsYou: [],
    running: [],
    sleeping: [],
    waitingRelease: [],
    ready: [],
    providers: [],
    founderOverrides: [],
    turnsWarnings: [],
    ...patch,
  };
}

function server(
  environmentId: EnvironmentId,
  status: FocusServer["status"],
  factory: FactoryBoard,
): FocusServer {
  const strip: FactoryOpsStrip = {
    environmentId,
    updatedAt: stamp,
    incidents: [],
    needsYou: [],
    activeSlots: { items: [], used: 0, cap: 2 },
    sources: {
      pager: fresh,
      checkin: fresh,
      threads: fresh,
      workflows: fresh,
      handoffs: fresh,
      outgoing: fresh,
    },
    board: factory,
    founderOverrides: factory.founderOverrides,
  };
  return { environmentId, status, board: strip };
}

describe("emergencies", () => {
  it("stay on the HUD until a person dismisses them, whatever state the task reaches", () => {
    const emergencies = [
      task("open", { isEmergency: true }),
      task("agent-done", { isEmergency: true, state: "done" }),
      task("dismissed", { isEmergency: true, emergencyDismissedAt: stamp }),
      task("ordinary"),
    ];
    expect(activeEmergencies(board({ emergencies })).map((entry) => entry.id)).toEqual([
      "open",
      "agent-done",
    ]);
    expect(activeEmergencies(null)).toEqual([]);
  });

  it("lists an emergency once across servers that watch the same Factory, live first", () => {
    const fire = task("fire", { isEmergency: true });
    const servers = [
      server(a, "stale", board({ emergencies: [fire] })),
      server(b, "live", board({ emergencies: [fire, task("second", { isEmergency: true })] })),
      server(EnvironmentId.make("c"), "offline", board({ emergencies: [task("lost")] })),
    ];
    expect(
      fleetEmergencies(servers).map(({ environmentId, task }) => [environmentId, task.id]),
    ).toEqual([
      [b, "fire"],
      [b, "second"],
    ]);
  });

  it("keeps the earliest alarm and any ringing alert visible in a collapsed group", () => {
    const entries = [
      task("quiet", { emergencyPhase: "contained" }),
      task("unknown", { alarmState: "armed" }),
      task("later", { alarmState: "armed", alarmFireAt: "2026-12-14T16:04:32Z" }),
      task("first", { alarmState: "armed", alarmFireAt: "2026-12-14T16:01:23Z" }),
    ].map((task) => ({ environmentId: a, task }));
    const summary = emergencySummary(entries);
    expect(summary.calm).toBe(false);
    expect(compactAlarmLabel(summary.alarm!, now)).toBe("1:23");
    expect(emergencySummary(entries.slice(0, 1))).toMatchObject({ calm: true, phase: "Contained" });
    const ringing = task("ring", { alarmState: "firing" });
    expect(emergencySummary([...entries, { environmentId: b, task: ringing }]).alarm).toBe(ringing);
    // A dismissed emergency lists only for its open chat, so the HUD header ignores its alarm.
    const pinned = { environmentId: a, task: entries[0]!.task, pinned: true };
    const dismissed = { environmentId: b, task: ringing, pinned: false };
    expect(summarizeHudEmergencyGroup([pinned, dismissed])).toEqual(
      summarizeHudEmergencyGroup([pinned]),
    );
    expect(summarizeHudEmergencyGroup([dismissed])).toEqual({
      calm: true,
      alarm: undefined,
      label: "Dismissed",
      dismissedOnly: true,
    });
  });

  it("puts the alarm in words, counting down to the minute it rings", () => {
    const at = (alarmFireAt: string | null) => ({ alarmState: "armed" as const, alarmFireAt });
    expect(alarmLabel(at("2026-12-14T16:04:32Z"), now)).toBe("Alarm in 4:32");
    expect(alarmLabel(at("2026-12-14T15:59:00Z"), now)).toBe("Alarm due");
    expect(alarmLabel(at(null), now)).toBe("Alarm armed");
    expect(alarmLabel({ alarmState: "firing", alarmFireAt: stamp }, now)).toBe("Alarm ringing");
    expect(alarmLabel({ alarmState: "cancelled", alarmFireAt: null }, now)).toBe("Alarm cancelled");
    expect(alarmLabel({ alarmState: "acked", alarmFireAt: null }, now)).toBe("Alarm acknowledged");
    expect(alarmLabel({ alarmState: "none", alarmFireAt: null }, now)).toBeNull();
  });
});

function chat(taskId: string, patch: Partial<FactoryIncidentChat> = {}): FactoryIncidentChat {
  return {
    taskId,
    title: taskId,
    state: "running",
    active: true,
    model: null,
    startedAt: stamp,
    endedAt: null,
    ...patch,
  };
}

function fix(taskId: string, patch: Partial<FactoryIncidentFix> = {}): FactoryIncidentFix {
  return {
    ...chat(taskId),
    stage: "patching",
    sev1FastPath: true,
    review: "none",
    delivery: null,
    audit: null,
    ...patch,
  };
}

function incident(
  id: string,
  {
    coordination,
    ...patch
  }: Partial<Omit<FactoryIncident, "coordination">> & {
    coordination?: Partial<FactoryIncident["coordination"]>;
  } = {},
): FactoryIncident {
  return {
    id,
    title: id,
    incidentKey: `key:${id}`,
    generation: 1,
    platform: true,
    status: "stalled",
    stage: "diagnosing",
    openedAt: stamp,
    startedAt: stamp,
    containedAt: null,
    recoveredAt: null,
    downtimeSeconds: 0,
    alarmState: "none",
    ringAt: null,
    emergencyDismissedAt: null,
    regions: [],
    alertCount: 0,
    affectedCustomers: [],
    ...patch,
    coordination: {
      commander: chat(id),
      supporting: [],
      fixes: [],
      activeFixTaskId: null,
      edges: [],
      ...coordination,
    },
  };
}

function feedServer(
  environmentId: EnvironmentId,
  status: FocusServer["status"],
  incidents: readonly FactoryIncident[],
  serverTime = stamp,
): FocusServer {
  const base = server(environmentId, status, board());
  return {
    ...base,
    board: {
      ...base.board!,
      incidentFeed: {
        serverTime,
        production: {
          status: "stalled",
          observedAt: serverTime,
          runningVms: null,
          queuedJobs: null,
          oldestQueueWaitSeconds: null,
          stalledRegions: [],
          slowQueries: [],
          replicas: [],
          stale: false,
          converged: null,
        },
        incidents,
      },
    },
  };
}

const incidentIds = (entries: ReturnType<typeof fleetAllIncidents>) =>
  entries.map((entry) => entry.incident.id);

describe("incidents", () => {
  const thread = (id: string) => ({ threadId: ThreadId.make(id) });
  // One region stalls: 24 fires across 8 customers, all folded by Factory into one outage.
  const fires = Array.from({ length: 23 }, (_, index) => chat(`fire-${index + 1}`));
  const outage = incident("outage", {
    startedAt: "2026-12-14T15:29:15Z",
    downtimeSeconds: 60,
    alarmState: "armed",
    ringAt: "2026-12-14T16:04:32Z",
    alertCount: 24,
    affectedCustomers: Array.from({ length: 8 }, (_, index) => ({
      customer: `customer-${index}`,
      status: "stalled",
      alertCount: 3,
      firstSeenAt: stamp,
      lastSeenAt: stamp,
      detectors: [],
    })),
    coordination: {
      commander: chat("outage", thread("commander")),
      supporting: [{ ...fires[0]!, ...thread("absorbed"), environmentId: b }, ...fires.slice(1)],
      fixes: [
        fix("fix-old", { stage: "closed", ...thread("commander") }),
        fix("fix-now", {
          stage: "deploying",
          ...thread("fix"),
          audit: chat("audit", thread("audit")),
        }),
      ],
      activeFixTaskId: "fix-now",
    },
  });

  it("shows 24 fires as the one outage Factory folded them into", () => {
    const servers = [feedServer(a, "live", [outage])];
    const entries = fleetIncidents(servers);
    expect(entries).toEqual([{ environmentId: a, incident: outage, serverTime: stamp }]);
    expect(incidentCustomersLabel(outage)).toBe("8 customers");
    expect(incidentAlertsLabel(outage)).toBe("24 alerts");
    expect(incidentAlarmLabel(outage, now)).toBe("Alarm in 4:32");
    expect(compactIncidentAlarmLabel(outage, now)).toBe("4:32");
    expect(incidentFixStageLabel(incidentActiveFix(outage)!.stage)).toBe("Deploying");
    expect(incidentActiveFix(incident("quiet"))).toBeNull();
    expect(incidentCustomersLabel(incident("quiet"))).toBeNull();
    // A link to any fire, fix, or the outage's own id and key lands on the outage.
    for (const ref of ["outage", "key:outage", "fire-1", "fire-23", "fix-now", "fix-old"])
      expect(findIncidentByRef(entries, ref)?.incident.id).toBe("outage");
    expect(findIncidentByRef(entries, "elsewhere")).toBeUndefined();
    expect(findIncidentByRef(entries, undefined)).toBeUndefined();
  });

  it("knows every chat working the outage, each on the machine that runs it", () => {
    expect(incidentThreadKeys(outage, a).map(parseThreadKey)).toEqual([
      { environmentId: a, threadId: "commander" },
      { environmentId: b, threadId: "absorbed" },
      { environmentId: a, threadId: "fix" },
      { environmentId: a, threadId: "audit" },
    ]);
    expect(incidentCommanderThread(outage, a)).toEqual({
      environmentId: a,
      threadId: "commander",
    });
    expect(incidentFixThread(incidentActiveFix(outage)!, a)?.threadId).toBe("fix");
    expect(incidentCommanderThread(incident("new"), a)).toBeNull();
  });

  it("runs the downtime clock until Factory calls the outage recovered", () => {
    expect(incidentDowntimeMs(outage, now)).toBe(1_845_000);
    expect(incidentDowntimeMs(outage, Date.parse("2026-12-14T15:00:00Z"))).toBe(0);
    expect(incidentDowntimeMs({ ...outage, recoveredAt: stamp }, now)).toBe(60_000);
    expect(incidentDowntimeMs({ ...outage, startedAt: "unknown" }, now)).toBe(60_000);
  });

  it("lists an outage once across servers, and a live server's word wins", () => {
    const dismissed = incident("dismissed", { emergencyDismissedAt: stamp });
    const servers = [
      // This copy predates the dismissal, and the moment a fire was absorbed.
      feedServer(a, "stale", [incident("dismissed"), incident("fire-1"), outage]),
      feedServer(b, "live", [outage, dismissed]),
      feedServer(EnvironmentId.make("c"), "offline", [incident("lost")]),
    ];
    expect(incidentIds(fleetAllIncidents(servers))).toEqual(["outage", "dismissed"]);
    expect(
      fleetIncidents(servers).map((entry) => [entry.environmentId, entry.incident.id]),
    ).toEqual([[b, "outage"]]);
    expect(activeIncidents(servers[1]!.board!.incidentFeed)).toEqual([outage]);
    expect(activeIncidents(null)).toEqual([]);
  });

  it("prefers the freshest live server so an older live feed never resurrects an absorbed fire", () => {
    const older = feedServer(a, "live", [incident("A"), incident("B")], "2026-12-14T16:00:00Z");
    const absorbed = incident("A", { coordination: { supporting: [chat("B")] } });
    const newer = feedServer(b, "live", [absorbed], "2026-12-14T16:00:05Z");
    for (const order of [
      [older, newer],
      [newer, older],
    ]) {
      const all = fleetAllIncidents(order);
      expect(incidentIds(all)).toEqual(["A"]);
      expect(incidentIds(fleetIncidents(order))).toEqual(["A"]);
      expect(findIncidentByRef(all, "B")?.incident.id).toBe("A");
    }
  });

  it("groups ringing threads onto their owning incident and leaves unrelated rings standalone", () => {
    const entries = fleetIncidents([feedServer(a, "live", [outage])]);
    const absorbedKey = threadKey({ environmentId: b, threadId: ThreadId.make("absorbed") });
    const otherKey = threadKey({ environmentId: a, threadId: ThreadId.make("unrelated-thread") });
    const rings = new Map([
      [absorbedKey, stamp],
      [otherKey, stamp],
    ]);
    const grouped = groupRings(entries, rings, ({ environmentId, incident: item }) =>
      incidentThreadKeys(item, environmentId),
    );
    expect(grouped.alerts).toHaveLength(1);
    expect(grouped.alerts[0]!.ringKeys).toEqual([absorbedKey]);
    expect(grouped.standalone).toEqual([otherKey]);
  });

  it("takes over from emergency tasks only while a reachable server carries the feed", () => {
    expect(hasFactoryIncidentFeed([server(a, "live", board())])).toBe(false);
    expect(hasFactoryIncidentFeed([feedServer(a, "offline", [])])).toBe(false);
    // An empty feed is an answer: nothing is burning.
    expect(hasFactoryIncidentFeed([feedServer(a, "stale", [])])).toBe(true);
    const { board: _, ...feedOnly } = feedServer(a, "live", []).board!;
    expect(hasFactoryRoom([{ environmentId: a, status: "live", board: feedOnly }])).toBe(true);
    expect(hasFactoryRoom([server(a, "offline", board())])).toBe(false);
  });

  it("summarizes a collapsed group by its loudest alarm, and is calm only when all are", () => {
    const entry = (value: FactoryIncident) => ({
      environmentId: a,
      incident: value,
      serverTime: stamp,
    });
    const contained = entry(incident("contained", { status: "contained" }));
    const recovered = entry(incident("recovered", { status: "recovered" }));
    const later = entry(outage);
    const sooner = entry(
      incident("sooner", { alarmState: "armed", ringAt: "2026-12-14T16:01:23Z" }),
    );
    const firing = entry(incident("firing", { status: "contained", alarmState: "firing" }));
    expect(incidentSummary([contained])).toEqual({
      calm: true,
      alarm: undefined,
      statusLabel: "Contained",
    });
    // A dismissed outage lists only for its open chat, so it never sets the alarm or the tone.
    expect(
      summarizeHudIncidentGroup([
        { ...contained, pinned: true },
        { ...firing, pinned: false },
      ]),
    ).toEqual({ calm: true, alarm: undefined, label: "Contained", dismissedOnly: false });
    expect(summarizeHudIncidentGroup([{ ...firing, pinned: false }]).dismissedOnly).toBe(true);
    expect(incidentSummary([contained, recovered])).toMatchObject({
      calm: true,
      statusLabel: null,
    });
    expect(incidentSummary([contained, later, sooner])).toMatchObject({
      calm: false,
      alarm: sooner.incident,
    });
    expect(incidentSummary([sooner, firing])).toMatchObject({
      calm: false,
      alarm: firing.incident,
    });
    expect(incidentSummary([firing]).calm).toBe(false);
    expect(incidentSummary([])).toMatchObject({ calm: false, alarm: undefined });
    const silentFire = entry(incident("silent-fire", { status: "stalled", alarmState: "none" }));
    const hotfixing = entry(
      incident("hotfixing", {
        status: "degraded",
        alarmState: "none",
        coordination: {
          fixes: [fix("fix-1", { stage: "deploying", ...thread("fix-1") })],
          activeFixTaskId: "fix-1",
        },
      }),
    );
    expect(incidentSummary([silentFire])).toEqual({
      calm: false,
      alarm: undefined,
      statusLabel: "Active Fire",
    });
    expect(incidentSummary([hotfixing])).toEqual({
      calm: false,
      alarm: undefined,
      statusLabel: "Hotfixing",
    });
    expect(incidentSummary([hotfixing, silentFire])).toEqual({
      calm: false,
      alarm: undefined,
      statusLabel: "Active Fire",
    });
  });

  it("classifies live phases, summarizes affected customers worst-first, and lists child hotfix chats", () => {
    const diagnosing = incident("diag", { status: "stalled" });
    expect(incidentLivePhase(diagnosing)).toEqual({
      phase: "active_fire",
      label: "Active Fire",
      tone: "critical",
      calm: false,
    });
    expect(incidentLivePhase(outage)).toEqual({
      phase: "hotfixing",
      label: "Hotfixing",
      tone: "hotfixing",
      calm: false,
    });
    expect(incidentLivePhase(incident("held", { status: "contained" }))).toEqual({
      phase: "contained",
      label: "Contained",
      tone: "calm",
      calm: true,
    });
    expect(incidentLivePhase(incident("done", { status: "recovered" }))).toEqual({
      phase: "recovered",
      label: "Recovered",
      tone: "recovered",
      calm: true,
    });

    const mixedCustomers = incident("mixed", {
      affectedCustomers: [
        {
          customer: "Org Delta",
          status: "green",
          alertCount: 1,
          firstSeenAt: stamp,
          lastSeenAt: stamp,
          detectors: [],
        },
        {
          customer: "Org Beta",
          status: "stalled",
          alertCount: 5,
          firstSeenAt: stamp,
          lastSeenAt: stamp,
          detectors: [],
        },
        {
          customer: "Org Alpha",
          status: "stalled",
          alertCount: 9,
          firstSeenAt: stamp,
          lastSeenAt: stamp,
          detectors: [],
        },
        {
          customer: "Org Gamma",
          status: "recovering",
          alertCount: 2,
          firstSeenAt: stamp,
          lastSeenAt: stamp,
          detectors: [],
        },
      ],
    });
    expect(incidentAffectedCustomersSummary(mixedCustomers, 2)).toEqual({
      total: 4,
      names: ["Org Alpha", "Org Beta"],
      overflow: 2,
      stalledCount: 2,
      label: "Org Alpha, Org Beta +2",
    });
    expect(incidentAffectedCustomersSummary(incident("none"))).toBeNull();

    const childChats = incidentChildChats(outage, a);
    expect(childChats.map((item) => [item.kind, item.taskId, item.ref?.threadId])).toEqual([
      ["active_fix", "fix-now", "fix"],
      ["audit", "audit", "audit"],
    ]);

    // Audit sharing its repair's taskId (and audits on live fixes) must never be dropped.
    const liveWithSharedAudit = incident("shared-audit", {
      coordination: {
        commander: chat("shared-audit", thread("lead")),
        fixes: [
          fix("fix-live", {
            stage: "live",
            active: false,
            ...thread("fix-live-thread"),
            audit: chat("fix-live", { ...thread("audit-thread"), active: false }),
          }),
        ],
        activeFixTaskId: null,
      },
    });
    expect(
      incidentChildChats(liveWithSharedAudit, a).map((item) => [item.kind, item.ref?.threadId]),
    ).toEqual([["audit", "audit-thread"]]);

    // When the commander ships its own fix on the same thread, lead fix metadata stays visible.
    const commanderOwnFix = incident("own-fix", {
      coordination: {
        commander: chat("own-fix", thread("lead")),
        fixes: [
          fix("own-fix", {
            stage: "deploying",
            ...thread("lead"),
            delivery: { phase: "rolling_prod", prNumber: 481 },
          }),
        ],
        activeFixTaskId: "own-fix",
      },
    });
    expect(incidentLeadFixMeta(commanderOwnFix, a)).toEqual({
      taskId: "own-fix",
      title: "own-fix",
      stageLabel: "Deploying",
      prNumber: 481,
      blocked: false,
    });
    expect(incidentChildChats(commanderOwnFix, a)).toEqual([]);

    // Primary chat falls back to active fix or primary task link before giving up for War Room.
    const noCommanderThread = incident("fix-only", {
      coordination: {
        commander: chat("fix-only"),
        fixes: [fix("fix-1", { stage: "patching", ...thread("fix-thread") })],
        activeFixTaskId: "fix-1",
      },
    });
    expect(incidentPrimaryChat(noCommanderThread, a)).toEqual({
      environmentId: a,
      threadId: ThreadId.make("fix-thread"),
    });
    const linkedIncident = incident("linked-only");
    const baseLinked = feedServer(a, "live", [linkedIncident]);
    const linkedServer = {
      ...baseLinked,
      board: {
        ...baseLinked.board!,
        taskLinks: [
          {
            nodeId: "linked-only",
            threadId: ThreadId.make("linked-thread"),
            mode: "ship" as const,
            phase: "working" as const,
            primary: true,
          },
        ],
      },
    };
    expect(incidentPrimaryChat(linkedIncident, a, [linkedServer])).toEqual({
      environmentId: a,
      threadId: ThreadId.make("linked-thread"),
    });
    expect(taskPrimaryChat({ id: "linked-only", turns: [] }, a, [linkedServer])).toEqual({
      environmentId: a,
      threadId: ThreadId.make("linked-thread"),
    });
    // Board-only primary task links also work in War Room header, context strip, and ring grouping.
    expect(incidentHeaderChatButtons(linkedIncident, a, [linkedServer]).primary?.ref).toEqual({
      environmentId: a,
      threadId: ThreadId.make("linked-thread"),
    });
    expect(
      incidentContextChatLinks(
        { environmentId: a, incident: linkedIncident, serverTime: stamp },
        undefined,
        [linkedServer],
      ).map((item) => item.ref.threadId),
    ).toEqual(["linked-thread"]);
    expect(incidentThreadKeys(linkedIncident, a, [linkedServer]).map(parseThreadKey)).toEqual([
      { environmentId: a, threadId: "linked-thread" },
    ]);

    // A secondary commander task link must never outrank an active fix thread.
    const secondaryCommanderServer = {
      ...baseLinked,
      board: {
        ...baseLinked.board!,
        taskLinks: [
          {
            nodeId: "fix-only",
            threadId: ThreadId.make("old-review-thread"),
            mode: "ship" as const,
            phase: "completed" as const,
            primary: false,
          },
        ],
      },
    };
    expect(incidentPrimaryChat(noCommanderThread, a, [secondaryCommanderServer])).toEqual({
      environmentId: a,
      threadId: ThreadId.make("fix-thread"),
    });

    // Cross-environment header buttons compare scoped thread keys, not bare threadIds.
    const crossEnv = incident("cross-env", {
      coordination: {
        commander: chat("cross-env", { ...thread("same-id"), environmentId: a }),
        fixes: [fix("fix-b", { stage: "deploying", ...thread("same-id"), environmentId: b })],
        activeFixTaskId: "fix-b",
      },
    });
    expect(incidentHeaderChatButtons(crossEnv, a)).toEqual({
      primary: {
        kind: "fix",
        label: "Jump to Active Fix Chat",
        ref: { environmentId: b, threadId: ThreadId.make("same-id") },
      },
      secondary: {
        kind: "lead",
        label: "Open Lead Chat",
        ref: { environmentId: a, threadId: ThreadId.make("same-id") },
      },
    });

    // Context chat links show both Lead and Active Fix from an audit or supporting chat.
    const servers = [feedServer(a, "live", [outage])];
    const located = fleetIncidents(servers)[0]!;
    expect(
      incidentContextChatLinks(located, { environmentId: a, threadId: ThreadId.make("audit") }).map(
        (item) => [item.kind, item.ref.threadId],
      ),
    ).toEqual([
      ["lead", "commander"],
      ["active_fix", "fix"],
    ]);
    expect(
      incidentChatForThread(located, { environmentId: a, threadId: ThreadId.make("audit") })
        ?.taskId,
    ).toBe("audit");

    expect(incidentHasActiveAlert(servers)).toBe(true);
    expect(
      incidentHasActiveAlert([feedServer(a, "live", [incident("c", { status: "contained" })])]),
    ).toBe(false);
    expect(
      findIncidentForTaskOrThread(servers, "audit", {
        environmentId: a,
        threadId: ThreadId.make("unrelated"),
      })?.incident.id,
    ).toBe("outage");
    expect(
      findIncidentForTaskOrThread(servers, "fix-now", {
        environmentId: a,
        threadId: ThreadId.make("unrelated"),
      })?.incident.id,
    ).toBe("outage");
    expect(
      findIncidentForTaskOrThread(servers, undefined, {
        environmentId: b,
        threadId: ThreadId.make("absorbed"),
      })?.incident.id,
    ).toBe("outage");
  });

  it("classifies task-only emergency fallback phases", () => {
    const base = {
      id: "em-1",
      title: "Queue stall",
      brief: null,
      acceptance: null,
      state: "running" as const,
      repo: null,
      autoStart: true,
      starterTurn: "emergency" as const,
      waitFor: null,
      waitDeadlineAt: null,
      sleepUntil: null,
      sleepReason: null,
      humanQuestion: null,
      humanRecommended: null,
      turnsTotal: 1,
      turnsWarning: false,
      nonMergeStreak: 0,
      isEmergency: true,
      incidentKey: "queue-stall",
      emergencyDismissedAt: null,
      alarmState: "none" as const,
      alarmFireAt: null,
    };
    expect(taskEmergencyLivePhase(base).label).toBe("Active Fire");
    // Completion alone never clears a pinned HUD alert.
    expect(taskEmergencyLivePhase({ ...base, state: "done" }).label).toBe("Active Fire");
    // Once dismissed and done, it resolves consistently on every client.
    expect(
      taskEmergencyLivePhase({ ...base, state: "done", emergencyDismissedAt: stamp }).label,
    ).toBe("Resolved");
    expect(
      taskEmergencyLivePhase({
        ...base,
        activeAgent: {
          threadId: ThreadId.make("t-1"),
          environmentId: a,
          turnId: "turn-2",
          turnSeq: 2,
          role: "repair",
        },
      }).label,
    ).toBe("Hotfixing");
    expect(taskEmergencyLivePhase({ ...base, emergencyPhase: "contained" }).label).toBe(
      "Contained",
    );
    expect(taskEmergencyLivePhase({ ...base, emergencyPhase: "resolved" }).label).toBe("Resolved");
  });

  it("cleans noisy raw emergency titles, resolves agent roles, and keeps the active emergency chat visible under Emergency", () => {
    expect(cleanEmergencyTitle("Production incident: Queue pickup stalled (pickup_stall)")).toBe(
      "Queue pickup stalled",
    );
    expect(cleanEmergencyTitle("[SEV1] Runners stopped taking jobs (host:node-99aa11)")).toBe(
      "Runners stopped taking jobs",
    );
    expect(cleanEmergencyTitle("Runners stopped taking jobs")).toBe("Runners stopped taking jobs");
    expect(cleanEmergencyTitle("host:node-99aa11")).toBe("host:node-99aa11");

    const noisyOutage = incident("noisy", {
      title: "Production incident: Queue pickup stalled (pickup_stall)",
      coordination: {
        commander: chat("noisy", {
          title: "Production incident: Queue pickup stalled (pickup_stall)",
          ...thread("lead-chat"),
        }),
        supporting: [
          chat("folded-1", {
            title: "Alert: Region queue stalled (region_stall)",
            ...thread("folded-chat"),
          }),
        ],
        fixes: [
          fix("fix-1", {
            title: "SEV1: Restart stuck queue consumers (host:node-12ab)",
            stage: "deploying",
            ...thread("fix-chat"),
            audit: chat("audit-1", {
              title: "Verify pickup query index",
              ...thread("audit-chat"),
            }),
          }),
        ],
        activeFixTaskId: "fix-1",
      },
    });
    const servers = [feedServer(a, "live", [noisyOutage])];
    expect(
      resolveEmergencyThreadDisplay(servers, {
        environmentId: a,
        threadId: ThreadId.make("lead-chat"),
      }),
    ).toEqual({
      incidentId: "noisy",
      role: "lead",
      roleLabel: "Lead Commander",
      title: "Queue pickup stalled",
      incidentTitle: "Queue pickup stalled",
      hasMultipleAgents: true,
      sidebarTitle: "Lead Commander · Queue pickup stalled",
    });
    expect(
      resolveEmergencyThreadDisplay(servers, {
        environmentId: a,
        threadId: ThreadId.make("fix-chat"),
      }),
    ).toEqual({
      incidentId: "noisy",
      role: "active_fix",
      roleLabel: "Active Fix",
      title: "Restart stuck queue consumers",
      incidentTitle: "Queue pickup stalled",
      hasMultipleAgents: true,
      sidebarTitle: "Active Fix · Restart stuck queue consumers",
    });
    expect(
      resolveEmergencyThreadDisplay(servers, {
        environmentId: a,
        threadId: ThreadId.make("folded-chat"),
      }),
    ).toMatchObject({
      role: "supporting",
      roleLabel: "Related Fire",
      title: "Region queue stalled",
    });

    // Talking in a folded supporting chat guarantees it appears and is highlighted under Emergency.
    const foldedRef = { environmentId: a, threadId: ThreadId.make("folded-chat") };
    const rows = incidentChildChats(noisyOutage, a, servers, foldedRef);
    expect(rows.map((row) => [row.kind, row.title, row.isCurrent])).toEqual([
      ["active_fix", "Restart stuck queue consumers", false],
      ["audit", "Verify pickup query index", false],
      ["supporting", "Region queue stalled", true],
    ]);
    expect(
      incidentHasActiveThread(
        { environmentId: a, incident: noisyOutage, serverTime: stamp },
        foldedRef,
        servers,
      ),
    ).toBe(true);

    // Even a dismissed outage remains visible under Emergency while the user is actively chatting in it.
    const dismissed = incident("dismissed-active", {
      emergencyDismissedAt: stamp,
      status: "contained",
      coordination: { commander: chat("dismissed-active", thread("dismissed-lead")) },
    });
    const dismissedServers = [feedServer(a, "live", [dismissed])];
    expect(fleetHudIncidents(dismissedServers)).toEqual([]);
    const activeHud = fleetHudIncidents(dismissedServers, {
      environmentId: a,
      threadId: ThreadId.make("dismissed-lead"),
    });
    expect(activeHud.map((item) => [item.incident.id, item.pinned])).toEqual([
      ["dismissed-active", false],
    ]);

    // Task-only fallback keeps a dismissed emergency visible while talking in it.
    const dismissedTask: FactoryTaskSnapshot = {
      id: "task-em",
      title: "Production incident: Worker crash (worker_crash)",
      brief: null,
      acceptance: null,
      state: "running",
      repo: null,
      autoStart: true,
      starterTurn: "emergency",
      waitFor: null,
      waitDeadlineAt: null,
      sleepUntil: null,
      sleepReason: null,
      humanQuestion: null,
      humanRecommended: null,
      turnsTotal: 1,
      turnsWarning: false,
      nonMergeStreak: 0,
      isEmergency: true,
      incidentKey: "worker-crash",
      emergencyDismissedAt: stamp,
      alarmState: "none",
      alarmFireAt: null,
      activeAgent: {
        environmentId: a,
        threadId: ThreadId.make("task-em-chat"),
        turnId: "t1",
        turnSeq: 1,
        role: "emergency",
      },
    };
    const taskServers = [server(a, "live", board({ running: [dismissedTask] }))];
    const taskRef = { environmentId: a, threadId: ThreadId.make("task-em-chat") };
    expect(fleetHudEmergencies(taskServers)).toEqual([]);
    expect(
      fleetHudEmergencies(taskServers, taskRef).map((item) => [item.task.id, item.pinned]),
    ).toEqual([["task-em", false]]);
    expect(
      taskEmergencyHasActiveThread({ environmentId: a, task: dismissedTask }, taskRef, taskServers),
    ).toBe(true);
    expect(resolveEmergencyThreadDisplay(taskServers, taskRef)?.title).toBe("Worker crash");

    // A dismissed finished emergency present only in the graph/task index also stays visible & named.
    const doneDismissed: FactoryTaskSnapshot = {
      ...dismissedTask,
      id: "task-em-done",
      state: "done",
      emergencyPhase: "resolved",
      activeAgent: null,
      turns: [
        {
          id: "t-old",
          taskId: "task-em-done",
          turnSeq: 1,
          role: "emergency",
          state: "ended",
          brief: "Investigate crash",
          threadId: ThreadId.make("task-em-old-turn"),
          environmentId: a,
          threadBookmarkMsgId: null,
          reuseThread: false,
          ending: "done",
          triggeredBy: null,
          startedAt: stamp,
          endedAt: stamp,
        },
        {
          id: "t-new",
          taskId: "task-em-done",
          turnSeq: 2,
          role: "repair",
          state: "ended",
          brief: "Ship hotfix",
          threadId: ThreadId.make("task-em-fix-turn"),
          environmentId: a,
          threadBookmarkMsgId: null,
          reuseThread: false,
          ending: "done",
          triggeredBy: null,
          startedAt: stamp,
          endedAt: stamp,
        },
      ],
    };
    const emptyServers = [server(a, "live", board())];
    const oldTurnRef = { environmentId: a, threadId: ThreadId.make("task-em-old-turn") };
    const fixTurnRef = { environmentId: a, threadId: ThreadId.make("task-em-fix-turn") };
    const taskLookup = {
      byId: new Map([["task-em-done", { environmentId: a, task: doneDismissed }]]),
      byThread: new Map([
        [scopedThreadKey(oldTurnRef), { environmentId: a, task: doneDismissed }],
        [scopedThreadKey(fixTurnRef), { environmentId: a, task: doneDismissed }],
      ]),
    };
    expect(
      fleetHudEmergencies(emptyServers, oldTurnRef, taskLookup).map((item) => [
        item.task.id,
        item.pinned,
      ]),
    ).toEqual([["task-em-done", false]]);
    const index = buildEmergencyThreadDisplayIndex(emptyServers, taskLookup);
    expect(index.get(threadKey(oldTurnRef))).toMatchObject({
      role: "lead",
      roleLabel: "Lead Commander",
      title: "Worker crash",
    });
    expect(index.get(threadKey(fixTurnRef))).toMatchObject({
      role: "active_fix",
      roleLabel: "Active Fix",
      title: "Worker crash",
    });
    // Viewing an older turn produces a dedicated active child row pointing to that exact turn.
    expect(
      taskEmergencyChildChats({ environmentId: a, task: doneDismissed }, oldTurnRef, emptyServers),
    ).toEqual([
      expect.objectContaining({
        roleLabel: "Lead Commander",
        stageLabel: "Turn 1",
        isCurrent: true,
        ref: oldTurnRef,
      }),
    ]);
    expect(
      taskEmergencyChildChats({ environmentId: a, task: doneDismissed }, fixTurnRef, emptyServers),
    ).toEqual([]);

    // Audit sharing its repair's taskId keeps Post-Hoc Audit role & title (exact thread beats taskLink).
    const sharedTaskOutage = incident("shared-task-audit", {
      title: "Production incident: Ingress timeout (ingress_timeout)",
      coordination: {
        commander: chat("shared-task-audit", thread("lead-shared")),
        activeFixTaskId: "fix-shared",
        fixes: [
          fix("fix-shared", {
            title: "Patch ingress pool",
            stage: "deploying",
            active: true,
            delivery: null,
            ...thread("fix-shared-chat"),
            audit: chat("fix-shared", {
              title: "Post-hoc audit ingress pool",
              ...thread("audit-shared-chat"),
            }),
          }),
        ],
      },
    });
    const baseSharedServer = feedServer(a, "live", [sharedTaskOutage]);
    const sharedAuditServers = [
      {
        ...baseSharedServer,
        board: {
          ...baseSharedServer.board!,
          taskLinks: [
            {
              environmentId: a,
              threadId: ThreadId.make("audit-shared-chat"),
              nodeId: "fix-shared",
              primary: false,
              mode: "ship" as const,
              phase: null,
            },
          ],
        },
      },
    ];
    const sharedIndex = buildEmergencyThreadDisplayIndex(sharedAuditServers);
    expect(
      sharedIndex.get(
        threadKey({ environmentId: a, threadId: ThreadId.make("audit-shared-chat") }),
      ),
    ).toMatchObject({
      role: "audit",
      roleLabel: "Post-Hoc Audit",
      title: "Post-hoc audit ingress pool",
    });
    expect(
      sharedIndex.get(threadKey({ environmentId: a, threadId: ThreadId.make("fix-shared-chat") })),
    ).toMatchObject({
      role: "active_fix",
      roleLabel: "Active Fix",
      title: "Patch ingress pool",
    });

    // Commander genuinely shipping its own active fix preserves both roles.
    const selfFixOutage = incident("self-fix", {
      title: "Production incident: Cache stampede",
      coordination: {
        commander: chat("self-fix", thread("self-fix-lead")),
        activeFixTaskId: "self-fix-repair",
        fixes: [
          fix("self-fix-repair", {
            title: "Rate limit cache miss",
            stage: "patching",
            active: true,
            delivery: null,
            ...thread("self-fix-lead"),
            audit: null,
          }),
        ],
      },
    });
    expect(
      resolveEmergencyThreadDisplay([feedServer(a, "live", [selfFixOutage])], {
        environmentId: a,
        threadId: ThreadId.make("self-fix-lead"),
      }),
    ).toMatchObject({
      role: "lead",
      roleLabel: "Lead Commander · Active Fix",
      title: "Cache stampede",
    });

    // A closed historical repair with no active fix is never advertised as Active Fix.
    const closedFixOutage = incident("closed-fix", {
      coordination: {
        commander: chat("closed-fix", thread("closed-lead")),
        activeFixTaskId: null,
        fixes: [
          fix("old-fix", {
            title: "Abandoned patch",
            stage: "closed",
            active: false,
            delivery: null,
            ...thread("closed-fix-chat"),
            audit: null,
          }),
        ],
      },
    });
    expect(incidentHeaderChatButtons(closedFixOutage, a)).toEqual({
      primary: {
        kind: "lead",
        label: "Open Lead Chat",
        ref: { environmentId: a, threadId: ThreadId.make("closed-lead") },
      },
      secondary: null,
    });

    // Repair with no direct thread sharing a taskId with an audit never steals the audit's thread.
    const auditOnlyFixOutage = incident("audit-only-fix", {
      coordination: {
        commander: chat("audit-only-fix", thread("lead-aof")),
        activeFixTaskId: "fix-aof",
        fixes: [
          fix("fix-aof", {
            title: "Queued repair",
            stage: "queued",
            active: true,
            delivery: null,
            audit: chat("fix-aof", {
              title: "Post-hoc audit queued repair",
              ...thread("audit-aof-chat"),
            }),
          }),
        ],
      },
    });
    const baseAofServer = feedServer(a, "live", [auditOnlyFixOutage]);
    const aofServers = [
      {
        ...baseAofServer,
        board: {
          ...baseAofServer.board!,
          taskLinks: [
            {
              environmentId: a,
              threadId: ThreadId.make("audit-aof-chat"),
              nodeId: "fix-aof",
              primary: true,
              mode: "ship" as const,
              phase: null,
            },
          ],
        },
      },
    ];
    const aofAuditRef = { environmentId: a, threadId: ThreadId.make("audit-aof-chat") };
    expect(
      incidentChildChats(auditOnlyFixOutage, a, aofServers, aofAuditRef).map((r) => [
        r.kind,
        r.roleLabel,
        r.ref?.threadId ?? null,
        r.isCurrent,
      ]),
    ).toEqual([
      ["active_fix", "Active Fix", null, false],
      ["audit", "Post-Hoc Audit", ThreadId.make("audit-aof-chat"), true],
    ]);
    expect(incidentHeaderChatButtons(auditOnlyFixOutage, a, aofServers)).toEqual({
      primary: {
        kind: "lead",
        label: "Open Lead Chat",
        ref: { environmentId: a, threadId: ThreadId.make("lead-aof") },
      },
      secondary: null,
    });

    // Pinned emergency without older turns in board snapshot inherits richer turns from taskLookup,
    // and unmatched active task-only emergencies stay visible even when an empty incident feed exists.
    const slimPinned: FactoryTaskSnapshot = {
      ...dismissedTask,
      id: "task-pinned-rich",
      state: "running",
      emergencyDismissedAt: null,
      activeAgent: {
        environmentId: a,
        threadId: ThreadId.make("task-em-fix-turn"),
        turnId: "t-new",
        turnSeq: 2,
        role: "repair",
      },
    };
    const richLookup = {
      byId: new Map([
        [
          "task-pinned-rich",
          { environmentId: a, task: { ...doneDismissed, id: "task-pinned-rich" } },
        ],
      ]),
      byThread: new Map([
        [
          scopedThreadKey(oldTurnRef),
          { environmentId: a, task: { ...doneDismissed, id: "task-pinned-rich" } },
        ],
      ]),
    };
    const emptyFeedWithBoard = [
      {
        ...feedServer(a, "live", []),
        board: {
          ...feedServer(a, "live", []).board!,
          board: board({ emergencies: [slimPinned] }),
        },
      },
    ];
    const enriched = fleetHudEmergencies(emptyFeedWithBoard, oldTurnRef, richLookup);
    expect(enriched[0]?.task.turns).toHaveLength(2);
    expect(taskEmergencyChildChats(enriched[0]!, oldTurnRef, emptyFeedWithBoard)).toEqual([
      expect.objectContaining({
        roleLabel: "Lead Commander",
        stageLabel: "Turn 1",
        isCurrent: true,
      }),
    ]);
    expect(
      fleetUnmatchedActiveEmergencies(emptyFeedWithBoard, oldTurnRef, richLookup).map(
        (e) => e.task.id,
      ),
    ).toEqual(["task-pinned-rich"]);
  });

  it("puts each outage in one section of the War Room, the loudest first", () => {
    const off = { emergencyDismissedAt: stamp };
    const recovered = { status: "recovered" } as const;
    const all = fleetAllIncidents([
      feedServer(a, "live", [
        incident("recovered", { ...recovered, recoveredAt: stamp }),
        incident("contained", { status: "contained" }),
        incident("degraded", { status: "degraded" }),
        incident("stalled-older", { startedAt: "2026-12-14T15:00:00Z" }),
        incident("stalled-newer"),
        incident("armed-later", { alarmState: "armed", ringAt: "2026-12-14T16:09:00Z" }),
        incident("armed-sooner", { alarmState: "armed", ringAt: "2026-12-14T16:02:00Z" }),
        incident("firing", { status: "contained", alarmState: "firing", ringAt: stamp }),
        incident("off-contained", { ...off, status: "contained" }),
        incident("off-degraded", { ...off, status: "degraded" }),
        incident("off-older", { ...off, ...recovered, recoveredAt: "2026-12-13T10:00:00Z" }),
        incident("off-newer", { ...off, ...recovered, recoveredAt: "2026-12-14T10:00:00Z" }),
      ]),
    ]);
    const hud = all.filter((entry) => !entry.incident.emergencyDismissedAt);
    const room = incidentRoom(hud, all);
    expect(incidentIds(room.pinned)).toEqual([
      "firing",
      "armed-sooner",
      "armed-later",
      "stalled-newer",
      "stalled-older",
      "degraded",
      "contained",
      "recovered",
    ]);
    expect(incidentIds(room.monitoring)).toEqual(["off-degraded", "off-contained"]);
    expect(incidentIds(room.resolved)).toEqual(["off-newer", "off-older"]);
  });
});

describe("turns", () => {
  const turns = [
    turn(3, "review", { state: "queued", ending: null, threadId: null }),
    turn(1, "plan"),
    turn(2, "execute", { state: "active", ending: null, environmentId: b }),
  ];

  it("follows the turn the Factory names, then the one still open", () => {
    expect(activeTurn({ turns })?.id).toBe("turn-2");
    const agent = {
      turnId: "turn-1",
      turnSeq: 1,
      role: "plan" as const,
      threadId: null,
      environmentId: null,
    };
    expect(activeTurn({ turns, activeAgent: agent })?.id).toBe("turn-1");
    expect(activeTurn({ turns: [turn(1, "plan")] })).toBeNull();
    expect(turnLabel(turns[0]!)).toBe("Review · turn 3");
  });

  it("opens the active turn's chat on the machine that runs it", () => {
    expect(turnThread({ turns }, a)).toEqual({
      environmentId: b,
      threadId: ThreadId.make("thread-2"),
    });
    // With nothing running, the latest turn that had a chat is the one to read.
    expect(turnThread({ turns: [turn(1, "plan"), turn(2, "execute")] }, a)).toEqual({
      environmentId: a,
      threadId: ThreadId.make("thread-2"),
    });
    expect(turnThread({ turns: [turns[0]!] }, a)).toBeNull();
    expect(turnThread({}, a)).toBeNull();
  });

  it("says which turn a task is on", () => {
    expect(taskTurnLabel({ turns })).toBe("Building · turn 2");
    expect(taskTurnLabel({ turns: [turn(1, "plan"), turn(2, "review")] })).toBe("Review · turn 2");
    expect(taskTurnLabel({})).toBeNull();
  });

  it("says what a task is doing without naming turns, roles or states", () => {
    const say = (task: Parameters<typeof taskProgress>[0], blockers = 0) => {
      const { headline, detail, tone } = taskProgress(task, blockers);
      return [headline, detail, tone];
    };
    const active = turn(2, "repair", {
      state: "active",
      ending: null,
      brief: "\n## Cap the retries\nThen add the index.",
    });
    expect(say({ state: "running", turns: [turn(1, "execute"), active] })).toEqual([
      "Fixing what the last check found",
      "Cap the retries",
      "live",
    ]);
    expect(say({ state: "waiting_human", pauseKind: "mess_report" })[2]).toBe("critical");
    expect(
      say({
        state: "waiting_release",
        delivery: { phase: "release_paused", releasePauseReason: "Canary failed" },
      }),
    ).toEqual(["Release paused", "Canary failed", "attention"]);
    expect(say({ state: "ready", autonomy: "auto" }, 2)[0]).toBe("Waiting for 2 tasks to finish");
    // Only an autonomous task starts by itself.
    expect(say({ state: "ready", autonomy: "auto" })[0]).toMatch(/^Queued/);
    expect(say({ state: "ready", autonomy: "human" })[0]).toBe("Ready when you are");
  });

  it("warns on a long run and marks the hard stop, without blocking either", () => {
    expect(turnsAlert({ turnsTotal: 9, turnsWarning: false })).toBeNull();
    expect(turnsAlert({ turnsTotal: 10, turnsWarning: true })).toEqual({
      level: "warning",
      label: "10 turns so far",
    });
    expect(turnsAlert({ turnsTotal: 20, turnsWarning: true, hardStopLimit: 20 })).toEqual({
      level: "hard_stop",
      label: "Stopped after 20 turns",
    });
  });
});

describe("fleet", () => {
  it("names only troubled providers, worst first, with the commands each takes", () => {
    const provider = (
      providerId: string,
      status: "healthy" | "throttled" | "exhausted" | "paused",
    ) => ({ providerId, status, resetsAt: null, lastError: null }) as const;
    const troubled = troubledProviders([
      provider("d", "paused"),
      provider("c", "healthy"),
      provider("b", "throttled"),
      provider("a", "exhausted"),
    ]);
    expect(troubled.map((entry) => entry.providerId)).toEqual(["a", "b", "d"]);
    expect(troubledProviders(undefined)).toEqual([]);
    expect(providerCommands("paused")).toEqual(["resume", "reset"]);
    expect(providerCommands("exhausted")).toEqual(["pause", "reset"]);
  });

  it("keeps an override pending until it is answered and lists its mutations whole", () => {
    const pending = {
      id: "o1",
      reason: "Skip the queue",
      actions: [{ action: "evict_main", task_id: "t1", force: true }, { note: "no verb" }],
      status: "pending" as const,
    };
    const answered = { ...pending, id: "o2", status: "approved" as const };
    const legacy = { id: "o3", reason: "", actions: [], approved: false };
    expect(pendingOverrides([pending, answered, legacy]).map((entry) => entry.id)).toEqual([
      "o1",
      "o3",
    ]);
    expect(overrideMutations(pending)).toEqual([
      {
        verb: "evict_main",
        fields: [
          ["task_id", "t1"],
          ["force", "true"],
        ],
      },
      { verb: "mutation", fields: [["note", "no verb"]] },
    ]);
    expect(overrideTouches(pending, "t1")).toBe(true);
    expect(overrideTouches(pending, "t2")).toBe(false);
    expect(overrideTouches({ ...pending, requestedByTaskId: "t2" }, "t2")).toBe(true);
    // Two servers on one Factory report the same request. It is asked once.
    const servers = [
      server(a, "live", board({ founderOverrides: [pending] })),
      server(b, "live", board({ founderOverrides: [pending, answered] })),
    ];
    expect(
      fleetOverrides(servers).map(({ environmentId, override }) => [environmentId, override.id]),
    ).toEqual([[a, "o1"]]);
  });
});

describe("replies", () => {
  it("sends an option as itself and lets typed text ride along", () => {
    expect(replyAction(a, "t1", { option: "Retry once", text: "  rebase first \n" })).toEqual({
      environmentId: a,
      action: "reply_task",
      taskId: "t1",
      message: "rebase first",
      options: ["Retry once"],
    });
    expect(replyAction(a, "t1", { option: "Park" })).toEqual({
      environmentId: a,
      action: "reply_task",
      taskId: "t1",
      message: "Park",
      options: ["Park"],
    });
    expect(replyAction(a, "t1", { text: "do it by hand" })).toEqual({
      environmentId: a,
      action: "reply_task",
      taskId: "t1",
      message: "do it by hand",
    });
    expect(replyAction(a, "t1", { text: "   " })).toBeNull();
  });
});

it("reopens idle tasks and interruptible waits, never a plain release wait", () => {
  const wait = { state: "waiting_release" } as const;
  const interruptible = [
    { ...wait, isEmergency: true },
    { ...wait, isEmergency: true, waitOnTasks: ["repair-1"] },
    { ...wait, isEmergency: false, waitOnTasks: ["dep-1"] },
  ];
  const blocked = [
    wait,
    { ...wait, isEmergency: false, waitOnTasks: [] },
    { state: "running", isEmergency: true, waitOnTasks: ["repair-1"] },
    { state: "sleeping", isEmergency: true },
  ] as const;
  for (const task of interruptible) {
    expect(canInterruptWait(task)).toBe(true);
    expect(canReopenTask(task)).toBe(true);
  }
  for (const task of blocked) {
    expect(canInterruptWait(task)).toBe(false);
    expect(canReopenTask(task)).toBe(false);
  }
  for (const state of ["done", "parked"] as const) {
    expect(canInterruptWait({ state })).toBe(false);
    expect(canReopenTask({ state })).toBe(true);
  }
});

it("targets the current delivery, even if a new queue entry retains a past merge SHA", () => {
  expect(evictionAction({ state: "waiting_release", waitOnTasks: ["other"] })).toBeNull();
  expect(evictionAction({ state: "waiting_release" })).toBe("evict_mq");
  expect(evictionAction({ state: "done", doneOutcome: "merged" })).toBe("evict_main");
  expect(evictionAction({ mergedSha: "a".repeat(40), deliveryStage: "enqueued" })).toBe("evict_mq");
  expect(evictionAction({ deliveryStage: "evicted", mergedSha: "a".repeat(40) })).toBeNull();
});

describe("Factory history status pills", () => {
  // Web and mobile both draw these, so one table covers both clients.
  const pills: Record<FactoryTaskState, readonly [label: string, tone: string]> = {
    unstarted: ["Unstarted", "muted"],
    ready: ["Ready", "muted"],
    running: ["Running", "info"],
    sleeping: ["Sleeping", "muted"],
    waiting_release: ["Shipped", "info"],
    waiting_human: ["Needs you", "warning"],
    done: ["Done", "success"],
    parked: ["Parked", "warning"],
    trashed: ["Trashed", "muted"],
  };
  const states = FactoryTaskState.literals;

  it("gives a task that left the lineup one pill per v3 state", () => {
    expect(
      Object.fromEntries(
        states.map((state) => {
          const status = lineupHistoryStatus({ state, lastReason: "added" });
          return [state, [status.label, status.tone]];
        }),
      ),
    ).toEqual(pills);
  });

  it("says a still-startable task was removed by hand, and how a finished one ended", () => {
    const removed = (state: FactoryTaskState) =>
      lineupHistoryStatus({ state, lastReason: "removed" }).label;
    expect(states.filter((state) => removed(state) === "Removed")).toEqual(["unstarted", "ready"]);
    expect(removed("running")).toBe("Running");
    expect(lineupHistoryStatus({ state: "done", lastReason: "done" })).toEqual({
      label: "Done",
      tone: "success",
    });
    expect(
      (["merged", "completed", "closed", "no_change"] as const).map(
        (doneOutcome) =>
          lineupHistoryStatus({ state: "done", doneOutcome, lastReason: "done" }).detail,
      ),
    ).toEqual(["Merged", "Completed", "Closed", "No change"]);
  });

  it("gives a Factory log row one pill per v3 state, whichever field carries it", () => {
    for (const state of states) {
      const expected = { label: pills[state][0], tone: pills[state][1] };
      // A v3 server sends the state. Its status repeats it, and intake marks an unstarted task.
      expect(
        factoryLogStatus({
          state,
          status: state,
          triageState: state === "unstarted" ? "intake" : state === "parked" ? "parked" : "placed",
        }),
      ).toEqual(expected);
      expect(factoryLogStatus({ status: state, triageState: "placed" })).toEqual(expected);
    }
  });

  it("keeps the older ledger's log statuses readable", () => {
    const label = (node: Parameters<typeof factoryLogStatus>[0]) => factoryLogStatus(node).label;
    expect(label({ status: "done", triageState: "placed", deliveryStage: "merged" })).toBe(
      "Merged",
    );
    expect(label({ status: "shipped", triageState: "placed" })).toBe("Shipped");
    expect(label({ status: "received", triageState: "intake" })).toBe("Intake");
    expect(label({ status: "running", triageState: "parked" })).toBe("Parked");
    expect(factoryLogStatus({ status: "needs_review", triageState: "placed" })).toEqual({
      label: "Needs review",
      tone: "muted",
    });
  });
});

describe("delivery projection helpers", () => {
  it("renders every live delivery phase in waitLabel and preserves legacy fallback", () => {
    expect(waitLabel({ waitOnTasks: ["t2"], delivery: { phase: "merge_queue" } })).toBe(
      "Waiting on tasks",
    );
    expect(
      Object.fromEntries(
        (
          [
            "review",
            "ci_checks",
            "queueing",
            "merge_queue",
            "rolling_dev",
            "rolling_prod",
            "release_paused",
          ] as const
        ).map((phase) => [phase, waitLabel({ delivery: { phase } })]),
      ),
    ).toEqual({
      review: "Shipping · In Review",
      ci_checks: "Shipping · CI Checks",
      queueing: "Shipping · Queueing",
      merge_queue: "Shipping · Merge Queue",
      rolling_dev: "Shipping · Dev",
      rolling_prod: "Shipping · Prod",
      release_paused: "Shipping · Release Paused",
    });
    expect(deliveryPhaseLabel.release_paused).toBe("Shipping · Release Paused");
    expect(waitLabel({ waitFor: { target: "prod_live" } })).toBe("Shipping → Prod");
    expect(waitLabel({ waitFor: { target: "dev_live" } })).toBe("Shipping → Dev");
    expect(waitLabel({ waitFor: { target: "merged" } })).toBe("Shipping → Merge");
    expect(waitLabel({})).toBe("Shipping");
  });

  it("detects release_paused state, pause reason, PR links, and stage elapsed time", () => {
    const paused = {
      state: "waiting_release" as const,
      delivery: {
        phase: "release_paused" as const,
        releasePauseReason: "  Canary rollback active  ",
        prUrl: "https://github.com/GraphideHQ/graphide-ci-base/pull/585",
        prNumber: 585,
      },
    };
    expect(isReleasePaused(paused)).toBe(true);
    expect(isReleasePaused({ ...paused, waitOnTasks: ["t2"] })).toBe(false);
    expect(isReleasePaused({ state: "running", delivery: paused.delivery })).toBe(false);
    expect(releasePauseReason(paused)).toBe("Canary rollback active");
    expect(
      releasePauseReason({ delivery: { phase: "release_paused", releasePauseReason: "  " } }),
    ).toBeNull();
    expect(deliveryPrLink(paused)).toEqual({
      url: "https://github.com/GraphideHQ/graphide-ci-base/pull/585",
      number: 585,
    });
    expect(
      deliveryPrLink({
        factoryTask: {
          prUrl: "https://github.com/GraphideHQ/graphide-ci-base/pull/77",
          prNumber: 77,
        },
      }),
    ).toEqual({
      url: "https://github.com/GraphideHQ/graphide-ci-base/pull/77",
      number: 77,
    });
    expect(deliveryPrLink({ prUrl: "javascript:alert(1)" })).toBeNull();

    expect(deliveryStageElapsed("2026-12-14T15:59:30Z", now)).toBe("<1m");
    expect(deliveryStageElapsed("2026-12-14T15:46:00Z", now)).toBe("14m");
    expect(deliveryStageElapsed("2026-12-14T13:48:00Z", now)).toBe("2h 12m");
    expect(deliveryStageElapsed("2026-12-13T13:00:00Z", now)).toBe("1d 3h");
    expect(deliveryStageElapsed(null, now)).toBeNull();
  });

  it("projects all 5 pipeline steps accurately across live phases and legacy fallback", () => {
    const statuses = (input: Parameters<typeof deliveryPipelineSteps>[0]) =>
      deliveryPipelineSteps(input).map((step) => [step.key, step.status]);

    expect(statuses({ delivery: { phase: "review" }, waitFor: { target: "prod_live" } })).toEqual([
      ["review", "active"],
      ["ci_mq", "pending"],
      ["merged", "pending"],
      ["dev_live", "pending"],
      ["prod_live", "pending"],
    ]);
    expect(statuses({ delivery: { phase: "merge_queue" } })).toEqual([
      ["review", "completed"],
      ["ci_mq", "active"],
      ["merged", "pending"],
      ["dev_live", "pending"],
      ["prod_live", "pending"],
    ]);
    expect(
      deliveryPipelineSteps({ delivery: { phase: "merge_queue" } }).find((s) => s.key === "ci_mq")
        ?.detail,
    ).toBe("Merge Queue");
    expect(statuses({ delivery: { phase: "rolling_dev" } })).toEqual([
      ["review", "completed"],
      ["ci_mq", "completed"],
      ["merged", "completed"],
      ["dev_live", "active"],
      ["prod_live", "pending"],
    ]);
    expect(statuses({ delivery: { phase: "rolling_prod" } })).toEqual([
      ["review", "completed"],
      ["ci_mq", "completed"],
      ["merged", "completed"],
      ["dev_live", "completed"],
      ["prod_live", "active"],
    ]);
    expect(
      statuses({
        delivery: { phase: "release_paused", devLiveAt: stamp },
        waitFor: { target: "prod_live" },
      }),
    ).toEqual([
      ["review", "completed"],
      ["ci_mq", "completed"],
      ["merged", "completed"],
      ["dev_live", "completed"],
      ["prod_live", "paused"],
    ]);
    expect(
      statuses({
        delivery: { phase: "release_paused", devLiveAt: null },
        waitFor: { target: "prod_live" },
      }),
    ).toEqual([
      ["review", "completed"],
      ["ci_mq", "completed"],
      ["merged", "completed"],
      ["dev_live", "active"],
      ["prod_live", "paused"],
    ]);
    // Legacy fallback when delivery is absent
    expect(statuses({ deliveryStage: "merged", waitFor: { target: "prod_live" } })).toEqual([
      ["review", "completed"],
      ["ci_mq", "completed"],
      ["merged", "completed"],
      ["dev_live", "active"],
      ["prod_live", "pending"],
    ]);
    expect(
      deliveryPipelineSteps({ deliveryStage: "enqueued", waitFor: { target: "merged" } }).map(
        (step) => [step.key, step.target, step.beyondTarget],
      ),
    ).toEqual([
      ["review", false, false],
      ["ci_mq", false, false],
      ["merged", true, false],
      ["dev_live", false, true],
      ["prod_live", false, true],
    ]);
  });
});

describe("messes", () => {
  it("lists each mess once from a live server, ahead of paused releases", () => {
    const mess = (id: string, patch: Partial<FactoryTaskSnapshot> = {}) =>
      task(id, { state: "waiting_human", pauseKind: "mess_report", ...patch });
    const paused = task("paused", {
      state: "waiting_release",
      delivery: { phase: "release_paused", releasePauseReason: "Canary failed" },
    });
    const both = mess("both", { whatBroke: "Writes fail", messSummary: "x", blastRadius: "EU" });
    const alerts = fleetMessReports([
      server(b, "stale", board({ messReports: [mess("both", { whatBroke: "Old" })] })),
      server(b, "offline", board({ messReports: [mess("unreachable")] })),
      server(
        a,
        "live",
        board({
          waitingRelease: [task("rolling", { state: "waiting_release" }), paused],
          messReports: [both],
          needsYou: [
            both,
            mess("asked", { humanQuestion: "Revert?" }),
            task("plan", { state: "waiting_human", pauseKind: "plan_approval" }),
          ],
        }),
      ),
      server(b, "live", board({ needsYou: [mess("late", { messSummary: "Queue stuck" })] })),
    ]);
    expect(
      alerts.map((row) => [row.environmentId, row.task.id, row.kind, row.summary, row.blastRadius]),
    ).toEqual([
      [a, "both", "mess_report", "Writes fail", "EU"],
      [a, "asked", "mess_report", "Revert?", null],
      [b, "late", "mess_report", "Queue stuck", null],
      [a, "paused", "release_paused", "Canary failed", null],
    ]);
  });

  it("parks only a waiting plan without an attached delivery or non-plan pause", () => {
    const waiting = { state: "waiting_human", starterTurn: "execute" } as const;
    expect(isParkablePlanTask({ ...waiting, starterTurn: "plan" })).toBe(true);
    expect(
      isParkablePlanTask({ ...waiting, starterTurn: "plan", pauseKind: "plan_approval" }),
    ).toBe(true);
    expect(isParkablePlanTask({ ...waiting, turns: [turn(2, "plan"), turn(1, "execute")] })).toBe(
      true,
    );
    expect(
      isParkablePlanTask({
        ...waiting,
        starterTurn: "plan",
        turns: [turn(1, "plan"), turn(2, "execute")],
      }),
    ).toBe(false);
    expect(
      isParkablePlanTask({
        ...waiting,
        starterTurn: "plan",
        pauseKind: "plan_approval",
        prUrl: "https://github.com/acme/repo/pull/9",
      }),
    ).toBe(false);
    expect(
      isParkablePlanTask({
        ...waiting,
        starterTurn: "plan",
        pauseKind: "plan_approval",
        deliveryStage: "awaiting_review",
      }),
    ).toBe(false);
    expect(
      isParkablePlanTask({
        ...waiting,
        starterTurn: "plan",
        pauseKind: "plan_approval",
        factoryTask: { prUrl: "https://github.com/acme/repo/pull/9", prNumber: 9 },
      }),
    ).toBe(false);
    expect(isParkablePlanTask({ state: "running", starterTurn: "plan" })).toBe(false);
    expect(isParkablePlanTask({ ...waiting, starterTurn: "plan", pauseKind: "mess_report" })).toBe(
      false,
    );
    expect(isParkablePlanTask({ ...waiting, starterTurn: "plan", pauseKind: "founder_gate" })).toBe(
      false,
    );
  });
});

it("drafts digest questions that end where the person types", () => {
  expect(formatDigestManagerPrompt({ windowHours: 24, plainText: "Shipped 2\n" })).toBe(
    "Let's discuss this Factory digest (last 24h):\n\nShipped 2\n\nQuestion: ",
  );
  const shared = { title: "Restore pickup", repo: "acme/repo", threadId: null };
  expect(
    formatDigestItemManagerPrompt({
      ...shared,
      kind: "release_rollback",
      taskId: null,
      pauseKind: null,
      whatBroke: null,
      messSummary: "Canary failed",
      blastRadius: "EU",
      prNumber: 7,
      prUrl: "https://example.com/pr/7",
      occurredAt: stamp,
    }),
  ).toBe(
    [
      "Let's discuss this item from the Factory digest:",
      "",
      "Release rollback: Restore pickup",
      "Repo: acme/repo",
      "PR: #7 https://example.com/pr/7",
      "What broke: Canary failed",
      "Blast radius: EU",
      "",
      "Question: ",
    ].join("\n"),
  );
  const finished = {
    ...shared,
    taskId: "t1",
    lane: null,
    priority: "p1",
    doneAt: stamp,
    turnsTotal: 2,
  } as const;
  expect(
    formatDigestItemManagerPrompt({
      ...finished,
      doneOutcome: "merged",
      mergedSha: null,
      prNumber: null,
      prUrl: null,
      reviewRounds: 1,
    }),
  ).toBe(
    "Let's discuss this item from the Factory digest:\n\nShipped: Restore pickup\nTask: t1\nRepo: acme/repo\nOutcome: Merged\n\nQuestion: ",
  );
  expect(
    formatDigestItemManagerPrompt({
      ...finished,
      doneOutcome: "no_change",
      doneReason: "Recovered",
    }),
  ).toContain("Completed: Restore pickup\nTask: t1\nRepo: acme/repo\nOutcome: No change\nReason: ");
});

describe("workTurns, reviewTurns, latestWorkChat, and nonPrimaryWorkChatNotice", () => {
  const mkTurn = (
    turnSeq: number,
    role: FactoryTurn["role"],
    threadId: string | null,
    patch: Partial<FactoryTurn> = {},
  ): FactoryTurn => ({
    id: `t-${turnSeq}`,
    taskId: "task-1",
    turnSeq,
    role,
    brief: null,
    threadId: threadId ? ThreadId.make(threadId) : null,
    environmentId: null,
    threadBookmarkMsgId: null,
    reuseThread: false,
    state: "ended",
    ending: "done",
    triggeredBy: null,
    startedAt: null,
    endedAt: null,
    ...patch,
  });

  const envA = EnvironmentId.make("env-a");

  it("separates real work turns from review turns and resolves latestWorkChat across all idle/active states", () => {
    const turns = [
      mkTurn(1, "execute", "chat-work-1", { ending: "ship" }),
      mkTurn(2, "review", "chat-rev-1", { ending: "repair" }),
      mkTurn(3, "repair", "chat-work-1", { ending: "ship" }),
      mkTurn(4, "review", "chat-rev-1", { ending: "approve" }),
      mkTurn(5, "rollout", "chat-work-2", { ending: "sleep" }),
    ];

    expect(workTurns({ turns }).map((t) => t.turnSeq)).toEqual([1, 3, 5]);
    expect(reviewTurns({ turns }).map((t) => t.turnSeq)).toEqual([2, 4]);
    expect(isReviewTurn(turns[1]!)).toBe(true);
    expect(isReviewTurn(turns[0]!)).toBe(false);
    expect(latestWorkTurn({ turns })?.turnSeq).toBe(5);

    for (const state of [
      "running",
      "waiting_human",
      "sleeping",
      "waiting_release",
      "ready",
      "done",
      "parked",
    ] as const) {
      expect(latestWorkChat({ state, turns }, envA)).toEqual({
        environmentId: envA,
        threadId: ThreadId.make("chat-work-2"),
      });
    }

    // Even while an active review agent is running, latestWorkChat skips the review thread.
    expect(
      latestWorkChat(
        {
          state: "running",
          activeAgent: {
            turnId: "t-6",
            turnSeq: 6,
            role: "review",
            threadId: ThreadId.make("chat-rev-2"),
            environmentId: null,
          },
          turns: [...turns, mkTurn(6, "review", "chat-rev-2", { state: "active", ending: null })],
        },
        envA,
      ),
    ).toEqual({ environmentId: envA, threadId: ThreadId.make("chat-work-2") });

    // Only tasks with zero chats return null.
    expect(latestWorkChat({ state: "unstarted", turns: [] }, envA)).toBeNull();

    // Adopted external PR with only review chats falls back to its review chat cleanly.
    expect(
      latestWorkChat(
        { state: "waiting_human", turns: [mkTurn(1, "review", "chat-rev-only")] },
        envA,
      ),
    ).toEqual({ environmentId: envA, threadId: ThreadId.make("chat-rev-only") });

    // taskPrimaryChat for emergency HUD cards also skips review turns.
    expect(
      taskPrimaryChat(
        {
          id: "em-1",
          state: "running",
          turns: [
            mkTurn(1, "emergency", "chat-lead"),
            mkTurn(2, "review", "chat-rev", { state: "active", ending: null }),
          ],
        },
        envA,
      ),
    ).toEqual({ environmentId: envA, threadId: ThreadId.make("chat-lead") });
  });

  it("reports nonPrimaryWorkChatNotice only on review or older superseded work threads", () => {
    const turns = [
      mkTurn(1, "execute", "chat-work-1", { ending: "ship" }),
      mkTurn(2, "review", "chat-rev-1", { ending: "approve" }),
      mkTurn(3, "rollout", "chat-work-2", { ending: "sleep" }),
    ];
    const task = { state: "sleeping" as const, turns };

    // On latest work chat: no banner.
    expect(
      nonPrimaryWorkChatNotice(task, envA, {
        environmentId: envA,
        threadId: ThreadId.make("chat-work-2"),
      }),
    ).toBeNull();

    // On review thread: review banner pointing to latest work chat.
    expect(
      nonPrimaryWorkChatNotice(task, envA, {
        environmentId: envA,
        threadId: ThreadId.make("chat-rev-1"),
      }),
    ).toEqual({
      kind: "review",
      currentTurnSeq: 2,
      latestWorkChat: { environmentId: envA, threadId: ThreadId.make("chat-work-2") },
      latestTurnSeq: 3,
      latestTurnRole: "rollout",
    });

    // On older work thread: older_work banner pointing to latest work chat.
    expect(
      nonPrimaryWorkChatNotice(task, envA, {
        environmentId: envA,
        threadId: ThreadId.make("chat-work-1"),
      }),
    ).toEqual({
      kind: "older_work",
      currentTurnSeq: 1,
      latestWorkChat: { environmentId: envA, threadId: ThreadId.make("chat-work-2") },
      latestTurnSeq: 3,
      latestTurnRole: "rollout",
    });

    expect(
      taskOwnsThread(task, envA, {
        environmentId: envA,
        threadId: ThreadId.make("chat-rev-1"),
      }),
    ).toBe(true);
    expect(
      taskOwnsThread(task, envA, {
        environmentId: envA,
        threadId: ThreadId.make("unrelated"),
      }),
    ).toBe(false);
  });

  it("classifies work turn chat numbers, new chats, continuations, no-chat gaps, and revived chats", () => {
    const turns = [
      mkTurn(1, "execute", "chat-a", { ending: "ship" }),
      mkTurn(2, "review", "chat-rev-1", { ending: "repair" }),
      mkTurn(3, "repair", "chat-a", { ending: "ship" }),
      mkTurn(4, "repair", null, { ending: "superseded" }),
      mkTurn(5, "repair", "chat-a", { ending: "ship" }),
      mkTurn(6, "repair", "chat-b", { ending: "ship" }),
      mkTurn(7, "review", "chat-rev-2", { ending: "repair" }),
      mkTurn(8, "repair", "chat-a", { ending: "ship" }),
      mkTurn(9, "rollout", "chat-a", { state: "active", ending: null }),
      mkTurn(10, "repair", "chat-a", { environmentId: b, state: "queued", ending: null }),
    ];

    const info = workTurnChatInfo({ state: "running", turns }, envA);
    expect(info.has("t-2")).toBe(false);
    expect(info.has("t-7")).toBe(false);

    expect(info.get("t-1")).toEqual({
      chatNumber: 1,
      transition: "initial",
      startsGroup: true,
      totalWorkChats: 3,
      groupLabel: "Chat 1",
      shortLabel: "Chat 1",
    });
    // Interleaved review turn does not interrupt Chat 1 continuity.
    expect(info.get("t-3")).toMatchObject({
      chatNumber: 1,
      transition: "continued",
      startsGroup: false,
      groupLabel: "Chat 1",
      shortLabel: "Chat 1",
    });
    expect(info.get("t-4")).toMatchObject({
      chatNumber: null,
      transition: "none",
      startsGroup: true,
      groupLabel: "No chat yet",
      shortLabel: null,
    });
    // Returning to Chat 1 after a no-chat turn restarts the visual group without falsely marking revived.
    expect(info.get("t-5")).toMatchObject({
      chatNumber: 1,
      transition: "continued",
      startsGroup: true,
      groupLabel: "Chat 1",
      shortLabel: "Chat 1",
    });
    expect(info.get("t-6")).toMatchObject({
      chatNumber: 2,
      transition: "new",
      startsGroup: true,
      groupLabel: "Chat 2 · New chat",
      shortLabel: "Chat 2 · New",
    });
    // Returning to Chat 1 after Chat 2 ran is marked revived.
    expect(info.get("t-8")).toMatchObject({
      chatNumber: 1,
      transition: "revived",
      startsGroup: true,
      groupLabel: "Chat 1 · Revived",
      shortLabel: "Chat 1 · Revived",
    });
    expect(info.get("t-9")).toMatchObject({
      chatNumber: 1,
      transition: "continued",
      startsGroup: false,
      groupLabel: "Chat 1",
      shortLabel: "Chat 1",
    });
    // Same threadId on another host is a distinct new chat.
    expect(info.get("t-10")).toMatchObject({
      chatNumber: 3,
      transition: "new",
      startsGroup: true,
      groupLabel: "Chat 3 · New chat",
      shortLabel: "Chat 3 · New",
    });
  });
});
