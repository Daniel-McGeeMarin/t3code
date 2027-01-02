// oxlint-disable t3code/no-mock-soup-in-tests -- The native digest is exercised with the existing DOM test harness.
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDigest } from "@t3tools/contracts/factory";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { Native, copy, digestQuery, openLink, query } = vi.hoisted(() => ({
  Native: ({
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
  copy: vi.fn(async () => true),
  digestQuery: vi.fn((request: { input: { windowHours: number } }) => request),
  openLink: vi.fn(async () => true),
  query: { current: {} as object },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  Pressable: Native,
  ScrollView: Native,
  View: Native,
}));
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
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: Native }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button
      aria-label={props.accessibilityLabel ?? props.label}
      disabled={props.disabled || props.loading}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: (props: {
    options: readonly { value: number; label: string }[];
    onSelect: (value: number) => void;
  }) =>
    props.options.map(({ value, label }) => (
      <button key={value} onClick={() => props.onSelect(value)}>
        {label}
      </button>
    )),
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ tryCopyTextWithHaptic: copy }));
vi.mock("../../state/focus", () => ({ focusEnvironment: { digest: digestQuery } }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
    ...query.current,
  }),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenWebLink: openLink }));
vi.mock("./use-visible-second-clock", () => ({ useVisibleSecondClock: () => 0 }));

import { FactoryDigestView } from "./FactoryDigestView";

const environmentId = EnvironmentId.make("factory");
const threadId = ThreadId.make("thread-mess");
const AT = "2026-06-02T00:00:00.000Z";
const digest: FactoryDigest = {
  environmentId,
  generatedAt: AT,
  windowHours: 24,
  windowStart: AT,
  windowEnd: AT,
  messesAndAlerts: [
    {
      kind: "mess_report",
      taskId: "task-mess",
      title: "Nightly export",
      repo: "acme/app",
      pauseKind: "mess_report",
      whatBroke: "The export wrote empty files.",
      messSummary: null,
      blastRadius: "Two scheduled runs",
      threadId,
      prNumber: 7,
      prUrl: "https://github.com/acme/app/pull/7",
      occurredAt: AT,
    },
  ],
  shipped: [
    {
      taskId: "task-shipped",
      title: "Faster uploads",
      repo: "acme/app",
      lane: "product",
      priority: "p1",
      doneOutcome: "merged",
      threadId: null,
      doneAt: AT,
      turnsTotal: 3,
      mergedSha: null,
      prNumber: 8,
      prUrl: "https://github.com/acme/app/pull/8",
      reviewRounds: 1,
    },
  ],
  completedOps: [
    {
      taskId: "task-op",
      title: "Slow login",
      repo: null,
      lane: null,
      priority: "p2",
      doneOutcome: "no_change",
      doneReason: "It recovered on its own.",
      threadId: null,
      doneAt: AT,
      turnsTotal: 1,
    },
  ],
  flowEfficiency: {
    activeSeconds: 60,
    necessaryHumanWaitSeconds: 20,
    avoidableHumanWaitSeconds: 10,
    otherWaitSeconds: 10,
    totalTrackedSeconds: 100,
    activePct: 60,
    necessaryHumanWaitPct: 20,
    avoidableHumanWaitPct: 10,
    otherWaitPct: 10,
    humanPauses: {
      necessary: 2,
      avoidable: 1,
      byKind: {
        mess_report: 1,
        requested_checkin: 0,
        plan_approval: 1,
        customer_cost: 0,
        founder_gate: 0,
        blocked_external: 0,
        untyped_legacy: 1,
      },
    },
  },
  glanceTelemetry: { count: 42, p50Seconds: 8.4, escalatedCount: 3 },
  plainText: "FACTORY DIGEST\n1 mess, 1 shipped",
};

let container: HTMLElement;
let unmount: () => void;

function render(
  props: Partial<Pick<Parameters<typeof FactoryDigestView>[0], "askBusy" | "renderOpenMess">> = {},
) {
  const onWindowHours = vi.fn();
  const onAskManager = vi.fn();
  const onOpenThread = vi.fn();
  const root = createRoot(container);
  unmount = () => act(() => root.unmount());
  act(() =>
    root.render(
      <FactoryDigestView
        environmentId={environmentId}
        onAskManager={onAskManager}
        onOpenThread={onOpenThread}
        windowHours={24}
        onWindowHours={onWindowHours}
        {...props}
      />,
    ),
  );
  return { onAskManager, onOpenThread, onWindowHours };
}
const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === label,
  );
const press = (label: string) => act(async () => button(label)!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  query.current = { data: digest };
  copy.mockClear();
});
afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

it("says where the time went, what broke, what shipped and what else finished", async () => {
  const { onAskManager, onOpenThread } = render();
  expect(container.textContent).toMatch(
    /Agents working60%.*Waiting on you, avoidable10% · 1 pause.*Waiting on you, needed20% · 2 pauses.*Other waiting10%.*What went wrong1.*Nightly export.*What broke: The export wrote empty files\..*Blast radius: Two scheduled runs.*Mess report · acme\/app.*Shipped1.*Faster uploads.*Merged · acme\/app · 3 turns · 1 review round.*Finished without shipping1.*Slow login.*It recovered on its own\..*No change · 1 turn.*42 alerts sorted automatically, 8s each\. 3 became tasks/,
  );
  await press("Open chat for Nightly export");
  expect(onOpenThread).toHaveBeenCalledWith({ environmentId, threadId });
  expect(button("Open chat for Faster uploads")).toBeUndefined();
  await press("Open pull request 8: Faster uploads");
  expect(openLink).toHaveBeenCalledWith("https://github.com/acme/app/pull/8", "pull-request");

  await press("Ask Factory Manager about Nightly export");
  expect(onAskManager).toHaveBeenLastCalledWith(
    expect.stringContaining("What broke: The export wrote empty files."),
  );
  await press("Ask Factory Manager");
  expect(onAskManager).toHaveBeenLastCalledWith(expect.stringContaining(digest.plainText));
});

it("answers a mess that still waits in place of its row", () => {
  render({ renderOpenMess: (mess) => <p>{`Decide: ${mess.title}`}</p> });
  expect(container.textContent).toContain("Decide: Nightly export");
  expect(button("Open chat for Nightly export")).toBeUndefined();
  unmount();

  // An emergency or a rollback has nothing to answer here, even while its task waits.
  query.current = {
    data: { ...digest, messesAndAlerts: [{ ...digest.messesAndAlerts[0]!, kind: "emergency" }] },
  };
  render({ renderOpenMess: (mess) => <p>{`Decide: ${mess.title}`}</p> });
  expect(container.textContent).not.toContain("Decide:");
  expect(button("Open chat for Nightly export")).toBeDefined();
});

it("shows and copies the plain text, and asks for the window picked", async () => {
  const { onWindowHours } = render();
  expect(digestQuery).toHaveBeenLastCalledWith({ environmentId, input: { windowHours: 24 } });
  expect(container.textContent).not.toContain(digest.plainText);
  await press("View as text");
  expect(container.textContent).toContain(digest.plainText);
  expect(container.textContent).not.toContain("Agents working");
  await press("Copy text");
  expect(copy).toHaveBeenCalledWith(digest.plainText, expect.anything());
  expect(button("Copied")).toBeDefined();

  await press("7d");
  expect(onWindowHours).toHaveBeenCalledWith(168);
});

it("retries a failed load, and holds questions while the Factory Manager chat loads", async () => {
  const refresh = vi.fn();
  query.current = { error: "The connection dropped.", refresh };
  render();
  expect(container.textContent).toContain("The connection dropped.");
  await press("Retry");
  expect(refresh).toHaveBeenCalledOnce();
  unmount();

  query.current = { data: digest };
  render({ askBusy: true });
  expect(button("Ask Factory Manager")?.disabled).toBe(true);
  expect(button("Ask Factory Manager about Slow login")?.disabled).toBe(true);
});
