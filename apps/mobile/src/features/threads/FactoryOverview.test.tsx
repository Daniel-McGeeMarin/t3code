// oxlint-disable t3code/no-mock-soup-in-tests -- The native overview is exercised with the existing DOM test harness.
import { graphIndex } from "@t3tools/client-runtime/state/task-graph";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Slot, digest } = vi.hoisted(() => ({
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
  digest: { current: null as object | null },
}));

vi.mock("react-native", () => ({ Pressable: Slot, ScrollView: Slot, View: Slot }));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: <T,>(props: {
    data: readonly T[];
    keyExtractor: (item: T) => string;
    renderItem: (info: { item: T }) => ReactNode;
    ListHeaderComponent?: ReactNode;
    ListEmptyComponent?: ReactNode;
    ListFooterComponent?: ReactNode;
  }) => (
    <div>
      {props.ListHeaderComponent}
      {props.data.length ? null : props.ListEmptyComponent}
      {props.data.map((item) => (
        <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>
      ))}
      {props.ListFooterComponent}
    </div>
  ),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ confirm: vi.fn() }));
vi.mock("../../components/ui/Sheet", () => ({ Sheet: Slot }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: () => null,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; accessibilityLabel?: string; onPress: () => void }) => (
    <button aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/ui/SegmentedControl", () => ({ SegmentedControl: () => null }));
vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => 0 }));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenWebLink: vi.fn() }));
vi.mock("../../state/focus", () => ({ focusEnvironment: { digest: () => "digest" } }));
vi.mock("../../state/threadPrefetch", () => ({ useWarmLineupThreads: () => undefined }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: string | null) => ({
    data: query ? digest.current : null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("../../state/threads", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const none = Atom.make([]);
  return { environmentThreadShells: { descendantSubagentsAtom: () => none } };
});
vi.mock("./FactoryTurns", () => ({ PullRequestLink: () => null, ReopenLineupTurn: () => null }));
vi.mock("./TaskGraphOwnership", () => ({
  FactoryHealthRow: () => null,
  FactoryHealthSheet: () => null,
  OwnerBadge: () => null,
}));
vi.mock("./TaskGraphTimeline", () => ({
  DeadlinePill: () => null,
  EmptySlot: () => null,
  LineupControls: () => null,
  LineupSlot: () => null,
  LineupStrip: () => null,
  TurnsWarning: () => null,
  useDeadlineEpoch: () => 0,
}));
vi.mock("./thread-list-items", () => ({ ThreadShelfButton: () => null }));
vi.mock("./useTaskPages", () => ({ useTaskPages: () => ({ items: [] }) }));
vi.mock("./use-visible-second-clock", () => ({ useVisibleSecondClock: () => 0 }));
vi.mock("./taskGraphActions", () => ({ useTaskChat: () => vi.fn(), warmTaskPress: () => ({}) }));

import { FactoryOverview } from "./FactoryOverview";

type Props = ComponentProps<typeof FactoryOverview>;
const environmentId = EnvironmentId.make("factory");
const task = (id: string, title: string, patch: object) => ({
  id,
  title,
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
  turns: [],
  turnsTotal: 0,
  ...patch,
});
const asks = task("task-101", "Nightly export", {
  state: "waiting_human",
  humanQuestion: "Roll back the export?",
  humanOptions: ["Keep it", "Roll back"],
  humanRecommended: "Roll back",
});
const rest = [
  task("task-102", "Retry webhooks", { state: "running" }),
  task("task-103", "Cut image size", { state: "waiting_release" }),
  task("task-104", "Trim log volume", { state: "ready" }),
  task("task-105", "Pick a retention policy", { autonomy: "human", state: "ready" }),
];

it("counts each slice, answers a stop in place and keeps word of the answer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const at = "2026-12-20T12:00:00.000Z";
  digest.current = {
    generatedAt: at,
    messesAndAlerts: [],
    shipped: [],
    completedOps: [],
    flowEfficiency: { totalTrackedSeconds: 0 },
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  const submit = vi.fn(async () => ({ environmentId }));
  const pick = vi.fn();
  const onSlice = vi.fn();
  const onReport = vi.fn();
  const render = (nodes: readonly object[]) => {
    const data = {
      environmentId,
      primaryOwner: "sam",
      nodes,
      completedNodes: [],
      edges: [],
      intakeCount: 0,
    } as unknown as Props["data"];
    return act(async () =>
      root.render(
        <FactoryOverview
          page="overview"
          data={data}
          index={graphIndex(data)}
          actions={
            {
              environmentId,
              disabled: false,
              readOnly: false,
              submit,
              pick,
              open: vi.fn(),
              lineup: { history: [], readd: vi.fn() },
            } as unknown as Props["actions"]
          }
          windowHours={24}
          onWindowHours={vi.fn()}
          onSlice={onSlice}
          onReport={onReport}
          onIntake={vi.fn()}
          onLineup={vi.fn()}
          refreshing={false}
          onRefresh={vi.fn()}
        />,
      ),
    );
  };
  const press = (start: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) =>
          (button.getAttribute("aria-label") ?? button.textContent)?.startsWith(start),
        )!
        .click(),
    );
  try {
    await render([asks, ...rest]);
    for (const [cell, slice] of [
      ["Needs you: 1", "needs_you"],
      ["Owned by you: 1", "owned"],
      ["Running: 1", "running"],
      ["Shipping: 1", "shipping"],
      ["Queued: 1", "queued"],
    ] as const) {
      await press(cell);
      expect(onSlice).toHaveBeenLastCalledWith(slice);
    }
    await press("Shipped 24h: 0");
    expect(onReport).toHaveBeenCalledOnce();

    await press("A: Roll back");
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "reply_task", taskId: "task-101" }),
    );
    // The Factory took the task back, so its card is gone and only the receipt says what was sent.
    await render([{ ...asks, state: "running" }, ...rest]);
    expect(container.textContent).not.toContain("Roll back the export?");
    expect(container.textContent).toContain("Sent: Roll back to Nightly export");
    await press("Sent: Roll back");
    expect(pick).toHaveBeenLastCalledWith("task-101");
    await press("Dismiss");
    expect(container.textContent).not.toContain("Sent:");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("gives live agents and the lineup a view each, with the way into and back to the lineup", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  digest.current = null;
  const container = document.createElement("div");
  const root = createRoot(container);
  const data = {
    environmentId,
    primaryOwner: "sam",
    nodes: [
      ...rest.slice(0, 1),
      { ...rest[1]!, acceptance: "Images stay under 200 MB." },
      ...rest.slice(2),
    ],
    completedNodes: [],
    edges: [],
    intakeCount: 0,
  } as unknown as Props["data"];
  const add = vi.fn();
  const readd = vi.fn(async () => ({ ok: true }));
  const actions = {
    environmentId,
    disabled: false,
    readOnly: false,
    submit: vi.fn(),
    pick: vi.fn(),
    open: vi.fn(),
    lineup: {
      add,
      readd,
      roster: { emptySlots: 1, keys: new Set() },
      members: [],
      queue: [
        {
          kind: "task",
          environmentId,
          nodeId: "task-104",
          rosterKey: "node:task-104",
          title: "Trim log volume",
        },
      ],
      history: [
        {
          nodeId: "task-90",
          title: "Tune cache",
          state: "parked",
          revision: 3,
          factoryEnvironmentId: environmentId,
          lastActivityAt: "2026-12-20T12:00:00.000Z",
        },
      ],
    },
  } as unknown as Props["actions"];
  const shared = { data, index: graphIndex(data), actions, onSlice: vi.fn(), refreshing: false };
  const show = (page: "live" | "lineup") =>
    act(async () =>
      root.render(
        <FactoryOverview
          {...shared}
          page={page}
          windowHours={24}
          onWindowHours={vi.fn()}
          onReport={vi.fn()}
          onIntake={vi.fn()}
          onLineup={vi.fn()}
          onRefresh={vi.fn()}
        />,
      ),
    );
  const press = (label: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) =>
          (button.getAttribute("aria-label") ?? button.textContent)?.startsWith(label),
        )!
        .click(),
    );
  try {
    await show("live");
    expect(container.textContent).not.toContain("Images stay under 200 MB.");
    await press("Cut image size");
    expect(container.textContent).toContain("Images stay under 200 MB.");

    await show("lineup");
    await press("Add Trim log volume to lineup");
    expect(add).toHaveBeenCalledExactlyOnceWith("node:task-104");
    await press("Restore Tune cache");
    expect(readd).toHaveBeenCalledExactlyOnceWith("task-90", {
      state: "parked",
      revision: 3,
      environmentId,
    });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
