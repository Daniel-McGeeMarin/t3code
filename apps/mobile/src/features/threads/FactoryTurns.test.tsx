// oxlint-disable t3code/no-mock-soup-in-tests -- Native Factory detail flow is exercised with the existing DOM test harness.
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Slot, openLink } = vi.hoisted(() => ({
  Slot: ({ children, onPress, ...props }: { children?: ReactNode; onPress?: () => void }) => (
    <div {...props} onClick={onPress}>
      {children}
    </div>
  ),
  openLink: vi.fn(async () => true),
}));

interface Shipping {
  readonly delivery?: {
    readonly phase: string;
    readonly prUrl?: string;
    readonly prNumber?: number;
    readonly releasePauseReason?: string;
  } | null;
}

vi.mock("react-native", () => ({
  Pressable: Slot,
  ScrollView: Slot,
  View: Slot,
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("@t3tools/contracts/baseSchemas", () => ({ MessageId: { make: (id: string) => id } }));
vi.mock("@t3tools/client-runtime/environment", () => ({ scopedThreadKey: vi.fn() }));
vi.mock("@t3tools/client-runtime/state/factory-board", () => ({
  activeTurn: () => null,
  deliveryPipelineSteps: (task: Shipping) =>
    task.delivery
      ? [
          { key: "review", label: "Review", status: "completed" },
          { key: "ci_mq", label: "CI / MQ", status: "completed" },
          { key: "merged", label: "Merged", status: "completed" },
          { key: "dev_live", label: "Dev live", status: "completed" },
          { key: "prod_live", label: "Prod live", status: "paused" },
        ]
      : [],
  deliveryPrLink: (task: Shipping) =>
    task.delivery?.prUrl
      ? { url: task.delivery.prUrl, number: task.delivery.prNumber ?? null }
      : null,
  deliveryStageElapsed: () => "14m",
  evictionAction: () => null,
  isParkablePlanTask: (task: { state?: string; pauseKind?: string }) =>
    task.state === "waiting_human" && task.pauseKind === "plan_approval",
  isReleasePaused: (task: Shipping) => task.delivery?.phase === "release_paused",
  orderedTurns: () => [],
  releasePauseReason: (task: Shipping) => task.delivery?.releasePauseReason ?? null,
  remainingMs: () => null,
  replyAction: vi.fn(),
  starterTurnName: {},
  turnEndingName: {},
  turnsAlert: () => null,
  waitTargetName: {},
}));
vi.mock("@t3tools/client-runtime/state/focus", () => ({ focusTime: () => "" }));
vi.mock("@t3tools/client-runtime/state/war-room", () => ({ watchClock: () => "" }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, ...props }: { children?: ReactNode }) => <span {...props}>{children}</span>,
  AppTextInput: () => null,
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
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenWebLink: openLink }));
vi.mock("../../state/focus", () => ({ focusEnvironment: vi.fn() }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => null }));
vi.mock("./factoryRun", () => ({
  needsRunDetail: () => false,
  nodeRun: () => null,
  runLabel: () => "Done",
  turnDestination: () => null,
}));
vi.mock("@t3tools/client-runtime/thread-message-jump", () => ({
  requestThreadMessageJump: vi.fn(),
}));
vi.mock("./useFactoryAction", () => ({ useFactoryAction: () => ({ submit: vi.fn() }) }));
vi.mock("./useOpenLinkedThread", () => ({ useOpenLinkedThread: () => vi.fn() }));
vi.mock("./use-visible-second-clock", () => ({ useVisibleSecondClock: () => 0 }));

import { FactoryTaskDetails } from "./FactoryTurns";

type Details = ComponentProps<typeof FactoryTaskDetails>;

function renderDetails(submit: Details["submit"], patch: object = {}) {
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
  act(() =>
    root.render(
      <FactoryTaskDetails
        task={task}
        environmentId={"environment" as Details["environmentId"]}
        readOnly={false}
        busy={false}
        submit={submit}
        onOpen={vi.fn()}
      />,
    ),
  );
  return { container, root };
}

function button(container: HTMLElement, label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === label,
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
      stageEnteredAt: "2026-12-14T16:00:00Z",
      releasePauseReason: "Prod canary error rate is above the threshold.",
      failedChecks: [{ name: "canary / prod", conclusion: "timed_out" }],
    },
  });
  try {
    const text = container.textContent ?? "";
    expect(text).toMatch(/Review.*CI \/ MQ.*Merged.*Dev live.*Prod live/);
    expect(text).toContain("In stage · 14m");
    expect(text).toContain("Release paused");
    expect(text).toContain("Prod canary error rate is above the threshold.");
    expect(text).toContain("canary / prod");
    expect(text).toContain("timed out");

    const link = [...container.querySelectorAll<HTMLElement>("div")].find(
      (candidate) => candidate.textContent === "PR #123",
    )!;
    await act(async () => link.click());
    expect(openLink).toHaveBeenCalledWith(pullRequest, "pull-request");
  } finally {
    act(() => root.unmount());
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
    expect(plan.container.textContent).not.toContain("Mess Report");

    expect(mess.container.textContent).toContain("The nightly export wrote empty files.");
    expect(mess.container.textContent).toContain("Two scheduled runs");
    expect(button(mess.container, "Park plan")).toBeUndefined();
  } finally {
    act(() => plan.root.unmount());
    act(() => mess.root.unmount());
    vi.unstubAllGlobals();
  }
});
