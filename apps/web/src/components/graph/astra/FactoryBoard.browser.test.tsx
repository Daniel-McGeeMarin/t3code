import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useThreadMessageJump } from "../../../lib/threadMessageJump";
import { TurnPillBar } from "../../watch/TurnPillBar";
import { graphIndex, type Task } from "@t3tools/client-runtime/state/task-graph";
import {
  EnvironmentId,
  ThreadId,
  type FactoryGraphAction,
  type FactoryGraphResponse,
  type FactoryHealth,
  type FactoryTaskSnapshot,
  type FactoryTurn,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import type { GraphCommands } from "../GraphControls";
import { FilterBar, TrashBin } from "./Controls";
import type { AstraGraphViewProps } from "./AstraGraphView";
import { factoryStats } from "./factory";
import { EmergencyPill } from "../../watch/FactoryHud";
import {
  AutonomyToggle,
  FactoryMeta,
  NeedsYouCard,
  ReopenTurn,
  WakeButton,
} from "./FactoryControls";
import { FactoryStrip } from "./FactoryStrip";
import { FleetBanner } from "./FleetBanner";
import { buildFlow, type AstraFilter } from "./flow";
import { FounderOverrideCard } from "./FounderOverrides";
import { RunStateBadge, TurnsBadge, TurnTimeline } from "./TaskRun";
import { FactoryList } from "./FactoryList";
import { TurnStatusView } from "./TurnStatusView";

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

function graph(nodes: Task[], factoryHealth?: FactoryHealth): FactoryGraphResponse {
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
    completedNodes: [],
    nodes,
    leverageRanking: [],
    edges: [],
    ...(factoryHealth ? { factoryHealth } : {}),
  };
}

function turn(turnSeq: number, role: FactoryTurn["role"], patch: Partial<FactoryTurn> = {}) {
  return {
    id: "turn-" + turnSeq,
    taskId: "raised",
    turnSeq,
    role,
    brief: null,
    threadId: ThreadId.make("thread-" + turnSeq),
    environmentId,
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

function snapshot(patch: Partial<FactoryTaskSnapshot> = {}): FactoryTaskSnapshot {
  return {
    id: "fire",
    title: "Checkout returns errors",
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
    turnsTotal: 0,
    turnsWarning: false,
    nonMergeStreak: 0,
    isEmergency: true,
    incidentKey: null,
    emergencyDismissedAt: null,
    alarmState: "none",
    alarmFireAt: null,
    ...patch,
  };
}

const health: FactoryHealth = {
  connected: true,
  unlaunchableCount: 2,
  runningCount: 3,
  queuedCount: 5,
  escalatedCount: 1,
  shippedCount: 2,
  doomLoopWarnings: 1,
  longAutoWarnings: 0,
  lanes: [
    { lane: "product", active: 1, cap: 4, queued: 1 },
    { lane: "repair", active: 2, cap: 2, queued: 3 },
  ],
  items: [
    {
      key: "doom_loop:raised",
      severity: "warn",
      title: "Repeated failures",
      summary: "This attempt is repeating the same failing action.",
      taskId: "raised",
    },
  ],
};

function commands(readOnly = false) {
  const submit = vi.fn(async (_input: FactoryGraphAction) => ({ environmentId, nodeId: "raised" }));
  const graphCommands: GraphCommands = {
    environmentId,
    busy: false,
    readOnly,
    submit,
    dismissEmergency: vi.fn(),
  };
  return { submit, commands: graphCommands };
}

it("restores a task from the Factory recycle bin", async () => {
  const { submit, commands: graphCommands } = commands();
  const data = graph([]);
  const trashed = task("old", { title: "Old task", status: "trashed" });
  const withTrash = { ...data, trashedNodes: [trashed] };
  const graphProps = {
    data: withTrash,
    index: graphIndex(withTrash),
    selected: null,
    readOnly: false,
    commands: graphCommands,
    lineup: {} as AstraGraphViewProps["lineup"],
    onPick: vi.fn(),
    onOpenChat: vi.fn(),
    onOpenManager: vi.fn(),
    onClose: vi.fn(),
  } satisfies Pick<AstraGraphViewProps, "data" | "index" | "readOnly" | "commands"> &
    Partial<AstraGraphViewProps>;
  await using screen = await render(<TrashBin graph={graphProps as AstraGraphViewProps} />);

  await userEvent.click(screen.getByRole("button", { name: "Trash (1)" }));
  const popup = page.getByRole("dialog", { name: "Trash" });
  await expect.element(popup.getByText("Old task")).toBeVisible();
  await userEvent.click(popup.getByRole("button", { name: "Restore" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    nodeId: "old",
    expectedRevision: 7,
    action: "restore",
  });
});

const raised = task("raised", {
  title: "Fix flaky deploy test",
  autonomy: "auto",
  escalated: true,
  state: "waiting_human",
  humanQuestion: "Tests fail on main. Retry or hand over?",
  humanOptions: ["Park", "Retry once"],
  humanRecommended: "Retry once",
  lane: "repair",
  attemptNum: 3,
  deliveryStage: "evicted",
});

it("answers a waiting task with an offered option, a typed note, or both", async () => {
  const { submit, commands: graphCommands } = commands();
  await using screen = await render(<NeedsYouCard node={raised} commands={graphCommands} />);

  await expect.element(screen.getByText("Tests fail on main. Retry or hand over?")).toBeVisible();
  // The recommended answer leads and reads as the primary action.
  const options = [...screen.container.querySelectorAll("[data-reply-option]")];
  expect(options.map((option) => option.getAttribute("data-reply-option"))).toEqual([
    "Retry once",
    "Park",
  ]);
  expect(options[0]?.hasAttribute("data-recommended")).toBe(true);

  const note = screen.getByRole("textbox", { name: "Reply to the agent" });
  await userEvent.fill(note, "rebase first");
  await userEvent.click(screen.getByRole("button", { name: /^Retry once/ }));
  expect(submit).toHaveBeenLastCalledWith({
    environmentId,
    action: "reply_task",
    taskId: "raised",
    message: "rebase first",
    options: ["Retry once"],
  });
  await expect.element(note).toHaveValue("");

  // A person can also answer in words of their own, with none of the options.
  await userEvent.fill(note, "hand it to me");
  await userEvent.click(screen.getByRole("button", { name: "Reply" }));
  expect(submit).toHaveBeenLastCalledWith({
    environmentId,
    action: "reply_task",
    taskId: "raised",
    message: "hand it to me",
  });
});

it("shows the question without letting a read-only viewer answer it", async () => {
  const { submit, commands: graphCommands } = commands(true);
  await using screen = await render(<NeedsYouCard node={raised} commands={graphCommands} />);

  await expect.element(screen.getByRole("button", { name: "Park" })).toBeDisabled();
  await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
});

it("keeps an emergency on the HUD until a person dismisses it, whatever the task says", async () => {
  const onOpen = vi.fn();
  const onDismiss = vi.fn(async () => true);
  const onOpenGraph = vi.fn();
  // The agent already called the task done. The alert is not its to clear.
  const fire = snapshot({
    state: "done",
    alarmState: "firing",
    turns: [turn(1, "emergency"), turn(2, "execute", { ending: "done" })],
  });
  await using screen = await render(
    <ul className="w-72">
      <EmergencyPill
        task={fire}
        onOpenGraph={onOpenGraph}
        canDismiss
        busy={false}
        onOpen={onOpen}
        onDismiss={onDismiss}
      />
    </ul>,
  );

  const pill = screen.container.querySelector("[data-emergency]")!;
  expect(pill.getAttribute("data-alarm")).toBe("firing");
  await expect.element(screen.getByText("Alarm ringing")).toBeVisible();
  expect(pill.querySelector("[data-run-state]")?.getAttribute("data-run-state")).toBe("done");
  await expect.element(screen.getByText("Turn 2: execute")).toBeVisible();

  // The pill itself is the way to the chat working the emergency.
  await userEvent.click(
    screen.getByRole("button", { name: "Emergency: Checkout returns errors. Open its chat" }),
  );
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onDismiss).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Open task in Factory" }));
  expect(onOpenGraph).toHaveBeenCalledOnce();
  expect(onDismiss).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Mitigated / Dismiss" }));
  expect(onDismiss).toHaveBeenCalledOnce();
  expect(onOpen).toHaveBeenCalledOnce();
});

it("leaves the dismiss to an operator", async () => {
  const onDismiss = vi.fn();
  await using screen = await render(
    <ul className="w-72">
      <EmergencyPill
        task={snapshot()}
        canDismiss={false}
        busy={false}
        onOpen={vi.fn()}
        onDismiss={onDismiss}
      />
    </ul>,
  );

  await expect.element(screen.getByRole("button", { name: "Mitigated / Dismiss" })).toBeDisabled();
  expect(onDismiss).not.toHaveBeenCalled();
});

it("lists a task's turns in order and jumps to the chat of the one picked", async () => {
  const onOpen = vi.fn();
  const turns = [
    turn(3, "review", { state: "queued", ending: null, threadId: null }),
    turn(1, "plan", {
      environmentId: EnvironmentId.make("other"),
      threadId: ThreadId.make("thread-2"),
      threadBookmarkMsgId: "first",
    }),
    turn(2, "execute", { state: "active", ending: null }),
  ];
  await using screen = await render(
    <TurnTimeline
      task={{ turns }}
      environmentId={environmentId}
      current={{ environmentId, threadId: ThreadId.make("thread-2") }}
      onOpen={onOpen}
    />,
  );

  const rows = screen.getByRole("button").elements();
  expect(rows.map((row) => row.textContent)).toEqual([
    "#1planHanded off",
    "#2executeActive",
    "#3reviewQueued",
  ]);
  // The turn of the open chat is marked, and a turn with no chat yet has nowhere to go.
  expect(rows.map((row) => row.getAttribute("aria-current"))).toEqual([null, "step", null]);
  await expect.element(screen.getByRole("button", { name: /^Turn #3 review/ })).toBeDisabled();

  await userEvent.click(screen.getByRole("button", { name: /^Turn #1 plan/ }));
  const ref = { environmentId: EnvironmentId.make("other"), threadId: ThreadId.make("thread-2") };
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(ref, "first");
  expect(useThreadMessageJump.getState().pending).toEqual({
    threadKey: scopedThreadKey(ref),
    messageId: "first",
  });
});

it("selects the picked turn when two bookmarks share the open chat", async () => {
  const current = { environmentId, threadId: ThreadId.make("same") };
  const onOpen = vi.fn();
  const turns = [
    turn(1, "plan", { ...current, threadBookmarkMsgId: "plan" }),
    turn(2, "execute", {
      ...current,
      threadBookmarkMsgId: "execute",
      state: "active",
      ending: null,
    }),
  ];
  await using screen = await render(
    <TurnPillBar
      task={{ turns }}
      current={current}
      environmentId={environmentId}
      onOpen={onOpen}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: /T2 · execute/ }));
  await userEvent.click(page.getByRole("button", { name: /Turn #1 plan/ }));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(current, "plan");
  expect(useThreadMessageJump.getState().pending).toEqual({
    threadKey: scopedThreadKey(current),
    messageId: "plan",
  });
  await expect.element(screen.getByRole("button", { name: /T1 · plan/ })).toBeVisible();
  await screen.rerender(
    <TurnPillBar
      task={{
        turns: [
          ...turns,
          turn(3, "repair", {
            ...current,
            threadBookmarkMsgId: "next",
            state: "active",
            ending: null,
          }),
        ],
      }}
      current={current}
      environmentId={environmentId}
      onOpen={onOpen}
    />,
  );
  await expect.element(screen.getByRole("button", { name: /T3 · repair/ })).toBeVisible();
});

it("says a provider outage once for the fleet, with its controls", async () => {
  const onCommand = vi.fn();
  const provider = (providerId: string, status: "healthy" | "exhausted" | "paused") => ({
    providerId,
    status,
    // Long past, so the countdown reads the same whenever the test runs.
    resetsAt: status === "exhausted" ? "2020-01-01T00:00:00Z" : null,
    lastError: null,
  });
  await using screen = await render(
    <FleetBanner
      providers={[
        provider("gamma", "healthy"),
        provider("beta", "paused"),
        provider("alpha", "exhausted"),
      ]}
      busy={false}
      onCommand={onCommand}
    />,
  );

  const banner = screen.getByRole("region", { name: "Provider quota" });
  await expect.element(banner).toHaveAttribute("data-fleet-banner", "exhausted");
  // The worst provider leads, and a healthy one is not mentioned at all.
  expect(
    [...screen.container.querySelectorAll("[data-provider]")].map((row) => [
      row.getAttribute("data-provider"),
      row.getAttribute("data-provider-status"),
    ]),
  ).toEqual([
    ["alpha", "exhausted"],
    ["beta", "paused"],
  ]);
  await expect.element(banner.getByText("reset due")).toBeVisible();

  await userEvent.click(banner.getByRole("button", { name: "Reset alpha" }));
  await userEvent.click(banner.getByRole("button", { name: "Pause alpha" }));
  await userEvent.click(banner.getByRole("button", { name: "Resume beta" }));
  expect(onCommand.mock.calls).toEqual([
    ["alpha", "reset"],
    ["alpha", "pause"],
    ["beta", "resume"],
  ]);
  await expect.element(banner.getByRole("button", { name: "Pause beta" })).not.toBeInTheDocument();

  await screen.rerender(
    <FleetBanner providers={[provider("gamma", "healthy")]} busy={false} onCommand={onCommand} />,
  );
  await expect.element(banner).not.toBeInTheDocument();
});

it("shows a founder override whole and answers it in one click", async () => {
  const onResolve = vi.fn();
  await using screen = await render(
    <FounderOverrideCard
      override={{
        id: "override-1",
        reason: "Ship the fix past a red queue.",
        actions: [
          { action: "evict_main", task_id: "raised", force: true },
          { action: "set_priority", task_id: "raised", priority: "p0" },
        ],
        status: "pending",
      }}
      busy={false}
      onResolve={onResolve}
    />,
  );

  await expect.element(screen.getByText("Ship the fix past a red queue.")).toBeVisible();
  // Approval runs these exactly, so each is shown field by field.
  expect(
    [...screen.container.querySelectorAll("[data-override-mutation]")].map(
      (row) => row.textContent,
    ),
  ).toEqual(["1evict_maintask_idraisedforcetrue", "2set_prioritytask_idraisedpriorityp0"]);

  await userEvent.click(screen.getByRole("button", { name: "Approve" }));
  await userEvent.click(screen.getByRole("button", { name: "Reject" }));
  expect(onResolve.mock.calls).toEqual([
    ["override-1", "approve"],
    ["override-1", "reject"],
  ]);
});

it("wakes a sleeper and flags a task that keeps taking turns", async () => {
  const { submit, commands: graphCommands } = commands();
  const sleeper = task("sleeper", {
    title: "Watch the rollout",
    state: "sleeping",
    sleepUntil: "2026-12-14T18:30:00Z",
    turnsTotal: 12,
    turnsWarning: true,
  });
  await using screen = await render(
    <div className="flex items-center gap-2">
      <RunStateBadge task={sleeper} />
      <TurnsBadge task={sleeper} />
      <WakeButton node={sleeper} commands={graphCommands} />
    </div>,
  );

  const state = screen.container.querySelector("[data-run-state]")!;
  expect(state.getAttribute("data-run-state")).toBe("sleeping");
  expect(state.querySelector("time")?.getAttribute("datetime")).toBe("2026-12-14T18:30:00Z");
  // The warning is a mark on the task. Waking it is still one click away.
  expect(screen.container.querySelector("[data-turns-alert]")?.textContent).toContain("12 turns");
  await userEvent.click(screen.getByRole("button", { name: "Wake Watch the rollout" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    action: "wake_task",
    taskId: "sleeper",
  });
});

it("hands a task to a person from the Auto and Human toggle", async () => {
  const { submit, commands: graphCommands } = commands();
  await using screen = await render(
    <div className="flex items-center gap-2">
      <AutonomyToggle node={task("t1", { autonomy: "auto" })} commands={graphCommands} />
      <FactoryMeta node={raised} />
    </div>,
  );

  await expect
    .element(screen.getByRole("button", { name: /^Auto/ }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.click(screen.getByRole("button", { name: /^Human/ }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    taskId: "t1",
    expectedRevision: 7,
    action: "set_autonomy",
    autonomy: "human",
  });
  await expect.element(screen.getByText("Repair lane")).toBeVisible();
  await expect.element(screen.getByText("Attempt 3")).toBeVisible();
  await expect.element(screen.getByText("Evicted from queue")).toBeVisible();
});

it("lights the Factory strip red for unlaunchable work and opens its health", async () => {
  const data = graph([raised], health);
  const index = graphIndex(data);
  const onPick = vi.fn();
  const onEscalated = vi.fn();
  await using screen = await render(
    <div className="@container/bar w-[1100px] p-4">
      <FactoryStrip
        stats={factoryStats(data, index)}
        index={index}
        onPick={onPick}
        onEscalated={onEscalated}
      />
    </div>,
  );

  const strip = screen.getByRole("button", {
    name: "Factory health. Auto: 3 running, 5 queued, 1 escalated, 2 unlaunchable",
  });
  await expect.element(strip).toHaveAttribute("data-factory-strip", "critical");
  // The owner filter beside the strip already counts escalations, so the strip leaves them to its panel.
  expect(strip.element().textContent).toBe("Auto3 running·5 queued·2 unlaunchable");
  await userEvent.click(strip);

  const repair = page.getByRole("meter", { name: "Repair lane in use" });
  await expect.element(repair).toHaveAttribute("aria-valuenow", "2");
  await expect.element(repair).toHaveAttribute("aria-valuemax", "2");
  // Repair leads whatever order the Factory reported its lanes in.
  expect(
    page
      .getByRole("meter")
      .elements()
      .map((meter) => meter.getAttribute("aria-label")),
  ).toEqual(["Repair lane in use", "Product lane in use"]);
  const panel = page.getByRole("dialog", { name: "Factory health" });
  await expect.element(panel.getByText("2 unlaunchable")).toBeVisible();
  await expect.element(panel.getByText("Repeated failures")).toBeVisible();

  await userEvent.click(panel.getByRole("button", { name: "Fix flaky deploy test" }));
  expect(onPick).toHaveBeenCalledExactlyOnceWith("raised");

  // The escalated count is the way from the panel to the escalated tasks.
  await userEvent.click(strip);
  await userEvent.click(panel.getByRole("button", { name: "Show 1 escalated task" }));
  expect(onEscalated).toHaveBeenCalledOnce();
  await expect.element(panel).not.toBeInTheDocument();
});

it("leaves unlaunchable off the strip while only Check-In can be counted", async () => {
  const data = graph([task("robot", { mode: "ship", threadStatus: "running" })]);
  const index = graphIndex(data);
  await using screen = await render(
    <div className="@container/bar w-[1100px] p-4">
      <FactoryStrip stats={factoryStats(data, index)} index={index} onPick={vi.fn()} />
    </div>,
  );

  await expect
    .element(
      screen.getByRole("button", {
        name: "Factory health. Auto: 1 running, 0 queued, 0 escalated",
      }),
    )
    .toHaveAttribute("data-factory-strip", "ok");
});

it("opens live turns and inspects shipping without resuming a past chat", async () => {
  const { commands: api, submit } = commands();
  const pick = vi.fn();
  const onOpenChat = vi.fn();
  const shipping = task("release", {
    state: "waiting_release",
    autonomy: "auto",
    turns: [turn(1, "execute", { ending: "ship" })],
    waitFor: { target: "prod_live", afterWaitItems: ["Verify rollout"] },
  });
  const data = graph([
    shipping,
    { ...raised, turns: [turn(1, "plan"), turn(2, "execute", { ending: "needs_human" })] },
  ]);
  const index = graphIndex(data);
  const filter = {
    allOwners: false,
    coreOnly: false,
    includeParked: true,
    domainScope: "factory",
  } as const;
  const flow = buildFlow(data, index, filter, Date.parse(stamp));
  await using screen = await render(
    <>
      <FactoryList
        flow={flow}
        selected={null}
        now={stamp}
        commands={api}
        pick={pick}
        onOpenChat={onOpenChat}
        roster={{ size: 1, filled: 0, emptySlots: 1, keys: new Set(), offKeys: new Set() }}
        toggleLineup={vi.fn()}
        reset={vi.fn()}
        filter={filter}
      />
      <TurnStatusView
        node={shipping}
        commands={api}
        locked={false}
        blockers={[]}
        index={index}
        onPick={pick}
      />
    </>,
  );
  await userEvent.click(screen.getByRole("button", { name: "release", exact: true }));
  expect(pick).toHaveBeenCalledExactlyOnceWith("release");
  expect(onOpenChat).not.toHaveBeenCalled();
  await expect.element(screen.getByText("Verify rollout")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Turns for release" }));
  await userEvent.click(screen.getByRole("button", { name: /^Turn #1 execute/ }));
  expect(onOpenChat).toHaveBeenCalledExactlyOnceWith({ environmentId, threadId: "thread-1" });
  await userEvent.click(screen.getByRole("button", { name: raised.title, exact: true }));
  expect(onOpenChat).toHaveBeenLastCalledWith({ environmentId, threadId: "thread-2" });
  expect(submit).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Evict + follow-up turn" }));
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Follow-up message" }),
    "Retry after reproducing.",
  );
  await userEvent.click(screen.getByRole("button", { name: "Evict from MQ + start turn" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    action: "intervene_task",
    environmentId,
    taskId: "release",
    interveneAction: "evict_mq",
    reason: "A fix is needed before release.",
    brief: "Retry after reproducing.",
  });
});

it("separates Needs You, My Crafts and active work and filters by owner", async () => {
  const data = graph(
    [
      raised,
      task("mine", { title: "Decide the pricing page", autonomy: "human", lane: "product" }),
      task("robot", {
        title: "Bump the runner image",
        autonomy: "auto",
        lane: "repair",
        threadStatus: "running",
      }),
    ],
    health,
  );
  const index = graphIndex(data);
  const change = vi.fn<(next: AstraFilter) => void>();
  const filter: AstraFilter = {
    allOwners: false,
    coreOnly: false,
    includeParked: true,
    domainScope: "factory",
  };
  const flow = buildFlow(data, index, filter, Date.parse(stamp));
  await using screen = await render(
    <div className="flex h-[720px] w-[1300px] flex-col">
      <FilterBar flow={flow} filter={filter} change={change} />
      <FactoryList
        flow={flow}
        selected={null}
        pick={vi.fn()}
        commands={commands().commands}
        now={stamp}
        onOpenChat={vi.fn()}
        roster={{ size: 4, filled: 0, emptySlots: 4, keys: new Set(), offKeys: new Set() }}
        toggleLineup={vi.fn()}
        reset={vi.fn()}
        filter={filter}
      />
    </div>,
  );

  const needsYou = screen.getByRole("group", { name: /^Needs You/ });
  const running = screen.getByRole("group", { name: /^Active & Shipping/ });
  const crafts = screen.getByRole("group", { name: "My Crafts" });
  expect(
    needsYou
      .getByRole("article")
      .elements()
      .map((card) => card.getAttribute("data-task-card")),
  ).toEqual(["raised"]);
  await expect.element(needsYou.getByText("Tests fail on main. Retry or hand over?")).toBeVisible();
  expect(
    running
      .getByRole("article")
      .elements()
      .map((card) => card.getAttribute("data-task-owner")),
  ).toEqual(["auto"]);
  // An autonomous task takes no lineup seat once the Factory launches it.
  await expect.element(running.getByRole("button", { name: /lineup/i })).not.toBeInTheDocument();
  await expect
    .element(crafts.getByRole("button", { name: "Add Decide the pricing page to the lineup" }))
    .toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: /^Escalated\s*1$/ }));
  expect(change).toHaveBeenLastCalledWith({ ...filter, owner: "escalated" });
  await userEvent.click(screen.getByRole("button", { name: /^Repair\s*2$/ }));
  expect(change).toHaveBeenLastCalledWith({ ...filter, lane: "repair" });
});

it("restores section choices across remounts, reveals search matches and reopens Done tasks in Lineup", async () => {
  const key = "t3.factory.sectionOpen.v1";
  localStorage.removeItem(key);
  using _cleanup = { [Symbol.dispose]: () => localStorage.removeItem(key) };
  const { commands: api, submit } = commands();
  const pick = vi.fn();
  const data = graph([raised, task("finished", { state: "done", status: "done", doneAt: stamp })]);
  const index = graphIndex(data);
  const list = (query?: string) => {
    const filter: AstraFilter = {
      allOwners: false,
      coreOnly: false,
      includeParked: true,
      domainScope: "factory",
      ...(query ? { query } : {}),
    };
    return (
      <FactoryList
        flow={buildFlow(data, index, filter, Date.parse(stamp))}
        filter={filter}
        selected={null}
        commands={api}
        now={stamp}
        pick={pick}
        onOpenChat={vi.fn()}
        roster={{ size: 2, filled: 0, emptySlots: 2, keys: new Set(), offKeys: new Set() }}
        reset={vi.fn()}
        toggleLineup={vi.fn()}
      />
    );
  };
  await using screen = await render(list());
  const needs = () => screen.getByRole("button", { name: /^Needs You/ });
  const done = () => screen.getByRole("button", { name: /^Done/ });
  await expect.element(done()).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(needs());
  await userEvent.click(done());
  await screen.rerender(<div />);
  await screen.rerender(list(raised.title));
  await expect.element(needs()).toHaveAttribute("aria-expanded", "true");
  await screen.rerender(list());
  await expect.element(needs()).toHaveAttribute("aria-expanded", "false");
  await expect.element(done()).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(screen.getByRole("button", { name: "New turn + Lineup" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Continue from last turn's chat" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    action: "reopen_in_lineup",
    environmentId,
    taskId: "finished",
    reuse_thread: true,
  });
  expect(pick).toHaveBeenCalledExactlyOnceWith("finished");
  await userEvent.click(screen.getByRole("button", { name: "New turn + Lineup" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Start new turn in new chat" }));
  expect(submit).toHaveBeenLastCalledWith({
    action: "reopen_in_lineup",
    environmentId,
    taskId: "finished",
    reuse_thread: false,
  });
});

it("lets Reopen turn choose whether to reuse the previous chat", async () => {
  const { commands: api, submit } = commands();
  const node = task("finished", { state: "done", status: "done", doneAt: stamp });
  await using screen = await render(<ReopenTurn node={node} commands={api} />);
  await userEvent.click(screen.getByRole("button", { name: "Reopen turn" }).first());
  const popup = page.getByRole("dialog", { name: "Reopen turn" });
  await userEvent.click(popup.getByRole("radio", { name: "Start new turn in new chat" }));
  await userEvent.click(popup.getByRole("button", { name: "Reopen turn", exact: true }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    action: "intervene_task",
    environmentId,
    taskId: "finished",
    interveneAction: "reopen_turn",
    reason: "Reopened from the task inspector",
    reuse_thread: false,
  });
  await userEvent.click(screen.getByRole("button", { name: "Reopen turn" }).first());
  expect(popup.getByRole("radio", { name: "Continue from last turn's chat" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await userEvent.click(popup.getByRole("button", { name: "Reopen turn", exact: true }));
  expect(submit).toHaveBeenLastCalledWith({
    action: "intervene_task",
    environmentId,
    taskId: "finished",
    interveneAction: "reopen_turn",
    reason: "Reopened from the task inspector",
    reuse_thread: true,
  });
});

it("makes the main revert explicit and forwards the custom repair instructions", async () => {
  const { commands: api, submit } = commands();
  const node = task("released", {
    state: "done",
    doneOutcome: "merged",
    mergedSha: "a".repeat(40),
  });
  await using screen = await render(
    <TurnStatusView
      node={node}
      commands={api}
      locked={false}
      blockers={[]}
      index={graphIndex(graph([node]))}
      onPick={vi.fn()}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Evict + follow-up turn" }));
  await userEvent.fill(screen.getByRole("textbox", { name: "Reason" }), "Regression");
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Follow-up message" }),
    "Add a regression test.",
  );
  expect(submit).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Revert from main + start turn" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    action: "intervene_task",
    environmentId,
    taskId: "released",
    interveneAction: "evict_main",
    reason: "Regression",
    brief: "Add a regression test.",
  });
});
