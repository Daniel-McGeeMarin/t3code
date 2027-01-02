// oxlint-disable t3code/no-mock-soup-in-tests -- Native Factory detail flow is exercised with the existing DOM test harness.
import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Slot, addToLineup, graph, navigate, openLink, openThread, servers, sheetSubmit, shells } =
  vi.hoisted(() => ({
    Slot: ({
      children,
      onPress,
      disabled,
      accessibilityLabel,
    }: {
      children?: ReactNode;
      onPress?: () => void;
      disabled?: boolean;
      accessibilityLabel?: string;
    }) =>
      onPress ? (
        <button aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
          {children}
        </button>
      ) : (
        <div>{children}</div>
      ),
    addToLineup: vi.fn(),
    graph: { current: null as object | null },
    navigate: vi.fn(),
    openLink: vi.fn(async () => true),
    openThread: vi.fn(),
    servers: { current: [] as readonly object[] },
    sheetSubmit: vi.fn(async () => true),
    shells: { current: [] as readonly object[] },
  }));

vi.mock("react-native", () => ({
  Pressable: Slot,
  ScrollView: Slot,
  View: Slot,
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate }) }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, className: _, ...props }: { children?: ReactNode; className?: string }) => (
    <span {...props}>{children}</span>
  ),
  AppTextInput: ({
    value,
    onChangeText,
    accessibilityLabel,
  }: {
    value: string;
    onChangeText: (text: string) => void;
    accessibilityLabel: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    loading,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    loading?: boolean;
    onPress?: () => void;
  }) => (
    <button disabled={disabled || loading} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: (props: {
    options: readonly { value: string; label: string }[];
    selected: string;
    onSelect: (value: string) => void;
  }) =>
    props.options.map(({ value, label }) => (
      <button
        key={value}
        aria-pressed={value === props.selected}
        onClick={() => props.onSelect(value)}
      >
        {label}
      </button>
    )),
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenWebLink: openLink }));
vi.mock("../../state/threadPrefetch", () => ({
  cancelThreadIntentPrefetch: vi.fn(),
  prefetchThread: vi.fn(),
  scheduleThreadIntentPrefetch: vi.fn(),
  warmFactoryTask: vi.fn(),
  warmWarRoom: vi.fn(),
}));
vi.mock("../../state/focus", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    focusEnvironment: {
      servers: Atom.make(() => servers.current),
      getTask: () => "task",
      graph: () => "graph",
    },
    defaultGraphEnvironmentAtom: Atom.make(null),
  };
});
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: string | null) => ({
    data: query === "graph" ? graph.current : null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("../../state/threads", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const agents = Atom.make(() => shells.current);
  return { environmentThreadShells: { descendantSubagentsAtom: () => agents } };
});
vi.mock("./useFactoryAction", () => ({
  useFactoryAction: () => ({ readOnly: false, busy: false, submit: sheetSubmit }),
}));
vi.mock("./useFactoryManager", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return { factoryTasksAtom: Atom.make({ byId: new Map(), byThread: new Map() }) };
});
vi.mock("./useFactoryRoster", () => ({
  useFactoryLineup: () => ({
    roster: { keys: new Set(), size: 4, filled: 1, emptySlots: 3 },
    add: addToLineup,
    remove: vi.fn(),
  }),
}));
vi.mock("./TaskMarkdown", () => ({ TaskMarkdown: ({ text }: { text: string }) => text }));
vi.mock("./useOpenLinkedThread", () => ({ useOpenLinkedThread: () => openThread }));
vi.mock("./use-visible-second-clock", () => ({
  useVisibleSecondClock: () => Date.parse("2026-12-20T12:14:00.000Z"),
}));

import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryRun } from "./factoryRun";
import { FactoryChatNotice } from "./FactoryChatNotice";
import { FactoryTaskDetails, FactoryTaskSheet } from "./FactoryTurns";

type Details = ComponentProps<typeof FactoryTaskDetails>;

function renderDetails(submit: Details["submit"], patch: object = {}, chat?: string) {
  const task = {
    id: "done-task",
    state: "done",
    activeAgent: null,
    turns: [],
    waitFor: null,
    waitOnTasks: null,
    inactiveReason: null,
    ...patch,
  } as unknown as Details["task"];
  const container = document.createElement("div");
  const root = createRoot(container);
  const onOpen = vi.fn();
  act(() =>
    root.render(
      <FactoryTaskDetails
        task={task}
        environmentId={"environment" as Details["environmentId"]}
        readOnly={false}
        busy={false}
        submit={submit}
        onOpen={onOpen}
        chat={
          chat
            ? {
                environmentId: "environment" as Details["environmentId"],
                threadId: ThreadId.make(chat),
              }
            : undefined
        }
      />,
    ),
  );
  return { container, root, onOpen };
}

function button(container: HTMLElement, label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === label,
  )!;
}

it("offers both chat choices when reopening a done Factory task", async () => {
  const submit = vi.fn(async () => true) as Details["submit"];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { container, root } = renderDetails(submit);
  try {
    await act(() => button(container, "New turn + Lineup").click());
    expect(button(container, "Continue from last turn's chat")).toBeTruthy();
    expect(button(container, "Start new turn in new chat")).toBeTruthy();

    await act(async () => button(container, "Continue from last turn's chat").click());
    expect(submit).toHaveBeenCalledWith({
      action: "reopen_in_lineup",
      environmentId: "environment",
      taskId: "done-task",
      reuse_thread: true,
    });
    expect(button(container, "New turn + Lineup")).toBeTruthy();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("can start a done Factory task in a new chat or cancel", async () => {
  const submit = vi.fn(async () => true) as Details["submit"];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { container, root } = renderDetails(submit);
  try {
    await act(() => button(container, "New turn + Lineup").click());
    await act(() => button(container, "Cancel").click());
    expect(button(container, "New turn + Lineup")).toBeTruthy();

    await act(() => button(container, "New turn + Lineup").click());
    await act(async () => button(container, "Start new turn in new chat").click());
    expect(submit).toHaveBeenCalledWith({
      action: "reopen_in_lineup",
      environmentId: "environment",
      taskId: "done-task",
      reuse_thread: false,
    });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("shows the pipeline, pause reason and pull request for a paused release", async () => {
  const pullRequest = "https://github.com/acme/app/pull/123";
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { container, root } = renderDetails(vi.fn(async () => true) as Details["submit"], {
    id: "shipping-task",
    state: "waiting_release",
    delivery: {
      phase: "release_paused",
      prNumber: 123,
      prUrl: pullRequest,
      stageEnteredAt: "2026-12-20T12:00:00.000Z",
      releasePauseReason: "Prod canary error rate is above the threshold.",
      failedChecks: [{ name: "canary / prod", conclusion: "timed_out" }],
    },
  });
  try {
    const text = container.textContent ?? "";
    expect(text).toMatch(/Review.*CI \/ MQ.*Merged.*Dev live.*Prod live/);
    expect(text).toContain("In stage14m");
    expect(text).toContain("Release paused");
    expect(text).toContain("Prod canary error rate is above the threshold.");
    expect(text).toContain("canary / prod");
    expect(text).toContain("timed out");

    await act(async () => button(container, "PR #123").click());
    expect(openLink).toHaveBeenCalledWith(pullRequest, "pull-request");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("resumes a wait a person may interrupt, and leaves an ordinary release alone", async () => {
  const submit = vi.fn(async () => true) as Details["submit"];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const wait = { id: "incident-1", state: "waiting_release" };
  const onTasks = renderDetails(submit, { ...wait, isEmergency: true, waitOnTasks: ["repair-1"] });
  const onDelivery = renderDetails(submit, { ...wait, isEmergency: true });
  const release = renderDetails(submit, wait);
  try {
    expect(onTasks.container.textContent).toContain("Waiting for all tasks to finish");
    expect(button(onDelivery.container, "Resume turn")).toBeTruthy();
    expect(button(release.container, "Resume turn")).toBeUndefined();
    await act(async () => button(onTasks.container, "Resume turn").click());
    expect(submit).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      action: "intervene_task",
      taskId: "incident-1",
      interveneAction: "reopen_turn",
      reason: "Resumed from mobile",
      reuse_thread: true,
    });
  } finally {
    for (const { root } of [onTasks, onDelivery, release]) act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("parks a waiting plan and says what a mess report broke", async () => {
  const submit = vi.fn(async () => true) as Details["submit"];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const plan = renderDetails(submit, {
    id: "plan-task",
    state: "waiting_human",
    pauseKind: "plan_approval",
    starterTurn: "plan",
    revision: 7,
  });
  const mess = renderDetails(submit, {
    id: "mess-task",
    state: "waiting_human",
    pauseKind: "mess_report",
    whatBroke: "The nightly export wrote empty files.",
    blastRadius: "Two scheduled runs",
  });
  try {
    await act(async () => button(plan.container, "Park plan").click());
    expect(submit).toHaveBeenCalledWith({
      environmentId: "environment",
      nodeId: "plan-task",
      action: "park",
      expectedRevision: 7,
    });
    expect(plan.container.textContent).not.toContain("Mess report");

    expect(mess.container.textContent).toContain("The nightly export wrote empty files.");
    expect(mess.container.textContent).toContain("Two scheduled runs");
    expect(button(mess.container, "Park plan")).toBeUndefined();
  } finally {
    act(() => plan.root.unmount());
    act(() => mess.root.unmount());
    vi.unstubAllGlobals();
  }
});

const turn = (id: string, turnSeq: number, patch: object) => ({
  id,
  taskId: "task-101",
  turnSeq,
  role: "plan",
  brief: null,
  threadId: `chat-${id}`,
  environmentId: null,
  threadBookmarkMsgId: null,
  reuseThread: false,
  state: "ended",
  ending: "handoff",
  triggeredBy: null,
  startedAt: "2026-12-20T12:00:00.000Z",
  endedAt: "2026-12-20T12:05:00.000Z",
  ...patch,
});

it("draws the turns, the live agent with its brief, its sub-agents and the pull request", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  shells.current = [
    {
      id: "chat-helper",
      title: "Check the retry path",
      status: "running",
      activityRunStatus: "running",
      forkedFrom: null,
      lineage: { parentThreadId: "chat-build", relationshipToParent: "subagent" },
      providerInstanceId: "claudeAgent",
      modelSelection: { model: "claude-opus-5-6" },
    },
  ];
  const submit = vi.fn(async () => true) as Details["submit"];
  const { container, root, onOpen } = renderDetails(submit, {
    id: "task-101",
    title: "Retry failed webhooks",
    state: "running",
    autonomy: "auto",
    prNumber: 41,
    prUrl: "https://github.com/acme/app/pull/41",
    turns: [
      turn("plan", 1, {}),
      turn("build", 2, {
        role: "execute",
        brief: "Add backoff to the webhook sender.",
        state: "active",
        ending: null,
        endedAt: null,
      }),
    ],
  });
  const node = (label: string) =>
    [...container.querySelectorAll("button")].find((candidate) =>
      candidate.getAttribute("aria-label")?.startsWith(label),
    )!;
  try {
    expect(container.textContent).toContain("Autonomous");
    expect(node("Open chat: Building").textContent).toMatch(
      /Live.*Turn 2.*14m.*Add backoff to the webhook sender\./,
    );
    await act(async () => node("Open chat: Plan").click());
    expect(onOpen).toHaveBeenLastCalledWith({
      environmentId: "environment",
      threadId: "chat-plan",
    });
    expect(node("Open chat: Check the retry path").textContent).toContain("Opus 5.6");
    await act(async () => node("Open chat: Check the retry path").click());
    expect(onOpen).toHaveBeenLastCalledWith({
      environmentId: "environment",
      threadId: "chat-helper",
    });
    await act(async () => node("Open Opened for review, PR #41").click());
    expect(openLink).toHaveBeenLastCalledWith(
      "https://github.com/acme/app/pull/41",
      "pull-request",
    );

    await act(async () => button(container, "Auto").click());
    expect(submit).not.toHaveBeenCalled();
    await act(async () => button(container, "Human").click());
    expect(submit).toHaveBeenCalledWith({
      environmentId: "environment",
      taskId: "task-101",
      action: "set_autonomy",
      autonomy: "human",
    });
  } finally {
    act(() => root.unmount());
    shells.current = [];
    vi.unstubAllGlobals();
  }
});

it("folds reviews behind a toggle in the graph and the turn log", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const turns = [
    turn("build", 1, { role: "execute" }),
    turn("check", 2, { role: "review" }),
    turn("repair", 3, { role: "execute" }),
    turn("recheck", 4, { role: "review" }),
  ];
  const submit = vi.fn(async () => true) as Details["submit"];
  const { container, root, onOpen } = renderDetails(submit, { state: "sleeping", turns });
  const over = renderDetails(submit, { state: "sleeping", turns }, "chat-recheck");
  const onlyReview = renderDetails(submit, { state: "done", turns: [turns[1]!] });
  const chats = (within: HTMLElement) =>
    [...within.querySelectorAll("button")].filter((candidate) =>
      candidate.getAttribute("aria-label")?.startsWith("Open chat: Review"),
    );
  const toggles = (label: string) =>
    [...container.querySelectorAll("button")].filter(
      (candidate) => candidate.textContent === label,
    );
  try {
    expect(chats(container)).toHaveLength(0);
    await act(async () => button(container, "Turn log, 2").click());
    expect(container.textContent).toContain("Turn 3 · ");
    expect(container.textContent).not.toContain("Turn 4 · ");

    const [graphToggle, logToggle] = toggles("Show reviews (2)");
    await act(async () => graphToggle!.click());
    expect(chats(container)).toHaveLength(2);
    expect(container.textContent).not.toContain("Turn 4 · ");
    await act(async () => chats(container)[0]!.click());
    expect(onOpen).toHaveBeenLastCalledWith({
      environmentId: "environment",
      threadId: "chat-check",
    });
    await act(async () => logToggle!.click());
    expect(container.textContent).toContain("Turn 4 · ");
    await act(async () => toggles("Hide reviews")[0]!.click());
    expect(chats(container)).toHaveLength(0);

    // Over a review's own chat the graph has to show where that chat sits.
    expect(over.container.textContent).toContain("Hide reviews");
    expect(over.container.textContent).toContain("This chat");
    // Without work turns there is nothing to fold the reviews behind.
    expect(chats(onlyReview.container)).toHaveLength(1);
    expect(onlyReview.container.textContent).not.toContain("Show reviews");
  } finally {
    for (const rendered of [root, over.root, onlyReview.root]) act(() => rendered.unmount());
    vi.unstubAllGlobals();
  }
});

it("names the work chat of each turn, and tells a new chat from a revived one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const submit = vi.fn(async () => true) as Details["submit"];
  const moved = renderDetails(submit, {
    state: "running",
    turns: [
      turn("plan", 1, { threadId: "chat-a" }),
      turn("build", 2, { role: "execute", threadId: "chat-a" }),
      turn("check", 3, { role: "review" }),
      turn("fix", 4, { role: "repair", threadId: "chat-b" }),
      turn("refix", 5, { role: "repair", threadId: "chat-b" }),
      turn("rollout", 6, { role: "rollout", threadId: "chat-a", state: "active", ending: null }),
      turn("next", 7, { role: "execute", threadId: null, state: "queued", ending: null }),
    ],
  });
  const stayed = renderDetails(
    submit,
    {
      state: "sleeping",
      turns: [1, 2, 3].map((seq) =>
        turn(`t${seq}`, seq, { threadId: "chat-a", threadBookmarkMsgId: `message-${seq}` }),
      ),
    },
    "chat-a",
  );
  const text = (within: HTMLElement) => within.textContent ?? "";
  try {
    // The fold hides Turns 1 and 2, so the first turn left names its chat and the numbers hold.
    expect(text(moved.container)).toMatch(
      /2 earlier turns.*Chat 2New chatFixTurn 4 · Chat 2 · .*FixTurn 5 · Chat 2 · .*Chat 1Revived.*Turn 6 · Chat 1.*No chat yetBuildTurn 7 · Up next/,
    );
    expect(text(moved.container).match(/New chat/g)).toHaveLength(1);
    await act(async () => button(moved.container, "2 earlier turns").click());
    expect(text(moved.container)).toMatch(
      /Show fewerChat 1PlanTurn 1 · Chat 1 · Handed offBuildTurn 2 · Chat 1 · Handed offChat 2New chatFix/,
    );

    await act(async () => button(moved.container, "Turn log, 6").click());
    expect(text(moved.container)).toMatch(
      /Turn 7 · BuildNo chat yet.*Turn 6 · RolloutChat 1Revived.*Turn 5 · FixChat 2(?!New chat).*Turn 4 · FixChat 2New chat.*Turn 2 · BuildChat 1(?!Revived).*Turn 1 · PlanChat 1/,
    );

    // Turns that share one chat sit under one header, and the chat on screen keeps its number.
    expect(text(stayed.container)).toMatch(
      /Chat 1PlanTurn 1 · Chat 1 · Handed offPlanTurn 2 · Chat 1 · Handed offPlanThis chatHanded offTurn 3 · Chat 1/,
    );
    expect(text(stayed.container)).not.toMatch(/New chat|Revived/);

    // Opening an earlier turn of the same chat keeps that turn marked, not the chat's last one.
    await act(async () =>
      [...stayed.container.querySelectorAll("button")]
        .find((candidate) => candidate.getAttribute("aria-label")?.includes("Turn 1,"))!
        .click(),
    );
    expect(text(stayed.container)).toMatch(/PlanTurn 1 · This chatPlanTurn 2/);
  } finally {
    for (const { root } of [moved, stayed]) act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("leads a review or an earlier turn's chat to the latest work, and stays quiet there", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const environmentId = "environment" as Details["environmentId"];
  const task = {
    id: "task-101",
    title: "Retry failed webhooks",
    state: "sleeping",
    turns: [
      turn("plan", 1, {}),
      turn("build", 2, { role: "execute" }),
      turn("check", 3, { role: "review" }),
    ],
  };
  servers.current = [
    {
      environmentId,
      status: "live",
      board: {
        environmentId,
        board: {
          running: [],
          waitingRelease: [],
          sleeping: [task],
          needsYou: [],
          ready: [],
          emergencies: [],
          turnsWarnings: [],
        },
      },
    },
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  const show = (threadId: string) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={AtomRegistry.make()}>
          <FactoryChatNotice environmentId={environmentId} threadId={ThreadId.make(threadId)} />
        </RegistryContext.Provider>,
      ),
    );
  try {
    await show("chat-check");
    expect(container.textContent).toContain("Viewing a read-only review thread");
    expect(container.textContent).toContain("Turn 3");
    await act(async () => button(container, "Latest work chat").click());
    expect(openThread).toHaveBeenLastCalledWith({ environmentId, threadId: "chat-build" });
    await show("chat-plan");
    expect(container.textContent).toContain("Viewing an earlier work thread");
    expect(container.textContent).toContain("Turn 1");
    await show("chat-build");
    expect(container.textContent).toBe("");
  } finally {
    act(() => root.unmount());
    servers.current = [];
    vi.unstubAllGlobals();
  }
});

it("answers a stop with the recommended choice first, and lets the answer be changed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const submit = vi.fn(async () => true) as Details["submit"];
  const { container, root } = renderDetails(submit, {
    id: "task-101",
    state: "waiting_human",
    autonomy: "auto",
    pauseKind: "mess_report",
    whatBroke: "The nightly export wrote empty files.",
    humanQuestion: "Roll back the export?",
    humanOptions: ["Keep it", "Roll back"],
    humanRecommended: "Roll back",
  });
  try {
    expect(container.textContent).toMatch(/Roll backRecommended.*Keep it/);
    await act(async () => button(container, "A: Roll back, recommended").click());
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "reply_task", taskId: "task-101" }),
    );
    expect(container.textContent).toContain("Sent: Roll back.");
    expect(button(container, "B: Keep it")).toBeUndefined();
    await act(async () => button(container, "Change answer").click());
    expect(button(container, "B: Keep it")).toBeTruthy();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the sheet open after a quick action, and leads a linked task into Factory", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const listed = (id: string, patch: object) => ({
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
    unlocksCount: 0,
    unlocksIds: [],
    blockedBy: [],
    parentId: null,
    proposedPrereqs: [],
    revision: 3,
    ...patch,
  });
  graph.current = {
    environmentId: "environment",
    primaryOwner: "sam",
    sources: { checkin: { status: "fresh" } },
    nodes: [
      listed("task-101", { state: "running", unlocksIds: ["task-102"] }),
      listed("task-102", { title: "Announce the webhook change", blockedBy: ["task-101"] }),
    ],
    completedNodes: [],
    edges: [{ from: "task-101", to: "task-102", kind: "blocks" }],
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  const onClose = vi.fn();
  act(() =>
    root.render(
      <FactoryTaskSheet
        task={
          { id: "task-101", title: "Retry failed webhooks", state: "running", turns: [] } as never
        }
        environmentId={"environment" as Details["environmentId"]}
        onClose={onClose}
      />,
    ),
  );
  try {
    await act(async () => button(container, "Add to lineup").click());
    expect(addToLineup).toHaveBeenCalledWith("node:task-101");
    await act(async () => button(container, "Mark done").click());
    expect(sheetSubmit).toHaveBeenCalledWith({
      environmentId: "environment",
      nodeId: "task-101",
      action: "done",
      expectedRevision: 3,
    });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((candidate) => candidate.textContent?.startsWith("Announce the webhook change"))!
        .click(),
    );
    expect(onClose).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith("TaskGraph", {
      environmentId: "environment",
      nodeId: "task-102",
      explicit: true,
    });
  } finally {
    act(() => root.unmount());
    graph.current = null;
    vi.unstubAllGlobals();
  }
});

it("leads a fix's sheet to the outage it belongs to and the chat running it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const chat = (taskId: string, threadId: string) => ({ taskId, threadId, title: taskId });
  const fix = { ...chat("fix", "thread-fix"), active: true, stage: "deploying", audit: null };
  servers.current = [
    {
      environmentId: "environment",
      status: "live",
      board: {
        incidentFeed: {
          serverTime: "2026-12-20T12:14:00.000Z",
          incidents: [
            {
              id: "outage",
              title: "Production incident: Runner pool stalled",
              status: "stalled",
              startedAt: "2026-12-20T12:00:00.000Z",
              recoveredAt: null,
              downtimeSeconds: 0,
              alarmState: "none",
              alertCount: 1,
              affectedCustomers: [{ customer: "Org Alpha", status: "stalled", alertCount: 1 }],
              coordination: {
                commander: chat("outage", "thread-lead"),
                supporting: [],
                fixes: [fix],
                activeFixTaskId: "fix",
              },
            },
          ],
        },
      },
    },
  ];
  const environmentId = "environment" as Details["environmentId"];
  const task: FactoryRun = { id: "fix", title: "Restart it", state: "running", turns: [] };
  const container = document.createElement("div");
  const root = createRoot(container);
  const onClose = vi.fn();
  const onOpen = vi.fn();
  act(() =>
    root.render(
      <RegistryContext.Provider value={AtomRegistry.make()}>
        <FactoryTaskSheet
          task={task}
          environmentId={environmentId}
          chat={{ environmentId, threadId: ThreadId.make("thread-fix") }}
          onClose={onClose}
          onOpen={onOpen}
        />
      </RegistryContext.Provider>,
    ),
  );
  try {
    expect(container.textContent).toContain("Hotfixing");
    expect(container.textContent).toContain("Org Alpha");
    expect(container.textContent).toContain("Active Fix");
    expect(container.textContent).not.toContain("Production incident");
    expect(
      [...container.querySelectorAll("button")].some(({ textContent }) =>
        textContent?.includes("Active Fix"),
      ),
    ).toBe(false);
    await act(async () => button(container, "Lead Chat").click());
    expect(onOpen).toHaveBeenCalledWith({ environmentId, threadId: "thread-lead" });
    await act(async () => button(container, "War Room").click());
    expect(navigate).toHaveBeenLastCalledWith("CustomerWatch", { incidentId: "outage" });
    expect(onClose).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    servers.current = [];
    vi.unstubAllGlobals();
  }
});
