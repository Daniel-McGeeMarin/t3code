// oxlint-disable t3code/no-mock-soup-in-tests -- Native Factory detail flow is exercised with the existing DOM test harness.
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Slot, gt } = vi.hoisted(() => ({
  Slot: ({ children, onPress, ...props }: { children?: ReactNode; onPress?: () => void }) => (
    <div {...props} onClick={onPress}>
      {children}
    </div>
  ),
  gt: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((result, string, index) => result + string + (values[index] ?? ""), ""),
}));

vi.mock("react-native", () => ({
  Pressable: Slot,
  ScrollView: Slot,
  View: Slot,
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("gt-react-native", () => ({ useGT: () => gt }));
vi.mock("@t3tools/contracts", () => ({ MessageId: { make: (id: string) => id } }));
vi.mock("@t3tools/client-runtime/environment", () => ({ scopedThreadKey: vi.fn() }));
vi.mock("@t3tools/client-runtime/state/factory-board", () => ({
  activeTurn: () => null,
  evictionAction: () => null,
  orderedTurns: () => [],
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
vi.mock("../../state/focus", () => ({ focusEnvironment: vi.fn() }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => null }));
vi.mock("./factoryRun", () => ({
  needsRunDetail: () => false,
  nodeRun: () => null,
  runLabel: () => "Done",
  turnDestination: () => null,
}));
vi.mock("./threadMessageJump", () => ({ requestThreadMessageJump: vi.fn() }));
vi.mock("./useFactoryAction", () => ({ useFactoryAction: () => ({ submit: vi.fn() }) }));
vi.mock("./useOpenLinkedThread", () => ({ useOpenLinkedThread: () => vi.fn() }));
vi.mock("./use-visible-second-clock", () => ({ useVisibleSecondClock: () => 0 }));

import { FactoryTaskDetails } from "./FactoryTurns";

type Details = ComponentProps<typeof FactoryTaskDetails>;

function renderDetails(submit: Details["submit"]) {
  const task = {
    id: "done-task",
    state: "done",
    activeAgent: null,
    turns: [],
    waitFor: null,
    waitOnTasks: null,
    inactiveReason: null,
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
