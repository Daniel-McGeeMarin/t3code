import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FactoryTaskState,
  type FactoryBoard,
  type FactoryOpsStrip,
  type FactoryTaskSnapshot,
  type FactoryTurn,
} from "@t3tools/contracts/factory";
import { describe, expect, it } from "vite-plus/test";
import {
  activeEmergencies,
  activeTurn,
  alarmLabel,
  compactAlarmLabel,
  deliveryPhaseLabel,
  deliveryPipelineSteps,
  deliveryPrLink,
  deliveryStageElapsed,
  emergencySummary,
  evictionAction,
  factoryLogStatus,
  fleetEmergencies,
  fleetOverrides,
  isReleasePaused,
  lineupHistoryStatus,
  overrideMutations,
  overrideTouches,
  pendingOverrides,
  providerCommands,
  releasePauseReason,
  replyAction,
  taskTurnLabel,
  troubledProviders,
  turnLabel,
  turnThread,
  turnsAlert,
  waitLabel,
} from "./factoryBoard.ts";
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
    expect(turnLabel(turns[0]!)).toBe("#3 review");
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
    expect(taskTurnLabel({ turns })).toBe("Turn 2: execute");
    expect(taskTurnLabel({ turns: [turn(1, "plan"), turn(2, "review")] })).toBe("Turn 2: review");
    expect(taskTurnLabel({})).toBeNull();
  });

  it("warns on a long run and marks the hard stop, without blocking either", () => {
    expect(turnsAlert({ turnsTotal: 9, turnsWarning: false })).toBeNull();
    expect(turnsAlert({ turnsTotal: 10, turnsWarning: true })).toEqual({
      level: "warning",
      label: "10 turns",
    });
    expect(turnsAlert({ turnsTotal: 20, turnsWarning: true, hardStopLimit: 20 })).toEqual({
      level: "hard_stop",
      label: "20/20 turns · hard stop",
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
    waiting_human: ["Waiting", "warning"],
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
