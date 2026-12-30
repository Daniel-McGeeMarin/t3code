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
import {
  activeEmergencies,
  activeIncidents,
  activeTurn,
  alarmLabel,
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
  fleetAllIncidents,
  fleetEmergencies,
  fleetIncidents,
  fleetMessReports,
  fleetOverrides,
  formatDigestItemManagerPrompt,
  formatDigestManagerPrompt,
  groupRings,
  hasFactoryIncidentFeed,
  hasFactoryRoom,
  incidentActiveFix,
  incidentAlarmLabel,
  incidentAlertsLabel,
  incidentCommanderThread,
  incidentCustomersLabel,
  incidentDowntimeMs,
  incidentFixStageLabel,
  incidentFixThread,
  incidentRoom,
  incidentSummary,
  incidentThreadKeys,
  isParkablePlanTask,
  isReleasePaused,
  lineupHistoryStatus,
  overrideMutations,
  overrideTouches,
  pendingOverrides,
  providerCommands,
  releasePauseReason,
  replyAction,
  taskProgress,
  taskTurnLabel,
  troubledProviders,
  turnLabel,
  turnThread,
  turnsAlert,
  waitLabel,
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
