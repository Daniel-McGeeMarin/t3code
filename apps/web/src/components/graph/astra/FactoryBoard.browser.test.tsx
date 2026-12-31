import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useThreadMessageJump } from "../../../lib/threadMessageJump";
import { currentTurnChat, TurnPillBar } from "../../watch/TurnPillBar";
import { graphIndex, type Task } from "@t3tools/client-runtime/state/task-graph";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryGraphAction,
  type FactoryGraphResponse,
  type FactoryHealth,
  type FactoryTaskSearchMatch,
  type FactoryTaskSnapshot,
  type FactoryTurn,
} from "@t3tools/contracts/factory";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { fakeTimers, render } from "../../../../test/render";
import { closeThreadFind, useThreadFindStore } from "../../chat/threadFindStore";
import { TaskAgentGraph } from "../AgentGraph";
import {
  GraphSearch,
  GraphSearchContext,
  hasTurnChat,
  openTurnChat,
  TaskPicker,
  type GraphCommands,
} from "../GraphControls";
import { FilterBar, TrashBin } from "./Controls";
import type { AstraGraphViewProps } from "./AstraGraphView";
import { factoryStats } from "./factory";
import { EmergencyPill } from "../../watch/FactoryHud";
import {
  AutonomyToggle,
  FactoryMeta,
  FactoryThreadStatus,
  NeedsYouCard,
  ReopenTurn,
  WakeButton,
} from "./FactoryControls";
import { FactoryStrip } from "./FactoryStrip";
import { FleetBanner } from "./FleetBanner";
import { openFactorySearchResult, useSearchCursor } from "./FactorySearchMatch";
import { buildFlow, domainFilter, type AstraFilter } from "./flow";
import { FounderOverrideCard } from "./FounderOverrides";
import { RunStateBadge, TurnProgressBar, TurnsBadge, TurnTimeline } from "./TaskRun";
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
    onAskManager: vi.fn(),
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

it.each(["ship", "needs_human"] as const)(
  "answers the live Factory question after %s",
  async (ending) => {
    const { submit, commands: graphCommands } = commands();
    const current = { ...raised, escalated: false, turns: [turn(1, "execute", { ending })] };
    await using screen = await render(
      <FactoryThreadStatus task={current} commands={graphCommands} />,
    );
    await expect.element(screen.getByText(raised.humanQuestion!)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Retry once.*Recommended/ }));
    expect(submit).toHaveBeenCalledWith({
      environmentId,
      action: "reply_task",
      taskId: "raised",
      message: "Retry once",
      options: ["Retry once"],
    });
    // The card says what was sent, and a person can still send something else.
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Sent: Retry once The agent picks it up from here.");
    await userEvent.click(screen.getByRole("button", { name: "Change answer" }));
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Reply to the agent" }),
      "Summarize the options",
    );
    await userEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(submit).toHaveBeenLastCalledWith({
      environmentId,
      action: "reply_task",
      taskId: "raised",
      message: "Summarize the options",
    });
  },
);

it("keeps a draft while folded and remembers the collapsed question per chat", async () => {
  const { submit, commands: graphCommands } = commands();
  const status = (scopeKey: string, current: Task | null = raised) => (
    <div className="w-72">
      <FactoryThreadStatus scopeKey={scopeKey} task={current} commands={graphCommands} />
    </div>
  );
  await using screen = await render(status("first"));
  const collapse = screen.getByRole("button", { name: /Collapse/ });
  const expand = screen.getByRole("button", { name: /Needs you.*Expand/ });
  const reply = screen.getByRole("textbox", { name: "Reply to the agent" });
  const helper = screen.getByText(/Answer here or in the chat/);
  await expect.element(collapse).toHaveAttribute("aria-expanded", "true");
  await expect.element(helper).toBeVisible();
  await userEvent.fill(reply, "Please check the logs");
  await userEvent.click(collapse);

  await expect.element(expand).toHaveAttribute("aria-expanded", "false");
  const preview = expand.getByText(raised.humanQuestion!);
  await expect.element(preview).toBeVisible();
  expect(preview.element().scrollWidth).toBeGreaterThan(preview.element().clientWidth);
  await expect.element(screen.getByRole("button", { name: "Park" })).not.toBeInTheDocument();
  await expect.element(reply).not.toBeInTheDocument();
  await expect.element(helper).not.toBeInTheDocument();
  await userEvent.click(preview);
  await expect.element(reply).toHaveValue("Please check the logs");
  await userEvent.click(screen.getByRole("button", { name: "Reply" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    action: "reply_task",
    taskId: raised.id,
    message: "Please check the logs",
  });
  await userEvent.click(screen.getByRole("button", { name: "Change answer" }));
  await expect.element(reply).toHaveValue("");

  await userEvent.fill(reply, "Only for this chat");
  await userEvent.click(collapse);
  await screen.rerender(status("unlinked", null));
  await screen.rerender(status("second"));
  await expect.element(reply).toHaveValue("");
  await screen.rerender(status("first"));
  await expect.element(expand).toBeVisible();
  await screen.rerender(status("first", { ...raised, humanQuestion: "Try again?" }));
  await expect.element(collapse).toBeVisible();
  await expect.element(screen.getByText("Try again?")).toBeVisible();
  await screen.rerender(status("first", { ...raised, state: "running" }));
  await expect.element(screen.getByRole("region", { name: "Needs you" })).not.toBeInTheDocument();
});

it("wraps a long recommended option in a narrow chat and submits the full answer", async () => {
  const { submit, commands: graphCommands } = commands();
  const option = "Retry the failed checks on revision 0123456789abcdef0123456789abcdef01234567";
  const current = { ...raised, humanOptions: [option, "Park"], humanRecommended: option };
  await using screen = await render(
    <div className="w-72">
      <FactoryThreadStatus task={current} commands={graphCommands} />
    </div>,
  );
  const card = screen.getByRole("region", { name: "Needs you" }).element();
  const wrapped = screen.getByRole("button", { name: /Retry the failed checks.*Recommended/ });
  const button = wrapped.element();
  const label = wrapped.getByText(option).element();
  expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
  const buttonRect = button.getBoundingClientRect();
  const singleLine = screen.getByRole("button", { name: "Park" }).element();
  expect(buttonRect.height).toBeGreaterThan(singleLine.getBoundingClientRect().height);
  expect(buttonRect.right).toBeLessThanOrEqual(card.getBoundingClientRect().right + 1);
  expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth + 1);
  await userEvent.click(wrapped);
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    action: "reply_task",
    taskId: raised.id,
    message: option,
    options: [option],
  });
});

it("keeps release follow-ups in chat without reopening the delivery", async () => {
  const { submit, commands: graphCommands } = commands();
  const task = snapshot({
    state: "waiting_release",
    isEmergency: false,
    deliveryStage: "awaiting_review",
    prUrl: "https://github.com/example/project/pull/1",
    turns: [turn(1, "execute", { ending: "ship" })],
  });
  await using screen = await render(<FactoryThreadStatus task={task} commands={graphCommands} />);
  await expect.element(screen.getByText("Awaiting review")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "View pull request" }))
    .toHaveAttribute("href", task.prUrl!);
  // Chat cannot start a leased turn during an ordinary release, so nothing here offers one.
  await expect.element(screen.getByText(/Q&A only; release stays active/)).toBeVisible();
  expect(screen.getByRole("button").elements()).toEqual([]);
  const status = (patch: Partial<typeof task>) => (
    <FactoryThreadStatus task={{ ...task, ...patch }} commands={graphCommands} />
  );
  await screen.rerender(status({ isEmergency: true }));
  await expect.element(screen.getByRole("button", { name: "Resume turn" })).toBeVisible();
  await expect.element(screen.getByText(/start a new leased emergency turn/)).toBeVisible();
  await screen.rerender(status({ waitOnTasks: ["repair-1"] }));
  await expect.element(screen.getByRole("button", { name: "Resume turn" })).toBeVisible();
  await expect.element(screen.getByText(/linked tasks keep running/)).toBeVisible();
  await expect.element(screen.getByText(/Q&A only/)).not.toBeInTheDocument();
  await screen.rerender(status({ state: "done" }));
  await expect.element(screen.getByRole("button", { name: "Start follow-up turn" })).toBeVisible();
  await expect.element(screen.getByText(/continue in a new Factory turn/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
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
  await userEvent.click(screen.getByRole("button", { name: "Change answer" }));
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

it("parks a waiting plan, and shows a mess report's damage with no way to park it", async () => {
  const { submit, commands: graphCommands } = commands();
  const plan = {
    ...raised,
    starterTurn: "plan",
    deliveryStage: null,
    humanOptions: [],
    pauseKind: "plan_approval",
  } as const;
  await using screen = await render(<NeedsYouCard node={plan} commands={graphCommands} />);
  const park = screen.getByRole("button", { name: "Park plan" });
  await userEvent.click(park);
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    nodeId: "raised",
    action: "park",
    expectedRevision: 7,
  });

  await screen.rerender(
    <NeedsYouCard
      node={{
        ...plan,
        pauseKind: "mess_report",
        whatBroke: "Writes fail",
        blastRadius: "One repo",
      }}
      commands={graphCommands}
    />,
  );
  await expect.element(screen.getByRole("heading", { name: /^Mess report/ })).toBeVisible();
  await expect.element(screen.getByText("Writes fail")).toBeVisible();
  await expect.element(screen.getByText("One repo")).toBeVisible();
  await expect.element(park).not.toBeInTheDocument();
  await screen.rerender(<NeedsYouCard node={plan} commands={commands(true).commands} />);
  await expect.element(park).not.toBeInTheDocument();
});

it("does not leak an unsent decision note when switching between waiting tasks", async () => {
  const { submit, commands: graphCommands } = commands();
  const second = {
    ...raised,
    id: "other-waiting",
    title: "Switch queue consumer",
  };
  await using screen = await render(<NeedsYouCard node={raised} commands={graphCommands} />);
  await userEvent.fill(screen.getByRole("textbox", { name: "Reply to the agent" }), "Only for A");

  await screen.rerender(<NeedsYouCard node={second} commands={graphCommands} />);
  await expect.element(screen.getByRole("textbox", { name: "Reply to the agent" })).toHaveValue("");
  await userEvent.click(screen.getByRole("button", { name: /Retry once.*Recommended/ }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    action: "reply_task",
    taskId: "other-waiting",
    message: "Retry once",
    options: ["Retry once"],
  });
});

it("keeps an emergency on the HUD until a person dismisses it, whatever the task says", async () => {
  const onOpen = vi.fn();
  const onDismiss = vi.fn(async () => true);
  const onOpenGraph = vi.fn();
  const onOpenWarRoom = vi.fn();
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
        hasChat
        onOpenWarRoom={onOpenWarRoom}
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
  await expect.element(screen.getByText("Active Fire")).toBeVisible();
  await expect.element(screen.getByText("Alarm ringing")).toBeVisible();
  expect(pill.querySelector("[data-run-state]")?.getAttribute("data-run-state")).toBe("done");
  await expect.element(screen.getByText("Build · turn 2")).toBeVisible();

  // The pill itself is the way to the chat. The War Room has its own button.
  await userEvent.click(
    screen.getByRole("button", { name: "Emergency: Checkout returns errors. Open lead chat" }),
  );
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onOpenWarRoom).not.toHaveBeenCalled();
  expect(onDismiss).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Open War Room", exact: true }));
  expect(onOpenWarRoom).toHaveBeenCalledOnce();
  expect(onOpen).toHaveBeenCalledOnce();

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
  // No turn has a chat yet, so the label says where the press goes instead.
  await expect
    .element(
      screen.getByRole("button", { name: "Emergency: Checkout returns errors. Open War Room" }),
    )
    .toBeVisible();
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

  await userEvent.click(screen.getByRole("button", { name: "Show reviews (1)" }));
  const rows = screen.getByRole("list").getByRole("button").elements();
  expect(rows.map((row) => row.textContent)).toEqual([
    "Plan · turn 1Handed off",
    "Building · turn 2Live",
    "ReviewTurn 3Up next",
  ]);
  // The turn of the open chat is marked, and a turn with no chat yet has nowhere to go.
  expect(rows.map((row) => row.getAttribute("aria-current"))).toEqual([null, "step", null]);
  await expect.element(screen.getByRole("button", { name: /^Review, turn 3/ })).toBeDisabled();

  await userEvent.click(screen.getByRole("button", { name: /^Plan, turn 1/ }));
  const ref = { environmentId: EnvironmentId.make("other"), threadId: ThreadId.make("thread-2") };
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(ref, "first");
  expect(useThreadMessageJump.getState().pending).toEqual({
    threadKey: scopedThreadKey(ref),
    messageId: "first",
  });
});

const reviewed = [
  turn(1, "execute", { ending: "ship" }),
  turn(2, "review", { ending: "repair" }),
  turn(3, "repair", { threadId: ThreadId.make("thread-1"), ending: "ship" }),
  turn(4, "review", { ending: "approve" }),
  turn(5, "rollout", { ending: "sleep" }),
];

it("folds reviews out of the turns until asked, and marks where a new chat starts", async () => {
  const timeline = (threadId: string) => (
    <TurnTimeline
      key={threadId}
      task={{ turns: reviewed }}
      environmentId={environmentId}
      current={{ environmentId, threadId: ThreadId.make(threadId) }}
      onOpen={vi.fn()}
    />
  );
  await using screen = await render(timeline("thread-5"));
  const seqs = () =>
    [...screen.container.querySelectorAll("[data-turn]")].map((row) =>
      row.getAttribute("data-turn"),
    );
  const chats = () =>
    [...screen.container.querySelectorAll("[data-turn-chat]")].map((row) => row.textContent.trim());
  const toggle = screen.getByRole("button", { name: "Show reviews (2)" });
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  expect(seqs()).toEqual(["1", "3", "5"]);
  // The repair went back to the first chat, so only the rollout starts another one.
  expect(chats()).toEqual(["Chat 1", "Chat 2 New chat"]);

  await userEvent.click(toggle);
  await expect
    .element(screen.getByRole("button", { name: "Hide reviews" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(seqs()).toEqual(["1", "2", "3", "4", "5"]);
  expect(chats()).toEqual(["Chat 1", "Chat 2 New chat"]);
  expect(
    [...screen.container.querySelectorAll('[data-turn-role="review"]')].map((badge) =>
      badge.closest("[data-turn]")?.getAttribute("data-turn"),
    ),
  ).toEqual(["2", "4"]);

  // In a review chat the list opens on the review being read.
  await screen.rerender(timeline("thread-2"));
  await expect
    .element(screen.getByRole("button", { name: /^Review, turn 2/ }))
    .toHaveAttribute("aria-current", "step");
});

it("folds reviews out of the agent graph until asked", async () => {
  await using screen = await render(
    <TaskAgentGraph
      dense
      task={task("reviewed", { state: "waiting_release", turns: reviewed.slice(0, 4) })}
      environmentId={environmentId}
      onOpenChat={vi.fn()}
    />,
  );
  const nodes = () =>
    [...screen.container.querySelectorAll('[data-agent-node="turn"]')].map((node) =>
      node.getAttribute("data-graph-node"),
    );
  const toggle = screen.getByRole("button", { name: "Show reviews (2)" });
  await expect.element(toggle).toBeVisible();
  expect(nodes()).toEqual(["turn:turn-1", "turn:turn-3"]);
  await userEvent.click(toggle);
  await expect.element(screen.getByRole("button", { name: "Hide reviews" })).toBeVisible();
  expect(nodes()).toEqual(["turn:turn-1", "turn:turn-2", "turn:turn-3", "turn:turn-4"]);
  expect(
    [...screen.container.querySelectorAll('[data-turn-role="review"]')].map((badge) =>
      badge.closest("[data-graph-node]")?.getAttribute("data-graph-node"),
    ),
  ).toEqual(["turn:turn-2", "turn:turn-4"]);
});

const inChat = (seq: number, chat: string, patch: Partial<FactoryTurn> = {}) =>
  turn(seq, "execute", { threadId: ThreadId.make(chat), ...patch });

it.each([
  {
    name: "one chat across turns",
    turns: [
      inChat(1, "a", { ending: "needs_human" }),
      inChat(2, "a", { state: "active", ending: null }),
    ],
    folded: ["Build · Turn 1 | Chat 1", "Building · Turn 2 | Chat 1"],
    withReviews: null,
    headers: ["Chat 1"],
  },
  {
    // The chat a turn continues, opens or comes back to is named even when the turns that explain it are folded.
    name: "a revived chat behind folded turns and a hidden review",
    turns: [
      inChat(1, "a"),
      inChat(2, "a"),
      inChat(3, "b"),
      turn(4, "review", { ending: "repair" }),
      inChat(5, "b"),
      inChat(6, "a"),
      inChat(7, "c", { state: "active", ending: null }),
      inChat(8, "c", { state: "queued", ending: null, threadId: null }),
    ],
    folded: [
      "Build · Turn 5 | Chat 2",
      "Build · Turn 6 | Chat 1 Revived",
      "Building · Turn 7 | Chat 3 New chat",
      "Build · Turn 8 | No chat yet",
    ],
    withReviews: [
      "Build · Turn 1 | Chat 1",
      "Build · Turn 2 | Chat 1",
      "Build · Turn 3 | Chat 2 New chat",
      "Review · Turn 4 | ",
      "Build · Turn 5 | Chat 2",
      "Build · Turn 6 | Chat 1 Revived",
      "Building · Turn 7 | Chat 3 New chat",
      "Build · Turn 8 | No chat yet",
    ],
    headers: ["Chat 1", "Chat 2 New chat", "Chat 1 Revived", "Chat 3 New chat", "No chat yet"],
  },
])("names every turn and its chat: $name", async ({ turns, folded, withReviews, headers }) => {
  const labels = (root: Element) =>
    [...root.querySelectorAll("[data-turn-chat]")].map((label) => label.textContent.trim());
  await using screen = await render(
    <div className="w-65">
      <TaskAgentGraph
        dense
        task={task("chats", { state: "running", turns })}
        environmentId={environmentId}
        onOpenChat={vi.fn()}
      />
      <TurnTimeline task={{ turns }} environmentId={environmentId} onOpen={vi.fn()} />
    </div>,
  );
  const graphRoot = screen.container.querySelector("[data-agent-graph]")!;
  const nodes = () =>
    [...graphRoot.querySelectorAll('[data-agent-node="turn"]')].map((node) => {
      const text = node.textContent;
      const name = /^(Building|Build|Review)/.exec(text)?.[0];
      return `${name} · ${/Turn \d/.exec(text)?.[0]} | ${labels(node).join()}`;
    });
  await expect.element(screen.getByRole("group", { name: "Agents on this task" })).toBeVisible();
  expect(nodes()).toEqual(folded);
  expect(labels(screen.container.querySelector("[data-turn-timeline]")!)).toEqual(headers);
  if (!withReviews) return;
  await userEvent.click(screen.getByRole("button", { name: /earlier turns/ }));
  await userEvent.click(screen.getByRole("button", { name: "Show reviews (1)" }).first());
  expect(nodes()).toEqual(withReviews);
  // In a narrow 240px sidebar, an expanded review's turn number never collides with "Changes requested".
  const wrapper = screen.container.firstElementChild as HTMLElement;
  wrapper.style.width = "240px";
  const graphReviewNode = graphRoot.querySelector<HTMLElement>('[data-graph-node="turn:turn-4"]')!;
  const graphReviewHeading = graphReviewNode.querySelector<HTMLElement>("button")!;
  const graphReviewMeta = graphReviewNode.querySelector<HTMLElement>("[data-node-meta]")!;
  expect(graphReviewHeading.getBoundingClientRect().right + 4).toBeLessThanOrEqual(
    graphReviewMeta.getBoundingClientRect().left,
  );
  expect(graphReviewMeta.getBoundingClientRect().right).toBeLessThanOrEqual(
    graphReviewNode.getBoundingClientRect().right + 1,
  );
  // In a narrow 256px turn popover, a review's turn number stays untruncated even beside "Changes requested".
  await userEvent.click(screen.getByRole("button", { name: "Show reviews (1)" }));
  const reviewRow = screen.container.querySelector<HTMLElement>(
    '[data-turn-timeline] [data-turn="4"]',
  )!;
  const reviewTurnNum = reviewRow.querySelector<HTMLElement>("[data-review-turn]")!;
  const reviewEnding = reviewRow.querySelector<HTMLElement>('[data-turn-ending="repair"]')!;
  expect(reviewTurnNum.textContent).toBe("Turn 4");
  expect(reviewTurnNum.scrollWidth).toBeLessThanOrEqual(reviewTurnNum.clientWidth);
  expect(reviewTurnNum.getBoundingClientRect().width).toBeGreaterThanOrEqual(30);
  expect(reviewEnding.getBoundingClientRect().right).toBeLessThanOrEqual(
    reviewRow.getBoundingClientRect().right + 1,
  );
});

it.each(["running", "sleeping", "waiting_release", "ready", "done", "parked"] as const)(
  "opens the latest work chat of a %s task, past its reviews",
  async (state) => {
    const { commands: api, submit } = commands();
    const onOpen = vi.fn();
    const ref = { environmentId, threadId: ThreadId.make("thread-1") };
    const node = task("reviewed", { state, turns: reviewed.slice(0, 4) });
    expect(currentTurnChat(node, environmentId)).toEqual(ref);
    expect(hasTurnChat(node, environmentId)).toBe(true);
    await openTurnChat(node, api, onOpen);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(ref);
    expect(submit).not.toHaveBeenCalled();
    expect(hasTurnChat(task("new", { state }), environmentId)).toBe(false);
  },
);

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
  await userEvent.click(screen.getByRole("button", { name: /Building · turn 2/ }));
  await userEvent.click(page.getByRole("button", { name: /^Plan, turn 1/ }));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(current, "plan");
  expect(useThreadMessageJump.getState().pending).toEqual({
    threadKey: scopedThreadKey(current),
    messageId: "plan",
  });
  await expect.element(screen.getByRole("button", { name: /Plan · turn 1/ })).toBeVisible();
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
  await expect.element(screen.getByRole("button", { name: /Fixing · turn 3/ })).toBeVisible();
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
  // The page already shows the counts, so the strip leaves them to its panel.
  expect(strip.element().textContent).toBe("Health");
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

it("opens live and shipping turns in their chat and inspects from the row's own button", async () => {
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
  expect(onOpenChat).toHaveBeenCalledExactlyOnceWith({ environmentId, threadId: "thread-1" });
  expect(pick).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Inspect release" }));
  expect(pick).toHaveBeenCalledExactlyOnceWith("release");
  await expect.element(screen.getByText("Verify rollout")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Turns for release" }));
  await userEvent.click(screen.getByRole("button", { name: /^Build, turn 1/ }));
  expect(onOpenChat).toHaveBeenCalledTimes(2);
  expect(onOpenChat).toHaveBeenLastCalledWith({ environmentId, threadId: "thread-1" });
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

it("separates decisions, owned and autonomous work and filters by owner", async () => {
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

  const needsYou = screen.getByRole("group", { name: /^Needs you/ });
  const running = screen.getByRole("group", { name: "Autonomous, live" });
  const crafts = screen.getByRole("group", { name: "Owned by you" });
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

  await userEvent.click(screen.getByRole("button", { name: /^Needs you\s*1$/ }));
  expect(change).toHaveBeenLastCalledWith({ ...filter, owner: "escalated" });
  await userEvent.click(screen.getByRole("button", { name: /^Repair\s*2$/ }));
  expect(change).toHaveBeenLastCalledWith({ ...filter, lane: "repair" });
});

it("folds healthy dependency waits into the queue and reveals them on click, selection and search", async () => {
  const blockedBy = ["phase-1"];
  const data = graph([
    { ...raised, blockedBy },
    task("mess", { state: "waiting_human", pauseKind: "mess_report", blockedBy }),
    task("mine", { state: "ready", autonomy: "human" }),
    task("phase-1", { state: "running", autonomy: "auto", lane: "product" }),
    task("queued", { state: "ready", autonomy: "auto" }),
    task("phase-2", { state: "ready", autonomy: "auto", lane: "product", blockedBy }),
    task("phase-3", { state: "ready", autonomy: "human", blockedBy: ["phase-2"] }),
  ]);
  const index = graphIndex(data);
  const list = (selected: string | null = null, next: Partial<AstraFilter> = {}) => {
    const filter = { ...board, ...next };
    return (
      <FactoryList
        flow={buildFlow(data, index, filter, Date.parse(stamp), undefined, {}, Date.parse(stamp))}
        filter={filter}
        selected={selected}
        commands={commands().commands}
        now={stamp}
        pick={vi.fn()}
        onOpenChat={vi.fn()}
        roster={seats}
        reset={vi.fn()}
        toggleLineup={vi.fn()}
      />
    );
  };
  await using screen = await render(list());
  const group = (name: string) =>
    cards(
      screen.container.querySelector<HTMLElement>(`[data-board-group="${name}"]`)!,
      "[data-task-card]",
    );
  const toggle = page
    .elementLocator(screen.container.querySelector('[data-board-group="auto"]')!)
    .getByRole("button", { name: /^Waiting on dependencies/ });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(toggle).toHaveTextContent("Waiting on dependencies1");
  expect(group("needs_you")).toEqual(["raised", "mess"]);
  expect(group("crafts")).toEqual(["mine"]);
  expect(group("active")).not.toContain("phase-2");
  expect(group("auto")).toEqual(["queued"]);
  await expect.element(screen.getByRole("button", { name: /^Autonomous, queued/ })).toBeVisible();

  await userEvent.click(toggle);
  expect(group("auto")).toEqual(["queued", "phase-2"]);
  // A person's own task waits under their work, not in the Factory's queue.
  expect(screen.container.querySelector('[data-waiting-toggle="crafts"]')).not.toBeNull();
  const badge = screen.container.querySelector(
    '[data-task-card="phase-2"] [data-dependency-wait="1"]',
  );
  expect(badge?.textContent).toBe("Waiting on 1");
  await userEvent.click(toggle);
  expect(group("auto")).toEqual(["queued"]);

  // Following a link opens the fold, and the person can still close it.
  await screen.rerender(list("phase-2"));
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.container.querySelector("[data-selected]")?.getAttribute("data-task-card")).toBe(
    "phase-2",
  );
  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");

  await screen.rerender(list(null, { lane: "product" }));
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  expect(group("auto")).toEqual(["phase-2"]);
  await screen.rerender(list(null, { query: "phase-2" }));
  await expect
    .element(screen.getByRole("group", { name: "Tasks" }).getByText("Waiting on 1"))
    .toBeVisible();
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
  const needs = () => screen.getByRole("button", { name: /^Needs you/ });
  const done = () => screen.getByRole("button", { name: /^Done/ });
  await expect.element(done()).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(needs());
  await userEvent.click(done());
  await screen.rerender(<div />);
  // A search lists by relevance. The groups and their saved choices return when it ends.
  await screen.rerender(list(raised.title));
  await expect
    .element(screen.getByRole("group", { name: "Tasks" }).getByRole("article"))
    .toHaveAttribute("data-task-card", "raised");
  expect(screen.container.querySelector("[data-board-group]")).toBeNull();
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

const board: AstraFilter = {
  allOwners: false,
  coreOnly: false,
  includeParked: true,
  domainScope: "factory",
};
const seats = {
  size: 2,
  filled: 0,
  emptySlots: 2,
  keys: new Set<string>(),
  offKeys: new Set<string>(),
};
const marked = (root: Element | null) =>
  [...(root?.querySelectorAll("mark") ?? [])].map((mark) => mark.textContent).join(" ");
const cards = (root: ParentNode, selector = "[data-search-result]") =>
  [...root.querySelectorAll(selector)].map((card) => card.getAttribute("data-task-card"));

const keyThread = ThreadId.make("thread-keys");
const keyTasks = [
  task("asked", { title: "Harden the release pipeline" }),
  task("answered", { title: "Restart stuck workers" }),
  task("named", { title: "Signing key rotation", autonomy: "human" }),
  task("decided", { title: "Quarterly security review" }),
  task("other", { title: "Unrelated cleanup" }),
];
const keyMatches: Record<string, FactoryTaskSearchMatch> = {
  asked: {
    source: "user",
    label: "You",
    snippet: "Please rotate the signing key before Friday.",
    threadId: keyThread,
    environmentId,
    messageId: "message-7",
    messageCreatedAt: stamp,
    quality: 1.25,
    hits: 2,
  },
  answered: {
    source: "assistant",
    label: "Assistant",
    snippet: "I rotated the signing key and restarted the workers.",
    threadId: ThreadId.make("thread-answer"),
    environmentId,
    messageCreatedAt: stamp,
  },
  decided: {
    source: "ledger",
    label: "Decision",
    snippet: "Rotate the signing key every month.",
    threadId: ThreadId.make("thread-ledger"),
    environmentId,
    messageCreatedAt: stamp,
  },
};

it("ranks search results by relevance and shows each task's state, the matched words and why it matched", async () => {
  const data = graph([
    task("tidy", {
      title: "Tidy the build cache",
      description: "Follow the rollout checklist before merging.",
      autonomy: "human",
    }),
    raised,
    task("shipped", {
      title: "Rollout checklist",
      state: "done",
      status: "done",
      doneAt: stamp,
      doneOutcome: "merged",
    }),
  ]);
  const index = graphIndex(data);
  const list = (query: string) => {
    const filter = { ...board, query };
    return (
      <FactoryList
        flow={buildFlow(data, index, filter, Date.parse(stamp), undefined, {}, Date.parse(stamp))}
        filter={filter}
        selected={null}
        commands={commands().commands}
        now={stamp}
        pick={vi.fn()}
        onOpenChat={vi.fn()}
        roster={seats}
        reset={vi.fn()}
        toggleLineup={vi.fn()}
      />
    );
  };
  await using screen = await render(list("rollout checklist"));
  const card = (id: string) => screen.container.querySelector(`[data-task-card="${id}"]`)!;
  // The finished task named exactly that leads, ahead of open work that only mentions it.
  await expect.element(screen.getByRole("group", { name: "Tasks" })).toBeVisible();
  expect(screen.container.querySelector("[data-search-section] h2")!.textContent).toBe("Tasks2");
  expect(cards(screen.container)).toEqual(["shipped", "tidy"]);
  expect(screen.container.querySelector("[data-board-group]")).toBeNull();
  expect(screen.getByRole("group", { name: "Matched in chat" }).query()).toBeNull();
  expect(marked(card("shipped").querySelector("bdi")).replaceAll(" ", "")).toBe("Rolloutchecklist");
  expect(card("shipped").querySelector("[data-search-state]")!.textContent).toBe("Done");
  expect(card("shipped").querySelector("[data-done-outcome]")!.textContent).toBe("Merged");
  expect(card("shipped").querySelector("[data-search-hint]")).toBeNull();
  // A match outside the title says where it is.
  const brief = card("tidy").querySelector('[data-search-hint="description"]')!;
  expect(brief.textContent).toBe("Brief: Follow the rollout checklist before merging.");
  expect(marked(brief)).toBe("rollout checklist");
  expect(marked(card("tidy").querySelector("bdi"))).toBe("");
  expect(card("tidy").querySelector("[data-search-state]")!.textContent).toBe("Owned by you");

  await screen.rerender(list("hand over"));
  await vi.waitFor(() => expect(cards(screen.container)).toEqual(["raised"]));
  const question = card("raised").querySelector('[data-search-hint="humanQuestion"]')!;
  expect(question.textContent).toBe("Question: Tests fail on main. Retry or hand over?");
  expect(marked(question)).toBe("hand over");
  expect(card("raised").querySelector("[data-search-state]")!.textContent).toBe("Needs you");
});

it("lists tasks found by their chat under Matched in chat and opens the chat at the matched message", async () => {
  using _find = { [Symbol.dispose]: closeThreadFind };
  const data = graph(keyTasks);
  const filter = { ...board, query: "signing key" };
  const pick = vi.fn();
  const onOpenChat = vi.fn();
  await using screen = await render(
    <FactoryList
      flow={buildFlow(
        data,
        graphIndex(data),
        filter,
        Date.parse(stamp),
        undefined,
        keyMatches,
        Date.parse(stamp),
      )}
      filter={filter}
      selected={null}
      commands={commands().commands}
      now={stamp}
      pick={pick}
      onOpenChat={onOpenChat}
      roster={seats}
      reset={vi.fn()}
      toggleLineup={vi.fn()}
    />,
  );
  const direct = screen.getByRole("group", { name: "Tasks" });
  const chats = screen.getByRole("group", { name: "Matched in chat" });
  await expect.element(chats).toBeVisible();
  expect(chats.element().querySelector("h2")!.textContent).toBe("Matched in chat3");
  expect(cards(direct.element())).toEqual(["named"]);
  // What the person said outranks a ledger entry, which outranks the agent's own words.
  expect(cards(chats.element())).toEqual(["asked", "decided", "answered"]);
  const hint = (id: string) =>
    screen.container.querySelector(`[data-task-card="${id}"] [data-search-hint]`)!;
  expect(hint("asked").textContent).toBe("You: Please rotate the signing key before Friday.");
  expect(hint("asked").getAttribute("data-search-hint")).toBe("user");
  expect(marked(hint("asked"))).toBe("signing key");
  expect(hint("answered").textContent).toBe(
    "Agent: I rotated the signing key and restarted the workers.",
  );
  expect(hint("decided").textContent).toBe("Decision: Rotate the signing key every month.");

  // The row opens the chat with find on the matched words. Its Inspect button stays on the task.
  await userEvent.click(
    chats.getByRole("button", { name: "Harden the release pipeline", exact: true }),
  );
  const ref: ScopedThreadRef = { environmentId, threadId: keyThread };
  expect(onOpenChat).toHaveBeenCalledExactlyOnceWith(ref);
  expect(pick).not.toHaveBeenCalled();
  expect(useThreadFindStore.getState()).toMatchObject({
    threadKey: scopedThreadKey(ref),
    query: "signing key",
    start: { entryId: "message-7" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Inspect Harden the release pipeline" }),
  );
  expect(pick).toHaveBeenCalledExactlyOnceWith("asked");
  await userEvent.click(direct.getByRole("button", { name: "Signing key rotation", exact: true }));
  expect(pick).toHaveBeenLastCalledWith("named");
  expect(onOpenChat).toHaveBeenCalledOnce();
});

it("offers the other tab's matches when a search finds nothing in this one", async () => {
  const data = graph([raised, task("trip", { title: "Renew the passport", domain: "personal" })]);
  const filter = { ...board, query: "passport" };
  const change = vi.fn<(next: AstraFilter) => void>();
  const reset = vi.fn();
  await using screen = await render(
    <FactoryList
      flow={buildFlow(data, graphIndex(data), filter, Date.parse(stamp))}
      filter={filter}
      selected={null}
      commands={commands().commands}
      now={stamp}
      pick={vi.fn()}
      onOpenChat={vi.fn()}
      roster={seats}
      reset={reset}
      change={change}
      toggleLineup={vi.fn()}
    />,
  );
  await expect.element(screen.getByText("No tasks match this view.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Show 1 in Personal" }));
  expect(change).toHaveBeenCalledExactlyOnceWith(domainFilter(filter, "personal"));
  expect(change.mock.calls[0]![0]).toMatchObject({ domainScope: "personal", query: "passport" });
  await userEvent.click(screen.getByRole("button", { name: "Reset filters" }));
  expect(reset).toHaveBeenCalledOnce();
});

it("walks the ranked results from the search box, opens the one it rests on and clears with Escape", async () => {
  using _find = { [Symbol.dispose]: closeThreadFind };
  const data = graph(keyTasks);
  const index = graphIndex(data);
  const pick = vi.fn();
  const onOpenChat = vi.fn();
  const server = vi.fn<(query: string) => void>();
  const escaped = vi.fn();
  // The board's own wiring, without the route it needs: search box, cursor and list.
  function Board() {
    const [filter, setFilter] = useState(board);
    const query = filter.query?.trim() ?? "";
    const flow = buildFlow(
      data,
      index,
      filter,
      Date.parse(stamp),
      undefined,
      keyMatches,
      Date.parse(stamp),
    );
    const cursor = useSearchCursor(flow.searchResults, query);
    return (
      <div onKeyDown={(event) => event.key === "Escape" && escaped()}>
        <GraphSearchContext.Provider value={server}>
          <GraphSearch
            value={filter.query ?? ""}
            onChange={(next) => setFilter({ ...filter, query: next })}
            loading
            onMove={cursor.move}
            onOpen={() =>
              cursor.active &&
              openFactorySearchResult(cursor.active, query, environmentId, { pick, onOpenChat })
            }
          />
        </GraphSearchContext.Provider>
        <FactoryList
          flow={flow}
          filter={filter}
          selected={null}
          commands={commands().commands}
          now={stamp}
          pick={pick}
          onOpenChat={onOpenChat}
          roster={seats}
          reset={vi.fn()}
          toggleLineup={vi.fn()}
          activeResult={cursor.active?.entry.task.id ?? null}
        />
      </div>
    );
  }
  await using screen = await render(<Board />);
  const input = screen.getByRole("searchbox", { name: "Search tasks…" });
  const active = () => cards(screen.container, "[data-search-active]");
  await userEvent.keyboard("/");
  await expect.element(input).toHaveFocus();
  expect(screen.container.querySelector("[data-graph-search-loading]")).toBeNull();
  expect(screen.container.querySelectorAll("[data-board-group]").length).toBeGreaterThan(0);
  await userEvent.keyboard("signing key");
  // The best match is the one Enter would open, before any arrow key.
  await vi.waitFor(() => expect(active()).toEqual(["named"]));
  expect(cards(screen.container)).toEqual(["named", "asked", "decided", "answered"]);
  expect(screen.container.querySelector("[data-graph-search-loading]")).not.toBeNull();
  await vi.waitFor(() => expect(server).toHaveBeenLastCalledWith("signing key"));
  await userEvent.keyboard("{ArrowDown}");
  await vi.waitFor(() => expect(active()).toEqual(["asked"]));
  await userEvent.keyboard("{ArrowUp}{ArrowUp}");
  // The list wraps around both ends, and the caret never leaves the box.
  await vi.waitFor(() => expect(active()).toEqual(["answered"]));
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  await vi.waitFor(() => expect(active()).toEqual(["asked"]));
  await expect.element(input).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(onOpenChat).toHaveBeenCalledExactlyOnceWith({ environmentId, threadId: keyThread });
  expect(useThreadFindStore.getState().query).toBe("signing key");
  expect(pick).not.toHaveBeenCalled();
  // A new query starts over at the top, where Enter inspects the task.
  await input.fill("signing key rotation");
  await vi.waitFor(() => expect(active()).toEqual(["named"]));
  await userEvent.keyboard("{Enter}");
  expect(pick).toHaveBeenCalledExactlyOnceWith("named");
  // The first Escape only empties the box. The next one belongs to the board.
  await userEvent.keyboard("{Escape}");
  await expect.element(input).toHaveValue("");
  expect(escaped).not.toHaveBeenCalled();
  expect(cards(screen.container)).toEqual([]);
  expect(screen.container.querySelectorAll("[data-board-group]").length).toBeGreaterThan(0);
  await vi.waitFor(() => expect(server).toHaveBeenLastCalledWith(""));
  await userEvent.keyboard("{Escape}");
  expect(escaped).toHaveBeenCalledOnce();
});

it("finds tasks and clusters by several words or a near miss, and shows where a task matched", async () => {
  const choose = vi.fn();
  const items = [
    task("cache", {
      title: "Shared build cache",
      description: "Reuse build outputs across clean workspaces.",
    }),
    task("gates", { title: "Release controls", project: "Deployments" }),
    task("drill", { title: "Recovery drills" }),
  ];
  const projects = [
    "Build cache",
    "Release gates",
    "Mobile readiness",
    "Capacity planning",
    "Billing exports",
    "Search quality",
    "Docs site",
    "Incident tooling",
  ];
  const data = graph(projects.map((project, i) => task("cluster-" + i, { project })));
  await using screen = await render(
    <div className="w-[640px]">
      <TaskPicker label="Depends on" items={items} disabled={false} onChoose={choose} />
      <FilterBar
        flow={buildFlow(data, graphIndex(data), board, Date.parse(stamp))}
        filter={board}
        change={vi.fn()}
      />
    </div>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Depends on" }));
  const find = page.getByRole("textbox", { name: "Find a task" });
  const choices = () =>
    [...document.querySelectorAll("[data-task-choice]")].map((row) =>
      row.getAttribute("data-task-choice"),
    );
  const choice = (id: string) => document.querySelector(`[data-task-choice="${id}"]`)!;
  await expect.element(find).toBeVisible();
  expect(choices()).toEqual(["cache", "gates", "drill"]);
  // Words in any order.
  await find.fill("cache shared");
  await vi.waitFor(() => expect(choices()).toEqual(["cache"]));
  expect(marked(choice("cache")).split(" ").toSorted()).toEqual(["Shared", "cache"]);
  // A slip of the keyboard.
  await find.fill("recovry drills");
  await vi.waitFor(() => expect(choices()).toEqual(["drill"]));
  // A match outside the title says where it is.
  await find.fill("deployments");
  await vi.waitFor(() => expect(choices()).toEqual(["gates"]));
  expect(choice("gates").querySelector("[data-search-hint]")!.textContent).toBe(
    "Cluster: Deployments",
  );
  await find.fill("clean workspaces");
  await vi.waitFor(() => expect(choices()).toEqual(["cache"]));
  expect(choice("cache").querySelector("[data-search-hint]")!.textContent).toBe(
    "Brief: Reuse build outputs across clean workspaces.",
  );
  await userEvent.click(choice("cache"));
  expect(choose).toHaveBeenCalledExactlyOnceWith(items[0]);

  await userEvent.click(screen.getByRole("button", { name: /more clusters$/ }));
  const clusters = () =>
    [...document.querySelectorAll("[data-graph-cluster-choice]")].map((row) =>
      row.getAttribute("data-graph-cluster-choice"),
    );
  const findCluster = page.getByLabelText("Find a cluster");
  await expect.element(findCluster).toBeVisible();
  await findCluster.fill("gates release");
  await vi.waitFor(() => expect(clusters()).toEqual(["Release gates"]));
  expect(
    marked(document.querySelector('[data-graph-cluster-choice="Release gates"]'))
      .split(" ")
      .toSorted(),
  ).toEqual(["Release", "gates"]);
  await findCluster.fill("moble readiness");
  await vi.waitFor(() => expect(clusters()).toEqual(["Mobile readiness"]));
  await findCluster.fill("zzzz");
  await expect.element(page.getByText("No clusters found")).toBeVisible();
});

const pauseReason = "Prod canary error rate is above 2%.";
const releasePr = "https://github.com/example/project/pull/123";
const shipped = {
  state: "waiting_release",
  autonomy: "auto",
  turns: [turn(1, "execute", { ending: "ship" })],
  waitFor: { target: "prod_live" },
} as const;

it("names the live delivery phase on every surface and turns a paused release amber", async () => {
  const queued = task("queued", {
    ...shipped,
    title: "Queue the rollout fix",
    delivery: { phase: "merge_queue" },
  });
  const paused = task("paused", {
    ...shipped,
    title: "Hold the rollout",
    delivery: { phase: "release_paused", releasePauseReason: ` ${pauseReason} ` },
  });
  // A human-owned shipping task stays under Owned by you.
  const craftPaused = task("craft-paused", {
    ...shipped,
    autonomy: "human",
    title: "Craft rollout hold",
    delivery: { phase: "release_paused", releasePauseReason: pauseReason },
  });
  const currentRef = { environmentId, threadId: ThreadId.make("thread-1") };
  const data = graph([queued, paused, craftPaused]);
  const filter = { ...board, query: "rollout" };
  await using screen = await render(
    <>
      <div data-surface="badge">
        <RunStateBadge task={queued} />
        <RunStateBadge task={paused} />
        <RunStateBadge task={{ ...paused, waitOnTasks: ["queued"] }} />
      </div>
      <div data-surface="progress" className="w-48">
        <TurnProgressBar task={queued} compact />
        <TurnProgressBar task={paused} compact />
      </div>
      <div data-surface="pill">
        <TurnPillBar task={queued} environmentId={environmentId} current={currentRef} />
        <TurnPillBar
          task={{ ...paused, turns: [] }}
          environmentId={environmentId}
          current={currentRef}
        />
        <TurnPillBar
          task={paused}
          environmentId={environmentId}
          current={currentRef}
          onOpen={vi.fn()}
        />
      </div>
      <FactoryList
        flow={buildFlow(
          data,
          graphIndex(data),
          filter,
          Date.parse(stamp),
          undefined,
          {},
          Date.parse(stamp),
        )}
        filter={filter}
        selected={null}
        commands={commands().commands}
        now={stamp}
        pick={vi.fn()}
        onOpenChat={vi.fn()}
        roster={seats}
        reset={vi.fn()}
        toggleLineup={vi.fn()}
      />
    </>,
  );
  await expect.element(screen.getByRole("group", { name: "Tasks" })).toBeVisible();
  const shown = (within: string, phase: string) =>
    screen.container.querySelector<HTMLElement>(`${within} [data-delivery-phase="${phase}"]`)!;

  for (const surface of ["badge", "progress", "pill"]) {
    const within = `[data-surface="${surface}"]`;
    const live = shown(within, "merge_queue");
    expect(live.textContent).toBe("Shipping · Merge Queue");
    expect(live.className).not.toContain("text-status-attention");
    const stopped = shown(within, "release_paused");
    expect(stopped.textContent).toBe("Shipping · Release Paused");
    expect(stopped.className).toContain("text-status-attention");
    expect(stopped.querySelector("svg")).not.toBeNull();
    // The reason is trimmed, and each surface carries it for a pointer to read.
    expect(stopped.getAttribute("data-pause-reason") ?? stopped.title).toBe(pauseReason);
  }
  // The label already names the destination, so no second pill repeats it.
  expect(screen.container.querySelector('[data-surface="badge"] [data-wait-target]')).toBeNull();
  // A task waiting on other tasks names those, not the phase its own release is in.
  const badges = screen.container.querySelectorAll('[data-surface="badge"] [data-run-state]');
  expect(badges[2]!.textContent).toBe("Waiting on tasks");
  expect(badges[2]!.hasAttribute("data-delivery-phase")).toBe(false);
  // The paused pill stays the button that opens the turns, and empty-turn chat headers show shipping too.
  expect(
    [...screen.container.querySelectorAll('[data-surface="pill"] [data-delivery-phase]')].map(
      (node) => node.textContent,
    ),
  ).toEqual(["Shipping · Merge Queue", "Shipping · Release Paused", "Shipping · Release Paused"]);
  await expect
    .element(screen.getByRole("button", { name: "Shipping · Release Paused. Show all turns" }))
    .toHaveAttribute("title", pauseReason);

  const result = (id: string) =>
    screen.container.querySelector<HTMLElement>(`[data-task-card="${id}"] [data-search-state]`)!;
  expect(result("queued").textContent).toBe("Shipping · Merge Queue");
  expect(result("queued").hasAttribute("data-pause-reason")).toBe(false);
  expect(result("paused").textContent).toBe("Shipping · Release Paused");
  expect(result("paused").getAttribute("data-delivery-phase")).toBe("release_paused");
  expect(result("paused").getAttribute("data-pause-reason")).toBe(pauseReason);
  expect(result("paused").className).toContain("text-status-attention");
  // Owned rows in search also show live paused delivery status instead of hiding behind the group name.
  expect(result("craft-paused").getAttribute("data-search-state")).toBe("crafts");
  expect(result("craft-paused").textContent).toBe("Shipping · Release Paused");
  expect(result("craft-paused").getAttribute("data-delivery-phase")).toBe("release_paused");
  expect(result("craft-paused").getAttribute("data-pause-reason")).toBe(pauseReason);
  expect(result("craft-paused").className).toContain("text-status-attention");

  await userEvent.hover(shown('[data-surface="badge"]', "release_paused"));
  await expect.element(page.getByText(pauseReason)).toBeVisible();
});

it("walks a release through five milestones with its pull request, time in stage, pause and failed checks", async () => {
  const { commands: api } = commands();
  const view = (node: Task) => (
    <TurnStatusView
      node={node}
      commands={api}
      locked
      blockers={[]}
      index={graphIndex(graph([node]))}
      onPick={vi.fn()}
    />
  );
  // A release Factory has not projected yet still draws, from the stage it last reported.
  await using screen = await render(
    view(task("legacy", { ...shipped, deliveryStage: "enqueued" })),
  );
  const items = () => [...screen.container.querySelectorAll("[data-pipeline-step]")];
  const statuses = () =>
    items().map((item) => [
      item.getAttribute("data-pipeline-step"),
      item.getAttribute("data-step-status"),
    ]);
  const step = (key: string) => screen.container.querySelector(`[data-pipeline-step="${key}"]`)!;
  await expect.element(screen.getByRole("list", { name: "Release milestones" })).toBeVisible();
  expect(items().map((item) => item.textContent)).toEqual([
    "Reviewcompleted",
    "CI / MQactive",
    "Mergedpending",
    "Dev livepending",
    "Prod livependingtarget",
  ]);
  expect(statuses()).toEqual([
    ["review", "completed"],
    ["ci_mq", "active"],
    ["merged", "pending"],
    ["dev_live", "pending"],
    ["prod_live", "pending"],
  ]);
  expect(screen.container.querySelector("[data-run-state]")!.textContent).toBe("Shipping → Prod");
  expect(
    screen.container.querySelector(
      "[data-delivery-pr], [data-stage-elapsed], [data-release-paused], [data-failed-checks]",
    ),
  ).toBeNull();

  {
    using _timers = fakeTimers();
    vi.setSystemTime(new Date("2026-12-14T16:14:05.000Z"));
    const enteredAt = "2026-12-14T16:00:00.000Z";
    await screen.rerender(
      view(
        task("live", {
          ...shipped,
          waitFor: { target: "dev_live" },
          delivery: {
            phase: "merge_queue",
            prNumber: 123,
            prUrl: releasePr,
            stageEnteredAt: enteredAt,
          },
        }),
      ),
    );
    const pr = screen.container.querySelector<HTMLAnchorElement>("[data-delivery-pr]")!;
    expect(pr.textContent).toBe("PR #123");
    expect(pr.getAttribute("href")).toBe(releasePr);
    expect(pr.getAttribute("target")).toBe("_blank");
    expect(pr.getAttribute("rel")).toBe("noopener noreferrer");
    expect(statuses().map(([, status]) => status)).toEqual([
      "completed",
      "active",
      "pending",
      "pending",
      "pending",
    ]);
    expect(step("ci_mq").getAttribute("aria-current")).toBe("step");
    expect(step("ci_mq").querySelector("[data-step-detail]")!.textContent).toBe("Merge Queue");
    expect(step("dev_live").hasAttribute("data-step-target")).toBe(true);
    const elapsed = screen.container.querySelector("[data-stage-elapsed]")!;
    expect(elapsed.textContent).toBe("In stage · 14m");
    expect(elapsed.getAttribute("datetime")).toBe(enteredAt);
  }

  await screen.rerender(
    view(
      task("paused", {
        ...shipped,
        delivery: {
          phase: "release_paused",
          prUrl: releasePr,
          devLiveAt: stamp,
          releasePauseReason: pauseReason,
          failedChecks: [
            {
              name: "e2e (shard 3)",
              conclusion: "timed_out",
              detailsUrl: "https://github.com/example/project/actions/runs/9",
            },
            { name: "lint", conclusion: "failure", detailsUrl: "http://insecure.example/lint" },
          ],
        },
      }),
    ),
  );
  await expect.element(screen.getByRole("link", { name: "Pull request" })).toBeVisible();
  expect(statuses().map(([, status]) => status)).toEqual([
    "completed",
    "completed",
    "completed",
    "completed",
    "paused",
  ]);
  expect(step("prod_live").getAttribute("aria-current")).toBe("step");
  expect(step("prod_live").textContent).toBe("Prod livepausedtarget");
  expect(screen.container.querySelector("[data-release-paused]")!.textContent).toBe(
    "Release paused" + pauseReason,
  );
  await expect
    .element(screen.getByRole("link", { name: "e2e (shard 3)" }))
    .toHaveAttribute("href", "https://github.com/example/project/actions/runs/9");
  // Only an https link is offered. The check still lists.
  await expect.element(screen.getByText("lint", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "lint" }).query()).toBeNull();
  expect(
    [...screen.container.querySelectorAll("[data-check-conclusion]")].map(
      (conclusion) => conclusion.textContent,
    ),
  ).toEqual(["Timed out", "Failure"]);

  await screen.rerender(
    view(
      task("unexplained", {
        ...shipped,
        delivery: { phase: "release_paused" },
        factoryTask: snapshot({ prUrl: releasePr, prNumber: 99 }),
      }),
    ),
  );
  await expect.element(screen.getByText("Release promotion is currently paused.")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "PR #99" }))
    .toHaveAttribute("href", releasePr);
  // Without a Dev confirmation the pause sits behind a Dev rollout that is still landing,
  // and only the paused milestone carries aria-current="step".
  expect(statuses().slice(3)).toEqual([
    ["dev_live", "active"],
    ["prod_live", "paused"],
  ]);
  expect(
    [...screen.container.querySelectorAll('[aria-current="step"]')].map((node) =>
      node.getAttribute("data-pipeline-step"),
    ),
  ).toEqual(["prod_live"]);
});

it("says a paused release once in the chat status, with its pull request and reason", async () => {
  const paused = snapshot({
    state: "waiting_release",
    deliveryStage: "merged",
    prUrl: releasePr,
    prNumber: 123,
    delivery: { phase: "release_paused", releasePauseReason: pauseReason },
    turns: [turn(1, "execute", { ending: "ship" })],
  });
  await using screen = await render(
    <FactoryThreadStatus task={paused} commands={commands().commands} />,
  );
  await expect
    .element(screen.getByRole("link", { name: "PR #123" }))
    .toHaveAttribute("href", releasePr);
  expect(screen.container.querySelector("[data-run-state]")!.textContent).toBe(
    "Shipping · Release Paused",
  );
  // The older stage pill would name the delivery a second time.
  expect(screen.container.querySelector("[data-task-delivery]")).toBeNull();
  expect(screen.container.querySelector('[data-pause-reason=""]')!.textContent).toBe(pauseReason);
});
