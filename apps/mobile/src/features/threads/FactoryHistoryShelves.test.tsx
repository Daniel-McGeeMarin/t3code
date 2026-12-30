// oxlint-disable t3code/no-mock-soup-in-tests -- The native shelves are exercised with the existing DOM test harness.
import { focusTime, type FocusLineupHistoryRow } from "@t3tools/client-runtime/state/focus";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FactoryGraphNode } from "@t3tools/contracts/factory";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { FactoryReaddResult } from "./useFactoryRoster";

const { Native, inputs, navigate, searchTasks, query } = vi.hoisted(() => ({
  Native: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
    accessibilityState,
    accessibilityRole,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    accessibilityState?: { busy?: boolean; checked?: boolean; expanded?: boolean };
    accessibilityRole?: string;
  }) =>
    onPress ? (
      <button
        role={accessibilityRole === "radio" ? "radio" : undefined}
        aria-label={accessibilityLabel}
        aria-busy={accessibilityState?.busy === true}
        aria-checked={accessibilityState?.checked}
        disabled={disabled}
        onClick={onPress}
      >
        {children}
      </button>
    ) : (
      <div aria-label={accessibilityLabel}>{children}</div>
    ),
  /** Each mounted search box's change handler, by its label. */
  inputs: new Map<string, (value: string) => void>(),
  navigate: vi.fn(),
  searchTasks: vi.fn(
    (request: {
      environmentId: string;
      input: { q?: string; status?: string; cursor?: string };
    }) => ({ request }),
  ),
  query: { current: (_atom: unknown): object => ({}) },
}));

vi.mock("react-native", () => ({ Pressable: Native, View: Native }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate }) }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <span className={className}>{children}</span>
  ),
  AppTextInput: (props: { accessibilityLabel: string; onChangeText: (value: string) => void }) => {
    inputs.set(props.accessibilityLabel, props.onChangeText);
    return <input aria-label={props.accessibilityLabel} readOnly />;
  },
}));
vi.mock("./thread-list-items", () => ({
  ThreadShelfButton: (props: {
    label: string;
    count: string | null;
    expanded: boolean;
    onToggle: () => void;
  }) => (
    <button aria-label={props.label} aria-expanded={props.expanded} onClick={props.onToggle}>
      {props.label} {props.count}
    </button>
  ),
}));
vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => Date.UTC(2026, 5, 2) }));
vi.mock("../../state/focus", () => ({ focusEnvironment: { searchTasks } }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => ({
    data: null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
    ...(atom === null ? {} : query.current(atom)),
  }),
}));

import { FactoryLogsShelf, LineupHistoryShelf } from "./FactoryHistoryShelves";

const factory = EnvironmentId.make("factory");
const laptop = EnvironmentId.make("laptop");
const AT = "2026-06-02T00:00:00.000Z";
const WHEN = focusTime(AT, true);

const history = (nodeId: string, overrides: Partial<FocusLineupHistoryRow> = {}) =>
  ({
    nodeId,
    title: `Task ${nodeId}`,
    state: "ready",
    factoryEnvironmentId: factory,
    environmentId: laptop,
    firstAddedAt: AT,
    lastAddedAt: AT,
    lastRemovedAt: AT,
    lastReason: "removed",
    lastActivityAt: AT,
    updatedAt: AT,
    revision: 1,
    ...overrides,
  }) satisfies FocusLineupHistoryRow;

let container: HTMLElement;
let unmount: () => void;

function render(node: ReactNode) {
  const root = createRoot(container);
  unmount = () => act(() => root.unmount());
  act(() => root.render(node));
  return (next: ReactNode) => act(() => root.render(next));
}
/** A button by its accessibility label, or by its text when it has none. */
const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === label,
  ) ?? null;
const press = (label: string) => act(async () => button(label)!.click());
/** The words a search set apart, in reading order. */
const highlighted = () =>
  [...container.querySelectorAll("span.font-t3-bold")].map((part) => part.textContent);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  container = document.createElement("div");
  inputs.clear();
  navigate.mockReset();
  searchTasks.mockClear();
  query.current = () => ({});
});
afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function lineup(
  rows: readonly FocusLineupHistoryRow[],
  options: { expanded?: boolean; canOperate?: boolean } = {},
) {
  const onOpenThread = vi.fn();
  const onReadd = vi.fn<(row: FocusLineupHistoryRow) => Promise<FactoryReaddResult>>();
  render(
    <LineupHistoryShelf
      rows={rows}
      fallbackEnvironmentId={factory}
      pane="screen"
      expanded={options.expanded ?? true}
      onToggle={vi.fn()}
      onReadd={onReadd}
      onOpenThread={onOpenThread}
      canOperate={() => options.canOperate ?? true}
    />,
  );
  return { onOpenThread, onReadd };
}

it("keeps Lineup history to its count until opened, then explains an empty one", () => {
  lineup([history("a"), history("b")], { expanded: false });
  expect(button("Lineup history")?.textContent).toBe("Lineup history (2)");
  expect(container.textContent).not.toContain("Task a");
  unmount();

  lineup([]);
  expect(container.textContent).toContain(
    "Tasks that leave your lineup appear here so you can reopen or re-add them anytime.",
  );
});

it("lists each task with its pill and opens its chat, or its Factory page without one", async () => {
  const threadId = ThreadId.make("thread-1");
  const { onOpenThread } = lineup([
    history("a", { landmark: "Billing fix", state: "done", doneOutcome: "merged", threadId }),
    history("b", { state: "waiting_human", lastReason: "added" }),
  ]);
  expect(container.textContent).toContain("DoneMerged");
  // A finished task is reopened from its chat, never re-added.
  expect(button("Re-add to lineup: Billing fix")).toBeNull();

  await press(`Billing fix, Done, Merged, ${WHEN}`);
  expect(onOpenThread).toHaveBeenCalledWith(
    expect.objectContaining({ environmentId: laptop, threadId }),
  );
  await press(`Task b, Needs you, ${WHEN}`);
  expect(navigate).toHaveBeenCalledWith("TaskGraph", {
    environmentId: factory,
    nodeId: "b",
    explicit: true,
  });
});

it("offers a search only once the history is long, and says when nothing matches", async () => {
  const rows = Array.from({ length: 7 }, (_, index) => history(`${index}`));
  lineup(rows.slice(0, 6));
  expect(inputs.has("Search lineup history")).toBe(false);
  unmount();

  lineup(rows);
  await act(async () => inputs.get("Search lineup history")!("task 6"));
  expect(container.querySelectorAll('button[aria-label^="Re-add to lineup"]')).toHaveLength(1);
  await act(async () => inputs.get("Search lineup history")!("nothing"));
  expect(container.textContent).toContain("No Factory tasks match.");
});

it("ranks a lineup search across words, typos and hidden fields, and shows what matched", async () => {
  lineup([
    ...Array.from({ length: 6 }, (_, index) => history(`${index}`)),
    history("cache", {
      title: "Warm the build cache",
      landmark: "Cache warmup",
      starterPrompt: "Measure the cold start before changing the snapshot loader.",
    }),
    history("flaky", { title: "Fix the flaky login test" }),
  ]);
  const type = (text: string) => act(async () => inputs.get("Search lineup history")!(text));
  const titles = () =>
    [...container.querySelectorAll('button[aria-label^="Re-add to lineup: "]')].map((action) =>
      action.getAttribute("aria-label")!.slice("Re-add to lineup: ".length),
    );

  // Words in any order, one of them misspelled.
  await type("test flakey");
  expect(titles()).toEqual(["Fix the flaky login test"]);
  expect(highlighted()).toEqual(["flaky", "test"]);

  // A match outside the title says where it is.
  await type("snapshot loader");
  expect(titles()).toEqual(["Cache warmup"]);
  expect(container.textContent).toContain(
    "Starter prompt: Measure the cold start before changing the snapshot loader.",
  );
  expect(highlighted()).toEqual(["snapshot", "loader"]);
  // A screen reader hears the same excerpt after the row's status.
  expect(
    [...container.querySelectorAll("button")].some((row) =>
      /^Cache warmup, .*, Starter prompt: Measure the cold start/.test(
        row.getAttribute("aria-label") ?? "",
      ),
    ),
  ).toBe(true);

  // The best title match leads.
  await type("task 3");
  expect(titles()[0]).toBe("Task 3");
});

it("re-adds one task at a time and shows a refusal on the row that asked", async () => {
  const { onReadd } = lineup([history("a", { state: "parked" }), history("b")]);
  let reply!: (result: FactoryReaddResult) => void;
  onReadd.mockReturnValueOnce(
    new Promise((resolve) => {
      reply = resolve;
    }),
  );
  await press("Re-add to lineup: Task a");
  await press("Re-add to lineup: Task a");
  expect(onReadd).toHaveBeenCalledTimes(1);
  expect(onReadd).toHaveBeenCalledWith(expect.objectContaining({ nodeId: "a" }));
  expect(button("Re-add to lineup: Task a")?.getAttribute("aria-busy")).toBe("true");
  expect(button("Re-add to lineup: Task b")?.disabled).toBe(true);

  await act(async () => reply({ ok: false, message: "The lineup is full at 12 tasks." }));
  expect(container.textContent).toContain("The lineup is full at 12 tasks.");
  expect(button("Re-add to lineup: Task b")?.disabled).toBe(false);

  // A retry clears the old refusal before it is answered.
  onReadd.mockResolvedValueOnce({ ok: true });
  await press("Re-add to lineup: Task a");
  expect(container.textContent).not.toContain("The lineup is full");
});

it("cannot re-add on a Factory this device may not operate", () => {
  lineup([history("a")], { canOperate: false });
  expect(button("Re-add to lineup: Task a")?.disabled).toBe(true);
});

const node = (id: string, overrides: Partial<FactoryGraphNode> = {}) =>
  ({
    id,
    title: `Log ${id}`,
    status: "running",
    state: "running",
    triageState: "placed",
    threadId: null,
    environmentId: null,
    doneAt: null,
    updatedAt: AT,
    ...overrides,
  }) as unknown as FactoryGraphNode;

function logs(expanded: boolean) {
  const onOpenThread = vi.fn();
  const shelf = (open: boolean) => (
    <FactoryLogsShelf
      environmentId={factory}
      pane="sidebar"
      expanded={open}
      onToggle={vi.fn()}
      onOpenThread={onOpenThread}
    />
  );
  const rerender = render(shelf(expanded));
  return { onOpenThread, setExpanded: (open: boolean) => rerender(shelf(open)) };
}
const lastSearch = () => searchTasks.mock.calls.at(-1)![0];

it("asks the server for nothing while Factory logs is collapsed", () => {
  const { setExpanded } = logs(false);
  act(() => vi.advanceTimersByTime(1_000));
  expect(searchTasks).not.toHaveBeenCalled();
  expect(inputs.has("Search factory logs")).toBe(false);
  expect(button("Factory logs")?.textContent).toBe("Factory logs ");

  setExpanded(true);
  expect(lastSearch()).toEqual({
    environmentId: factory,
    input: { environmentId: factory, status: "all", domain: "factory", q: "", limit: 20 },
  });
});

it("searches after a pause in typing and filters by status", async () => {
  logs(true);
  await act(async () => inputs.get("Search factory logs")!(" flaky "));
  act(() => vi.advanceTimersByTime(199));
  expect(lastSearch().input.q).toBe("");
  act(() => vi.advanceTimersByTime(1));
  expect(lastSearch().input.q).toBe("flaky");

  expect(
    [...container.querySelectorAll('[role="radio"]')].map((chip) => [
      chip.textContent,
      chip.getAttribute("aria-checked"),
    ]),
  ).toEqual([
    ["All", "true"],
    ["Done", "false"],
    ["Active", "false"],
  ]);
  await act(async () =>
    container.querySelectorAll<HTMLButtonElement>('[role="radio"]')[2]!.click(),
  );
  expect(lastSearch().input).toMatchObject({ status: "open", q: "flaky" });
});

it("lists Stage-1 glances only while the telemetry toggle is on", async () => {
  logs(true);
  expect(lastSearch().input).not.toHaveProperty("includeTelemetry");
  await press("Telemetry / Glances");
  expect(button("Telemetry / Glances")?.getAttribute("aria-checked")).toBe("true");
  expect(lastSearch().input).toMatchObject({ status: "all", includeTelemetry: true });
  await press("Telemetry / Glances");
  expect(button("Telemetry / Glances")?.getAttribute("aria-checked")).toBe("false");
});

it("opens a log row's chat first, with Factory one tap away, and pages on request", async () => {
  const threadId = ThreadId.make("thread-9");
  // A settled request answers with the same page object on every render.
  const first = {
    items: [node("a", { threadId, environmentId: laptop }), node("b", { state: "done" })],
    total: 3,
    nextCursor: "page-2",
  };
  const second = { items: [node("c", { lane: "repair" })], total: 3, nextCursor: null };
  query.current = (atom) => ({
    data: (atom as { request: { input: { cursor?: string } } }).request.input.cursor
      ? second
      : first,
  });
  const { onOpenThread } = logs(true);
  expect(button("Factory logs")?.textContent).toBe("Factory logs (3)");

  await press(`Log a, Running, ${WHEN}`);
  expect(onOpenThread).toHaveBeenCalledWith(
    expect.objectContaining({ environmentId: laptop, threadId }),
  );
  expect(navigate).not.toHaveBeenCalled();
  await press("Open in Factory: Log a");
  const inFactory = (nodeId: string) => [
    "TaskGraph",
    { environmentId: factory, nodeId, explicit: true },
  ];
  expect(navigate.mock.calls).toEqual([inFactory("a")]);
  // Without a chat the row itself goes to Factory, so it needs no second button.
  expect(button("Open in Factory: Log b")).toBeNull();
  await press(`Log b, Done, ${WHEN}`);
  expect(navigate.mock.calls).toEqual([inFactory("a"), inFactory("b")]);

  await press("Show more");
  expect(lastSearch().input.cursor).toBe("page-2");
  expect(button(`Log c, Running, repair, ${WHEN}`)).not.toBeNull();
  expect(button(`Log a, Running, ${WHEN}`)).not.toBeNull();
  expect(button("Show more")).toBeNull();
});

it("explains each log search hit and opens the chat it was found in", async () => {
  const worker = ThreadId.make("thread-worker");
  const earlier = ThreadId.make("thread-earlier-turn");
  // The server ranks the whole log: a title match first, chat and ledger hits last.
  const found = {
    items: [
      node("title", { title: "Raise the upload quota", state: "done" }),
      node("brief", { description: "Ask for a larger quota before the nightly run." }),
      node("user", { threadId: worker, environmentId: laptop }),
      node("agent"),
      node("ledger"),
    ],
    total: 5,
    nextCursor: null,
    matches: {
      user: {
        source: "user",
        label: "You",
        snippet: "raise the quota before the rerun",
        threadId: earlier,
      },
      agent: {
        source: "assistant",
        label: "Assistant",
        snippet: "the quota was the limit",
        threadId: worker,
        environmentId: laptop,
      },
      ledger: { source: "ledger", label: "Decision", snippet: "Keep the quota at ten" },
    },
  };
  query.current = (atom) =>
    (atom as { request: { input: { q?: string } } }).request.input.q === "quota"
      ? { data: found }
      : {};
  const { onOpenThread } = logs(true);
  await act(async () => inputs.get("Search factory logs")!("quota"));
  await act(async () => vi.advanceTimersByTime(200));

  const rows = [...container.querySelectorAll("button")]
    .map((row) => row.getAttribute("aria-label") ?? "")
    .filter((label) => label.includes(`, ${WHEN}`));
  expect(rows).toEqual([
    `Raise the upload quota, Done, ${WHEN}`,
    `Log brief, Running, ${WHEN}, Brief: Ask for a larger quota before the nightly run.`,
    `Log user, Running, ${WHEN}, You: raise the quota before the rerun`,
    `Log agent, Running, ${WHEN}, Agent: the quota was the limit`,
    `Log ledger, Running, ${WHEN}, Decision: Keep the quota at ten`,
  ]);
  // The title match needs no excerpt. Every other row shows its own, with the word set apart.
  expect(container.textContent).toContain("Brief: Ask for a larger quota");
  expect(container.textContent).toContain("You: raise the quota before the rerun");
  expect(container.textContent).toContain("Agent: the quota was the limit");
  expect(container.textContent).toContain("Decision: Keep the quota at ten");
  expect(highlighted()).toEqual(["quota", "quota", "quota", "quota", "quota"]);

  // A chat hit opens the chat it was found in, which here is an earlier turn than the task's own.
  await press(rows[2]!);
  expect(onOpenThread).toHaveBeenLastCalledWith({
    kind: "thread",
    environmentId: factory,
    threadId: earlier,
  });
  await press(rows[3]!);
  expect(onOpenThread).toHaveBeenLastCalledWith({
    kind: "thread",
    environmentId: laptop,
    threadId: worker,
  });
  expect(navigate).not.toHaveBeenCalled();
  // The task itself stays one tap away, and a hit that names no chat opens the task.
  await press("Open in Factory: Log user");
  await press(rows[4]!);
  expect(navigate.mock.calls.map(([, target]) => target.nodeId)).toEqual(["user", "ledger"]);
});

it("offers a retry when the logs fail to load", async () => {
  const refresh = vi.fn();
  query.current = () => ({ error: "The environment request failed.", refresh });
  logs(true);
  expect(container.textContent).not.toContain("No Factory tasks match.");
  await press("Retry");
  expect(refresh).toHaveBeenCalledOnce();
});
