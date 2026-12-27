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

vi.mock("react-native", () => ({ Pressable: Native, ScrollView: Native, View: Native }));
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
vi.mock("./FactoryTurns", () => ({
  PullRequestLink: ({ task }: { task: { prUrl: string | null; prNumber: number | null } }) =>
    task.prUrl ? <button onClick={() => openLink()}>{`PR #${task.prNumber}`}</button> : null,
}));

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

function render(props: { askBusy?: boolean } = {}) {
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
        {...props}
      />,
    ),
  );
  return { onAskManager, onOpenThread };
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

it("leads with the mess, then flow, shipped work, ops and the glance count", async () => {
  const { onAskManager, onOpenThread } = render();
  expect(container.textContent).toMatch(
    /1 mess needs attention.*Mess Report.*The export wrote empty files\..*Two scheduled runs.*Flow Efficiency.*Active60%.*Human Wait30%.*Necessary 20% · 2 pauses.*Avoidable 10% · 1 pause.*Other Wait10%.*Faster uploads.*3 turns · 1 review round.*Slow login.*No change.*It recovered on its own\..*Stage-1 Glance: 42 classified · p50 8s · 3 escalated/,
  );
  await press("Open chat for Nightly export");
  expect(onOpenThread).toHaveBeenCalledWith({ environmentId, threadId });
  expect(button("Open chat for Faster uploads")).toBeUndefined();

  await press("Ask Factory Manager about Nightly export");
  expect(onAskManager).toHaveBeenLastCalledWith(
    expect.stringContaining("What broke: The export wrote empty files."),
  );
  await press("Ask Factory Manager");
  expect(onAskManager).toHaveBeenLastCalledWith(expect.stringContaining(digest.plainText));
});

it("shows and copies the plain text, and asks for the window picked", async () => {
  render();
  expect(container.textContent).not.toContain(digest.plainText);
  await press("View as text");
  expect(container.textContent).toContain(digest.plainText);
  expect(container.textContent).not.toContain("Flow Efficiency");
  await press("Copy text");
  expect(copy).toHaveBeenCalledWith(digest.plainText, expect.anything());
  expect(button("Copied")).toBeDefined();

  await press("7d");
  expect(digestQuery).toHaveBeenLastCalledWith({ environmentId, input: { windowHours: 168 } });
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
