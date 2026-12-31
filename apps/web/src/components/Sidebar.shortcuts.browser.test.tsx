import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { AuthStandardClientScopes, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  type FactoryBoard,
  type FactoryIncident,
  type FactoryLineupHistoryItem,
  type FactoryOpsStrip,
  type FactoryTurn,
} from "@t3tools/contracts/factory";
import { DEFAULT_KEYBINDINGS, compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { ServerSettingsError, type ServerSettings } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { setSidebarFocus } from "~/hooks/useFocusPreference";
import {
  answerRpc,
  dispatchedCommands,
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  publishServerSettings,
  publishThreadRing,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import {
  ask,
  choice,
  data,
  historicalDecision,
  focusTime,
  decisionData,
  threadId,
  threads,
} from "../../test/focusFixture";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { closeThreadFind, useThreadFindStore } from "./chat/threadFindStore";
import { openCommandPalette } from "../commandPaletteBus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSession } from "../state/session";
import { focusEnvironment } from "../state/focus";
import { startThreadNotifications } from "./ThreadNotificationCoordinator";
import { DraftId, readComposerDraftPrompt, useComposerDraftStore } from "../composerDraftStore";
import { graphApi, graphTask } from "../../test/graphFixture";
import { openFocus } from "../../test/openFocus";
import { WarRoomAllClear, WarRoomCoveragePill } from "./watch/WarRoom";
import "~/index.css";
import { openApp } from "../../test/openApp";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("keeps custom thread shortcuts working after the composer takes focus", async () => {
  const first = threadWithHistory("thread-a", 1);
  const second = threadWithHistory("thread-b", 1);
  const third = threadWithHistory("thread-c", 1);
  const threads = [first, second, third];
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+shift+]", command: "thread.next", when: "!previewFocus && !previewOpen" },
    { key: "mod+1", command: "thread.jump.1", when: "!previewFocus" },
    { key: "ctrl+e", command: "thread.next", when: "!terminalFocus" },
    { key: "ctrl+q", command: "thread.previous", when: "!terminalFocus" },
  ]);
  using _environment = installFakeEnvironment(threads, { keybindings });
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  await page.viewport(1400, 900);
  const path = (id: string) => `/${ENVIRONMENT_ID}/${id}`;
  await using app = await openApp(path(first.id));
  const composer = page.getByTestId("composer-editor");
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}e{/Control}");
  await vi.waitFor(() => expect(app.router.history.location.pathname).toBe(path(second.id)));
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}e{/Control}");
  await vi.waitFor(() => expect(app.router.history.location.pathname).toBe(path(third.id)));
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}q{/Control}");
  await vi.waitFor(() => expect(app.router.history.location.pathname).toBe(path(second.id)));

  const input = document.createElement("input");
  document.body.append(input);
  using _input = { [Symbol.dispose]: () => input.remove() };
  for (const attribute of ["data-keybinding-capture", "data-terminal-owner"]) {
    input.setAttribute(attribute, attribute === "data-terminal-owner" ? "drawer" : "");
    input.focus();
    await userEvent.keyboard("{Control>}e{/Control}");
    expect(app.router.history.location.pathname).toBe(path(second.id));
    input.removeAttribute(attribute);
  }

  // A focused widget that claims a thread jump (the SSH host suggestions) keeps it.
  input.addEventListener("keydown", (event) => event.stopPropagation());
  input.focus();
  await userEvent.keyboard("{Meta>}1{/Meta}");
  expect(app.router.history.location.pathname).toBe(path(second.id));
});

const environmentId = ENVIRONMENT_ID;
const roomy = { settings: { factoryRoster: { size: 12, locked: [], benched: [], emptySlots: 0 } } };
const factoryBoard = (...lineup: string[]) => ({ needsYou: [], running: [], lineup });
const linkThread = ({ id }: Pick<(typeof threads)[number], "id">) => ({
  threadId: id,
  nodeId: id,
  mode: "ship" as const,
  phase: null,
});
const linkedBoard = (members = threads) => ({
  ...data(),
  taskLinks: members.map(linkThread),
  factoryBoard: factoryBoard(...members.map(({ id }) => id)),
});
const withoutRequest = threads.filter((_, i) => i !== 1);
const lineupHeader = () => page.getByRole("button", { name: /^Lineup\s*\d/ }).first();
const refresh = () => appAtomRegistry.refresh(focusEnvironment.board(environmentId));

// The native sidebar ignores pointer presses for 500ms after a row moves under the cursor.
function afterSidebarShift() {
  const now = performance.now.bind(performance);
  return vi.spyOn(performance, "now").mockImplementation(() => now() + 501);
}

it("distinguishes first load, offline, signed out, empty and unsupported on a 208px sidebar", async () => {
  let code = 503;
  const waiting = Promise.withResolvers<void>();
  let board = { ...data(), factoryThreadIds: threads.map((thread) => thread.id) };
  await using screen = await openFocus(
    208,
    {
      focusApi: async () => {
        await waiting.promise;
        return Response.json(code === 200 ? board : { error: "Unavailable" }, { status: code });
      },
    },
    threads.map((thread) => ({ ...thread, isFactory: false })),
  );
  const needs = page.getByRole("button", { name: /^Needs you/ });
  const lineupShelf = () =>
    sidebarOf(screen).querySelector('[data-sidebar-row="shelf:focus-now"]')?.textContent;
  await vi.waitFor(() => expect(lineupShelf()).toBe("Lineup"));
  await expect.element(needs).not.toBeInTheDocument();
  waiting.resolve();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect.element(retry).toBeVisible();
  expect(lineupShelf()).toContain("Offline");
  await expect.element(needs).not.toBeInTheDocument();
  await expect
    .element(page.getByText("Your lineup is empty. Pick a task in Factory."))
    .not.toBeInTheDocument();
  code = 401;
  await retry.click();
  await expect.element(page.getByText("Sign in", { exact: true }).first()).toBeVisible();
  code = 200;
  refresh();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup0/4");
  await expect.element(page.getByRole("button", { name: /Fill empty slots/ })).toHaveLength(4);
  const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  expect(sidebar.getBoundingClientRect().width).toBe(208);
  expect(sidebar.querySelector('[data-lineup-state="needs_you"]')).toBeNull();
  // Requests outside the lineup count toward the line into Factory, with no shelf of their own.
  await expect.element(button("8 more tasks in Factory")).toBeVisible();
  await expect.element(needs).not.toBeInTheDocument();
  expect(sidebar.querySelectorAll('[data-focus-badge="needs_you"]')).toHaveLength(0);
  // The sidebar's resize handle intentionally extends past its right edge.
  const bounds = sidebar.getBoundingClientRect();
  for (const row of sidebar.querySelectorAll<HTMLElement>(
    '[data-sidebar-row], [data-slot="toggle-group"]',
  )) {
    const rect = row.getBoundingClientRect();
    expect(rect.right).toBeLessThanOrEqual(bounds.right);
    expect(rect.left).toBeGreaterThanOrEqual(bounds.left);
  }
  board = {
    ...board,
    factoryThreadIds: [],
    needsYou: [],
    activeSlots: { ...board.activeSlots, items: [], used: 0 },
  };
  refresh();
  await expect
    .element(page.getByText("Your lineup is empty. Pick a task in Factory."))
    .toBeVisible();
  await expect.element(needs).not.toBeInTheDocument();
  code = 404;
  refresh();
  await expect.element(page.getByText("Factory", { exact: true })).not.toBeInTheDocument();
  await expect.element(page.getByText(threads[1]!.title, { exact: true }).first()).toBeVisible();
  code = 200;
  board = { ...data(), factoryThreadIds: threads.map((thread) => thread.id) };
  refresh();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup0/4");
  await expect.element(needs).not.toBeInTheDocument();
});

it("isolates Lineup Done from row gestures and shows the Factory rejection once", async () => {
  const subject = threadWithHistory("pending-review", 1);
  const { focusApi, state } = graphApi();
  const board = data();
  state.board = {
    ...board,
    factoryBoard: factoryBoard("release"),
    needsYou: [],
    activeSlots: { ...board.activeSlots, items: [] },
    taskLinks: [
      { threadId: subject.id, nodeId: "release", mode: "ship", domain: "factory", phase: null },
    ],
  };
  const actions: unknown[] = [];
  const api = async (request: Request) => {
    if (!new URL(request.url).pathname.endsWith("/graph/action")) return focusApi(request);
    actions.push(await request.json());
    return Response.json({ error: "Operator approval required." }, { status: 409 });
  };
  await using _screen = await openFocus(268, { focusApi: api }, [subject], subject.id);
  refresh();
  using _clock = afterSidebarShift();
  const done = button("Mark done and remove from lineup");
  await expect.element(done).toBeInTheDocument();
  const row = done.element().closest("[data-thread-item]")!;
  await userEvent.hover(row);
  const onPress = vi.fn();
  document.addEventListener("pointerdown", onPress);
  try {
    await done.click();
  } finally {
    document.removeEventListener("pointerdown", onPress);
  }
  expect(onPress).not.toHaveBeenCalled();
  await expect
    .element(page.getByText("Operator approval required.", { exact: true }))
    .toBeVisible();
  expect(actions).toEqual([{ action: "done", environmentId, nodeId: "release" }]);
  await expect.element(lineupHeader()).toHaveTextContent("Lineup1/4");
});

it.each(["Unlock from roster", "Unlock & settle"])(
  "keeps a completed lock visible until %s",
  async (action) => {
    // An unanswered command in an earlier scenario holds later commands on the same thread.
    const subject = threadWithHistory(
      action === "Unlock & settle" ? "finish-settle" : "finish-unlock",
      1,
    );
    const threadId = subject.id;
    const { focusApi, state } = graphApi();
    const board = data();
    state.board = {
      ...board,
      factoryBoard: factoryBoard("release"),
      needsYou: [],
      activeSlots: { ...board.activeSlots, items: [] },
      taskLinks: [
        { threadId, nodeId: "release", mode: "ship", domain: "factory", phase: "completed" },
      ],
    };
    await using screen = await openFocus(
      268,
      { acceptCommands: true, focusApi },
      [subject],
      threadId,
    );
    refresh();
    await expect.element(page.getByText("Task done", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Task is finished", { exact: true })).toBeVisible();
    await expect.element(button("Unlock & settle")).toBeEnabled();
    await button(action).click();
    await expect.element(button("Unlock from roster")).not.toBeInTheDocument();
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threadId}`);
    await vi.waitFor(() =>
      expect(state.actions).toMatchObject([
        { action: "set_lineup", before: ["release"], after: [] },
      ]),
    );
    const settlements = () =>
      dispatchedCommands().filter((command) => command.type === "thread.settle");
    if (action === "Unlock & settle")
      await vi.waitFor(() => expect(settlements()).toMatchObject([{ threadId }]));
    else expect(settlements()).toEqual([]);
  },
);

const chat = (name: string, title: string) => ({
  ...threadWithHistory(name, 1),
  title,
  isFactory: false,
});
const managerSlot = (root: HTMLElement) =>
  root.querySelector<HTMLElement>("[data-factory-manager-slot]")!;
const isAbove = (upper: Element, lower: Element) =>
  Boolean(upper.compareDocumentPosition(lower) & Node.DOCUMENT_POSITION_FOLLOWING);
const menuItem = (name: string) => page.getByRole("menuitem", { name, exact: true });
/** Answers settings writes as the server does, and keeps each patch. */
const recordSettings = (patches: Array<Partial<ServerSettings>>) =>
  answerRpc("server.updateSettings", (input: { patch: Partial<ServerSettings> }) => {
    patches.push(input.patch);
    return Effect.succeed(publishServerSettings(input.patch));
  });

it("offers a new Factory Manager chat above an empty lineup and opens the chat it creates", async () => {
  const open = chat("open-chat", "Weekend plans");
  const scratch = ProjectId.make("project-scratch");
  const patches: Array<Partial<ServerSettings>> = [];
  using _save = recordSettings(patches);
  using _scratch = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: scratch }),
  );
  await using screen = await openFocus(
    268,
    {
      acceptCommands: true,
      focusApi: () => Response.json(quietBoard()),
      extraProjects: [{ id: scratch, title: "scratch" }],
      scratchWorkspaceRoot: "/workspace/scratch",
    },
    [open],
    open.id,
  );
  const root = sidebarOf(screen);
  const empty = page.getByText("Your lineup is empty. Pick a task in Factory.");
  await expect.element(empty).toBeVisible();
  const create = button("New Factory Manager chat");
  await expect.element(create).toBeVisible();
  expect(managerSlot(root).dataset.factoryManagerSlot).toBe("empty");
  expect(isAbove(managerSlot(root), empty.element())).toBe(true);

  await create.click();
  await vi.waitFor(() => expect(patches).toHaveLength(1));
  const created = dispatchedCommands().filter((command) => command.type === "thread.create");
  expect(created).toMatchObject([{ projectId: scratch, title: "Factory Manager" }]);
  // A normal chat: the Factory would otherwise file it as a task thread.
  expect(created[0]).not.toHaveProperty("isFactory");
  const threadId = created[0]!.threadId;
  expect(patches).toEqual([{ factoryManagerThread: { environmentId, threadId } }]);
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threadId}`),
  );
  await expect
    .element(button("Factory Manager: Factory Manager"))
    .toHaveAttribute("aria-current", "page");
  expect(managerSlot(root).dataset.factoryManagerSlot).toBe("occupied");
  // Still an empty lineup: the manager is no lineup member.
  await expect.element(empty).toBeVisible();
});

it("discards one unused Factory Manager chat when a double click meets a failed save", async () => {
  const open = chat("open-chat", "Weekend plans");
  using _save = answerRpc("server.updateSettings", () =>
    Effect.fail(
      new ServerSettingsError({ settingsPath: "settings.json", operation: "write-file" }),
    ),
  );
  await using screen = await openFocus(
    268,
    { acceptCommands: true, focusApi: () => Response.json(quietBoard()) },
    [open],
    open.id,
  );
  const create = button("New Factory Manager chat");
  await expect.element(create).toBeVisible();
  const target = create.element() as HTMLButtonElement;
  target.click();
  target.click();
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.delete")).toHaveLength(
      1,
    ),
  );
  const created = dispatchedCommands().filter((command) => command.type === "thread.create");
  expect(created).toHaveLength(1);
  expect(dispatchedCommands()).toContainEqual(
    expect.objectContaining({
      type: "thread.delete",
      threadId: created[0]!.threadId,
      onlyIfUnused: true,
    }),
  );
  expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${open.id}`);
  await expect.element(create).toBeEnabled();
});

it("keeps the slotted chat out of Chats until it is replaced or removed, and never offers the slot to a Factory task", async () => {
  const manager = chat("manager-chat", "Ops desk");
  const other = chat("other-chat", "Side quest");
  const task = { ...threadWithHistory("factory-task", 1), title: "Ship importer" };
  const patches: Array<Partial<ServerSettings>> = [];
  using _save = recordSettings(patches);
  // The tab is remembered across scenarios, and this one visits Chats.
  using _tab = { [Symbol.dispose]: () => setSidebarFocus(true) };
  await using screen = await openFocus(
    268,
    {
      focusApi: () =>
        Response.json({
          ...quietBoard(),
          factoryBoard: factoryBoard("release"),
          taskLinks: [
            { threadId: task.id, nodeId: "release", mode: "ship", domain: "factory", phase: null },
          ],
        }),
      settings: { factoryManagerThread: { environmentId, threadId: manager.id } },
    },
    [manager, other, task],
    other.id,
  );
  refresh();
  const root = sidebarOf(screen);
  const sidebar = page.elementLocator(root);
  const row = (title: string) => sidebar.getByText(title, { exact: true });
  const slotted = (title: string) =>
    sidebar.getByRole("button", { name: `Factory Manager: ${title}`, exact: true });
  const tab = (name: "Lineup" | "Chat") => sidebar.getByRole("button", { name, exact: true });
  using _clock = afterSidebarShift();

  // Lineup: the manager sits in its slot above the lineup, and is no lineup row.
  await expect.element(slotted("Ops desk")).toBeVisible();
  await expect.element(lineupHeader()).toBeVisible();
  expect(isAbove(managerSlot(root), lineupHeader().element())).toBe(true);
  expect(root.querySelectorAll("[data-factory-manager-slot]")).toHaveLength(1);

  // A Factory task thread has a menu, without the way into the slot.
  await expect.element(row("Ship importer")).toBeVisible();
  await userEvent.click(row("Ship importer"), { button: "right" });
  await expect.element(menuItem("Rename…")).toBeVisible();
  expect(menuItem("Set as Factory Manager").query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.element(menuItem("Rename…")).not.toBeInTheDocument();

  // Chats: the slotted chat is hidden, the other one is listed and can take the slot.
  await tab("Chat").click();
  await expect.element(row("Ops desk")).not.toBeInTheDocument();
  await expect.element(row("Side quest")).toBeVisible();
  const search = page.getByRole("combobox", { name: "Search threads" });
  await search.fill("Ops desk");
  await expect.element(page.getByRole("option", { name: /Ops desk/ })).toBeVisible();
  await search.fill("");
  await userEvent.click(row("Side quest"), { button: "right" });
  await menuItem("Set as Factory Manager").click();
  await vi.waitFor(() =>
    expect(patches).toEqual([{ factoryManagerThread: { environmentId, threadId: other.id } }]),
  );
  // The swap returns the previous manager to Chats.
  await expect.element(row("Ops desk")).toBeVisible();
  await expect.element(row("Side quest")).not.toBeInTheDocument();
  await userEvent.click(row("Ops desk"), { button: "right" });
  await expect.element(menuItem("Set as Factory Manager")).toBeVisible();
  await userEvent.keyboard("{Escape}");

  // Lineup: the new manager holds the slot, and removing it empties the slot.
  await tab("Lineup").click();
  await expect.element(slotted("Side quest")).toBeVisible();
  await sidebar.getByRole("button", { name: "Remove from Factory Manager", exact: true }).click();
  await vi.waitFor(() => expect(patches.at(-1)).toEqual({ factoryManagerThread: null }));
  await expect.element(button("New Factory Manager chat")).toBeVisible();
  await tab("Chat").click();
  await expect.element(row("Side quest")).toBeVisible();
  await expect.element(row("Ops desk")).toBeVisible();
});

const historyItem = (
  nodeId: string,
  title: string,
  minutesAgo: number,
  props: Partial<FactoryLineupHistoryItem> = {},
): FactoryLineupHistoryItem => {
  const at = new Date(Date.parse(focusTime) - minutesAgo * 60_000).toISOString();
  return {
    nodeId,
    title,
    state: "ready",
    autonomy: "auto",
    priority: "p1",
    project: null,
    starterPrompt: null,
    threadId: null,
    environmentId: null,
    firstAddedAt: at,
    lastAddedAt: at,
    lastRemovedAt: at,
    lastReason: "removed",
    lastActivityAt: at,
    updatedAt: at,
    revision: 3,
    ...props,
  };
};
const quietBoard = () => {
  const board = data();
  return {
    ...board,
    needsYou: [],
    activeSlots: { ...board.activeSlots, items: [], used: 0 },
    factoryBoard: factoryBoard(),
  };
};
const sidebarOf = (screen: { container: HTMLElement }) =>
  screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
const rowIds = (root: HTMLElement, attribute: string) =>
  [...root.querySelectorAll(`[${attribute}]`)].map((row) => row.getAttribute(attribute));

it("keeps what left the lineup under Lineup history, reopens it, re-adds it and starts a task from its draft", async () => {
  const { focusApi, state } = graphApi();
  state.board = {
    ...quietBoard(),
    lineupHistory: [
      historyItem("trashed", "Retired importer", 20, { state: "trashed", lastReason: "trashed" }),
      historyItem("brief", "Failover rehearsal", 5, {
        autonomy: "human",
        starterPrompt: "Rehearse the failover with on-call.",
      }),
      historyItem("shipped", "Release notes", 1, {
        state: "done",
        doneOutcome: "merged",
        lastReason: "done",
        threadId: threads[2]!.id,
        environmentId,
      }),
      historyItem("parked", "Cold storage move", 10, { state: "parked", lastReason: "parked" }),
    ],
  };
  await using screen = await openFocus(268, {
    focusApi: async (request) => {
      const response = await focusApi(request);
      const last = state.actions.at(-1);
      // As the server does, list every lineup member as a ready task, so it has a row to sit in.
      if (last?.action === "set_lineup")
        state.board = {
          ...state.board,
          readyTasks: last.after.map((nodeId) => ({
            environmentId,
            nodeId,
            title: nodeId,
            autonomy: "auto" as const,
            priority: "p1",
            unlocksCount: 0,
            mode: "ship" as const,
            starterReady: true,
            project: null,
            deadlineAt: null,
            updatedAt: focusTime,
            revision: 4,
          })),
        };
      return response;
    },
    ...roomy,
  });
  refresh();
  const root = sidebarOf(screen);
  const sidebar = page.elementLocator(root);
  const shelf = sidebar.getByRole("button", { name: /^Lineup history/ });
  await expect.element(shelf).toHaveTextContent("Lineup history(4)");
  await expect.element(shelf).toHaveAttribute("aria-expanded", "false");
  // Factory logs is the last shelf, right below Lineup history, and both start closed.
  expect(
    rowIds(root, "data-sidebar-row")
      .filter((id) => id?.startsWith("shelf:"))
      .slice(-2),
  ).toEqual(["shelf:lineup-history", "shelf:factory-logs"]);
  expect(root.querySelector("[data-lineup-history]")).toBeNull();
  expect(sidebar.getByRole("button", { name: /^Recently done/ }).query()).toBeNull();

  using _clock = afterSidebarShift();
  await shelf.click();
  // Most recently active first, whatever order the server listed them in.
  await vi.waitFor(() =>
    expect(rowIds(root, "data-lineup-history")).toEqual(["shipped", "brief", "parked", "trashed"]),
  );
  const status = (id: string) =>
    root.querySelector<HTMLElement>(`[data-lineup-history="${id}"] [data-task-status]`)!;
  expect(status("shipped").textContent).toBe("Done");
  expect(status("shipped").dataset.taskDetail).toBe("Merged");
  expect(status("brief").textContent).toBe("Removed");
  expect(status("parked").textContent).toBe("Parked");
  expect(status("trashed").textContent).toBe("Trashed");
  // A short history carries no filter box, and a finished task cannot rejoin the lineup.
  expect(sidebar.getByRole("searchbox", { name: "Search lineup history" }).query()).toBeNull();
  expect(root.querySelector('[data-lineup-history-readd="shipped"]')).toBeNull();

  // A parked task returns to the board before it takes a seat.
  await sidebar.getByRole("button", { name: "Re-add to lineup: Cold storage move" }).click();
  await vi.waitFor(() =>
    expect(state.actions).toMatchObject([
      { environmentId, nodeId: "parked", action: "unpark", expectedRevision: 3 },
      { action: "set_lineup", before: [], after: ["parked"] },
    ]),
  );
  await vi.waitFor(() =>
    expect(rowIds(root, "data-lineup-history")).toEqual(["shipped", "brief", "trashed"]),
  );
  // A trashed one is restored, then unparked on the revision the restore produced.
  await sidebar.getByRole("button", { name: "Re-add to lineup: Retired importer" }).click();
  await vi.waitFor(() =>
    expect(state.actions.slice(2)).toMatchObject([
      { environmentId, nodeId: "trashed", action: "restore", expectedRevision: 3 },
      { environmentId, nodeId: "trashed", action: "unpark" },
      { action: "set_lineup", before: ["parked"], after: ["parked", "trashed"] },
    ]),
  );
  expect(state.actions[3]).not.toHaveProperty("expectedRevision");

  // A task with a chat opens that chat.
  await sidebar.getByRole("button", { name: /^Release notes/ }).click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[2]!.id}`),
  );
  // An unstarted task that waits on a person opens as a draft holding its prompt.
  const composer = page.getByTestId("composer-editor");
  await sidebar.getByRole("button", { name: /^Failover rehearsal/ }).click();
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toMatch(/^\/draft\//));
  const draftPath = screen.router.state.location.pathname;
  await expect.element(composer).toHaveTextContent("Rehearse the failover with on-call.");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-factory-task-draft="brief"]')?.textContent).toContain(
      "Failover rehearsal",
    ),
  );
  // Leaving and reopening the task returns to the same draft, with the edit made in it. The edit
  // goes through the draft store: where a keystroke lands in pre-filled text is the editor's
  // business, and not what this covers.
  const edited = "Rehearse the failover with on-call. Start with the database.";
  useComposerDraftStore.getState().setPrompt(DraftId.make(draftPath.split("/").at(-1)!), edited);
  await expect.element(composer).toHaveTextContent(edited);
  await sidebar.getByRole("button", { name: /^Release notes/ }).click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[2]!.id}`),
  );
  await sidebar.getByRole("button", { name: /^Failover rehearsal/ }).click();
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(draftPath));
  await expect.element(composer).toHaveTextContent(edited);

  // Sending approves and starts the task with the edited prompt, then opens the chat it returns.
  const before = state.actions.length;
  await userEvent.click(composer);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(state.actions).toHaveLength(before + 1));
  expect(state.actions.at(-1)).toMatchObject({
    environmentId,
    nodeId: "brief",
    action: "start",
    expectedRevision: 3,
    starterPrompt: edited,
    projectId: expect.any(String),
  });
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[2]!.id}`),
  );
  expect(document.querySelector("[data-factory-task-draft]")).toBeNull();
});

it("logs every Factory task newest first under Factory logs, filters and searches it, and opens its chat or the Graph", async () => {
  const { focusApi, state } = graphApi();
  state.board = quietBoard();
  const searches: URLSearchParams[] = [];
  const live = graphTask("task-live", "Queue analysis", { status: "running" });
  const latest = graphTask("task-latest", "Latest release", { status: "done" });
  const older = graphTask("task-older", "Earlier release", {
    status: "done",
    deliveryStage: "merged",
    lane: "repair",
    threadTitle: "Compiler review",
    threadId: threads[2]!.id,
    environmentId,
  });
  await using screen = await openFocus(268, {
    focusApi: async (request) => {
      const { pathname, searchParams } = new URL(request.url);
      if (!pathname.endsWith("/graph/search")) return focusApi(request);
      searches.push(searchParams);
      const status = searchParams.get("status");
      const query = searchParams.get("q") ?? "";
      const last = searchParams.get("cursor") === "older" || query === "compiler";
      const items = last ? [older] : status === "done" ? [latest] : [live, latest];
      const complete = last || status === "open";
      return Response.json({
        environmentId,
        items: status === "open" ? [live] : items,
        query,
        total: status === "open" || query ? 1 : status === "done" ? 2 : 3,
        nextCursor: complete ? null : "older",
      });
    },
  });
  refresh();
  const root = sidebarOf(screen);
  const sidebar = page.elementLocator(root);
  await expect.element(lineupHeader()).toHaveTextContent("Lineup0/4");
  const shelf = sidebar.getByRole("button", { name: /^Factory logs/ });
  await expect.element(shelf).toHaveAttribute("aria-expanded", "false");
  // A closed shelf asks the server for nothing.
  expect(searches).toHaveLength(0);
  using _clock = afterSidebarShift();
  await shelf.click();
  await expect.element(shelf).toHaveAttribute("aria-expanded", "true");
  const ids = () => rowIds(root, "data-factory-log");
  await vi.waitFor(() => expect(ids()).toEqual(["task-live", "task-latest"]));
  expect(searches[0]!.get("domain")).toBe("factory");
  expect(searches[0]!.get("status")).toBe("all");
  await expect.element(shelf).toHaveTextContent("Factory logs(3)");
  const status = (id: string) =>
    root.querySelector(`[data-factory-log="${id}"] [data-task-status]`)!.textContent;
  expect(status("task-live")).toBe("Running");
  expect(status("task-latest")).toBe("Done");

  await sidebar.getByRole("button", { name: "Show more", exact: true }).click();
  await vi.waitFor(() => expect(ids()).toEqual(["task-live", "task-latest", "task-older"]));
  expect(status("task-older")).toBe("Merged");
  expect(root.querySelector('[data-factory-log="task-older"]')!.textContent).toContain("repair");
  expect(sidebar.getByRole("button", { name: "Show more", exact: true }).query()).toBeNull();

  await sidebar.getByRole("radio", { name: "Done", exact: true }).click();
  await vi.waitFor(() => expect(ids()).toEqual(["task-latest"]));
  expect(searches.at(-1)!.get("status")).toBe("done");
  await sidebar.getByRole("radio", { name: "Active", exact: true }).click();
  await vi.waitFor(() => expect(ids()).toEqual(["task-live"]));
  expect(searches.at(-1)!.get("status")).toBe("open");
  await sidebar.getByRole("radio", { name: "All", exact: true }).click();
  await vi.waitFor(() => expect(ids()).toEqual(["task-live", "task-latest"]));

  // Glances stay out until asked for.
  expect(searches.some((search) => search.has("includeTelemetry"))).toBe(false);
  const telemetry = sidebar.getByRole("button", { name: "Telemetry / Glances", exact: true });
  await telemetry.click();
  await expect.element(telemetry).toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() => expect(searches.at(-1)!.get("includeTelemetry")).toBe("true"));
  await telemetry.click();
  await vi.waitFor(() => expect(ids()).toEqual(["task-live", "task-latest"]));

  // A search that matches only the chat's name says which chat it matched.
  await sidebar.getByRole("searchbox", { name: "Search factory logs" }).fill("compiler");
  await vi.waitFor(() => expect(ids()).toEqual(["task-older"]));
  const hit = sidebar.getByRole("button", { name: /^Earlier release/ });
  expect(hit.element().textContent).toContain("Compiler review");
  // The row opens the task's chat. Its own Graph button opens the task there instead.
  await hit.click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[2]!.id}`),
  );
  await page
    .elementLocator(root.querySelector<HTMLElement>('[data-factory-log="task-older"]')!)
    .getByRole("button", { name: "Open in Factory" })
    .click();
  await vi.waitFor(() =>
    expect(screen.router.state.location).toMatchObject({
      pathname: "/graph",
      search: { env: environmentId, node: "task-older" },
    }),
  );
});

it("shows a task the Factory starts by itself as Queued with no Start, and opens a task that waits on a person as a draft", async () => {
  const { focusApi, state } = graphApi();
  const ready = {
    environmentId,
    priority: "p1",
    unlocksCount: 0,
    mode: "ship" as const,
    domain: "factory" as const,
    starterReady: true,
    project: null,
    deadlineAt: null,
    updatedAt: focusTime,
    revision: 3,
  };
  state.board = {
    ...quietBoard(),
    factoryBoard: factoryBoard("auto-task", "human-task"),
    readyTasks: [
      { ...ready, nodeId: "auto-task", title: "Refresh the cache", autonomy: "auto" as const },
      { ...ready, nodeId: "human-task", title: "Plan the cutover", autonomy: "human" as const },
    ],
  };
  let briefReads = 0;
  await using screen = await openFocus(296, {
    focusApi: async (request) => {
      if (!new URL(request.url).pathname.endsWith("/graph/task")) return focusApi(request);
      briefReads += 1;
      return Response.json({
        environmentId,
        node: graphTask("human-task", "Plan the cutover", {
          starterPrompt: "Draft the cutover plan and list its risks.",
        }),
        edges: [],
      });
    },
  });
  refresh();
  const root = sidebarOf(screen);
  const task = (id: string) => root.querySelector<HTMLElement>(`[data-focus-task="${id}"]`);
  await vi.waitFor(() => {
    expect(task("auto-task")?.querySelector('[data-focus-badge="queued"]')?.textContent).toBe(
      "Queued",
    );
    // No Start: nothing on the row pretends a click would launch it.
    expect(task("auto-task")?.querySelector("[data-sidebar-action-for]")).toBeNull();
    expect(task("auto-task")?.querySelector("[data-focus-task-graph]")).toBeNull();
    expect(task("human-task")?.querySelector("[data-focus-task-graph]")).not.toBeNull();
  });
  expect(page.getByRole("button", { name: "Start Refresh the cache" }).query()).toBeNull();
  await expect.element(page.getByRole("button", { name: "Start Plan the cutover" })).toBeEnabled();

  using _clock = afterSidebarShift();
  // The board carried no prompt for this row, so the brief is read once before the draft opens.
  await page.getByRole("button", { name: "Plan the cutover", exact: true }).click();
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toMatch(/^\/draft\//));
  await expect
    .element(page.getByTestId("composer-editor"))
    .toHaveTextContent("Draft the cutover plan and list its risks.");
  expect(briefReads).toBe(1);
  expect(document.querySelector('[data-factory-task-draft="human-task"]')).not.toBeNull();
  expect(state.actions.filter((action) => action.action === "start")).toEqual([]);
  // The task that starts by itself still opens in the Graph.
  await page.getByRole("button", { name: "Refresh the cache", exact: true }).click();
  await vi.waitFor(() =>
    expect(screen.router.state.location).toMatchObject({
      pathname: "/graph",
      search: { env: environmentId, node: "auto-task" },
    }),
  );
});

it("follows the active Factory turn, opens a shipped task in its work chat and points older chats at it", async () => {
  const { focusApi, state } = graphApi();
  const plan: FactoryTurn = {
    id: "plan",
    taskId: "turn-switch",
    turnSeq: 1,
    role: "plan",
    state: "ended",
    ending: "handoff",
    environmentId,
    threadId,
    reuseThread: false,
    threadBookmarkMsgId: null,
    brief: null,
    triggeredBy: null,
    startedAt: null,
    endedAt: null,
  };
  const execute: FactoryTurn = {
    ...plan,
    id: "execute",
    turnSeq: 2,
    role: "execute",
    state: "active",
    ending: null,
    threadId: threads[2]!.id,
  };
  state.board = {
    ...quietBoard(),
    factoryBoard: factoryBoard("turn-switch"),
    taskLinks: [
      { nodeId: "turn-switch", threadId, domain: "factory", mode: "ship", phase: "working" },
    ],
  };
  const review: FactoryTurn = {
    ...plan,
    id: "review",
    turnSeq: 3,
    role: "review",
    ending: "approve",
    threadId: threads[1]!.id,
  };
  const update = (shipping: boolean) => {
    state.graph = {
      ...state.graph,
      nodes: [
        graphTask("turn-switch", "Release controls", {
          threadId,
          environmentId,
          state: shipping ? "waiting_release" : "running",
          waitFor: shipping ? { target: "prod_live" } : null,
          turns: shipping
            ? [review, { ...execute, state: "ended", ending: "ship" }, plan]
            : [execute, plan],
        }),
      ],
    };
    appAtomRegistry.refresh(focusEnvironment.graph({ environmentId }));
  };
  await using screen = await openFocus(268, { focusApi });
  refresh();
  update(false);
  const sidebar = page.elementLocator(sidebarOf(screen));
  const task = sidebar.getByRole("button", { name: "Release controls", exact: true });
  await expect.element(sidebar.getByRole("button", { name: /Building · turn 2/ })).toBeVisible();
  using _clock = afterSidebarShift();
  await task.click();
  const header = () =>
    screen.container.querySelector<HTMLElement>("[data-chat-header] [data-turn-bar]");
  await vi.waitFor(() => expect(header()?.textContent).toContain("Building · turn 2"));
  await page.elementLocator(header()!).click();
  await page
    .getByRole("dialog", { name: "Task turns" })
    .getByRole("button", { name: /^Plan, turn 1/ })
    .click();
  await vi.waitFor(() => expect(header()?.textContent).toContain("Plan · turn 1"));
  update(true);
  await expect.element(sidebar.getByRole("button", { name: /Shipping → Prod/ })).toBeVisible();
  const path = () => screen.router.state.location.pathname;
  const banner = () => screen.container.querySelector<HTMLElement>("[data-factory-thread-banner]");
  const jump = page.getByRole("button", { name: "Jump to latest work chat" });
  // Any chat of the task keeps its row marked, and an outdated one points at the current one.
  await vi.waitFor(() => expect(banner()?.dataset.factoryThreadBanner).toBe("older_work"));
  expect(banner()!.textContent).toContain("Viewing an earlier work thread · Turn 1");
  await expect.element(task).toHaveAttribute("aria-current", "page");
  await jump.click();
  await vi.waitFor(() => expect(path()).toBe(`/${environmentId}/${execute.threadId}`));
  await vi.waitFor(() => expect(banner()).toBeNull());

  await page.elementLocator(header()!).click();
  const turns = page.getByRole("dialog", { name: "Task turns" });
  await turns.getByRole("button", { name: "Show reviews (1)" }).click();
  await turns.getByRole("button", { name: /^Review, turn 3/ }).click();
  await vi.waitFor(() => expect(banner()?.dataset.factoryThreadBanner).toBe("review"));
  expect(banner()!.textContent).toContain("Viewing a read-only review thread · Turn 3");
  await expect.element(task).toHaveAttribute("aria-current", "page");
  await task.click();
  await vi.waitFor(() => expect(path()).toBe(`/${environmentId}/${execute.threadId}`));
  await vi.waitFor(() => expect(banner()).toBeNull());
});

it("uses the visible Focus order for keyboard navigation, linked threads and decision results", async () => {
  await using screen = await openFocus(
    268,
    {
      // Chromium reserves number shortcuts. Exercise the jump commands with desktop bindings.
      keybindings: compileResolvedKeybindingsConfig(
        DEFAULT_KEYBINDINGS.map((rule) =>
          rule.command.startsWith("thread.jump.") ? { command: rule.command, key: rule.key } : rule,
        ),
      ),
      focusApi: (request) =>
        decisionData(new URL(request.url).pathname) ??
        Response.json({
          ...linkedBoard(),
          factoryBoard: factoryBoard(threads[1]!.id, ...withoutRequest.map(({ id }) => id)),
        }),
      ...roomy,
    },
    threads.map((thread, index) => (index === 1 ? { ...thread, olderSettled: true } : thread)),
  );
  const { router } = screen;
  const toggle = page
    .getByRole("group", { name: "Thread view" })
    .getByRole("button", { name: "Lineup", exact: true });
  await expect.element(toggle).toBeVisible();
  const primary = page.getByRole("button", { name: "Hold rollout" });
  await expect.element(primary).toBeVisible();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup8/12");
  await expect.element(page.getByRole("group", { name: "Lineup size" })).toBeVisible();
  await userEvent.keyboard("{Alt>}a{/Alt}");
  await expect.element(lineupHeader()).not.toBeInTheDocument();
  await userEvent.keyboard("{Alt>}a{/Alt}");
  await expect.element(lineupHeader()).toBeVisible();
  // The first request belongs to a thread omitted from the cold shell.
  await expect.element(page.getByText(threads[1]!.title, { exact: true }).first()).toBeVisible();
  const onThread = (index: number) =>
    vi.waitFor(() =>
      expect(router.state.location.pathname).toBe(`/${environmentId}/${threads[index]!.id}`),
    );
  await userEvent.keyboard("{Control>}1{/Control}");
  await onThread(1);
  await userEvent.keyboard("{Control>}{Shift>}{BracketRight}{/Shift}{/Control}");
  await onThread(0);
  await userEvent.keyboard("{Control>}{Shift>}{BracketLeft}{/Shift}{/Control}");
  await onThread(1);
  await userEvent.keyboard("{Control>}2{/Control}");
  await onThread(0);
  await expect.element(primary).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Related threads", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Goal & decisions", exact: true }).click();
  await expect.element(page.getByText("Release safely", { exact: true })).toBeVisible();
  await expect.element(page.getByText(historicalDecision.text, { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("{Control>}1{/Control}");
  await onThread(1);
  openCommandPalette({ query: "previous release" });
  await expect.element(page.getByText("Decisions", { exact: true })).toBeVisible();
  const hit = page.getByRole("option", { name: /Keep the previous release/ });
  await expect.element(hit).toBeVisible();
  // Decision ids start at L1 in every thread, including on the same server.
  await expect
    .element(page.getByRole("option", { name: /Start with the previous release profile/ }))
    .toBeVisible();
  await expect.element(page.getByText("Dec 14, 2:23 AM PT", { exact: true })).toBeVisible();
  await hit.click();
  await onThread(0);
  // A waiting member keeps its slot, so its countdown shows without opening the queue.
  await expect.element(page.getByText("in 3h", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Collect release notes", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Queue/ })).not.toBeInTheDocument();
});

it("opens the actual side chat for a child request missing from the initial shell", async () => {
  await using screen = await openFocus(
    268,
    { focusApi: () => Response.json(linkedBoard()), ...roomy },
    threads.map((thread, index) =>
      index === 1 ? { ...thread, olderSettled: true, sideChatOf: threads[2]!.id } : thread,
    ),
  );
  const sidebar = page.elementLocator(
    screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!,
  );
  const row = sidebar.getByRole("button", { name: /Choose a release window/ });
  await expect.element(row).toBeVisible();
  await expect.element(sidebar.getByRole("button", { name: /^Needs you/ })).not.toBeInTheDocument();
  await expect.element(row).toHaveAttribute("data-lineup-state", "needs_you");
  await expect.element(row.getByText("Needs you", { exact: true })).toBeVisible();
  using _clock = afterSidebarShift();
  await userEvent.click(row);
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[1]!.id}`),
  );
  await page
    .getByRole("group", { name: ask.title })
    .getByRole("button", { name: ask.title })
    .click();
  await expect
    .element(page.getByText("Which window works for you?", { exact: true }))
    .toBeVisible();
});

it("guards read-only and stale decisions, requires a reason and sends only the selected revision", async () => {
  const responses: unknown[] = [];
  let readOnly = false;
  let board = linkedBoard();
  let code = 200;
  await using screen = await openFocus(268, {
    ...roomy,
    sessionScopes: () => (readOnly ? [AuthOrchestrationReadScope] : AuthStandardClientScopes),
    focusApi: async (request) => {
      if (new URL(request.url).pathname === "/api/factory/ops-action") {
        responses.push(await request.json());
        return Response.json({ threadId, environmentId });
      }
      return Response.json(code === 200 ? board : { error: "Unavailable" }, { status: code });
    },
  });
  const primary = page.getByRole("button", { name: "Hold rollout" });
  await expect.element(primary).toBeEnabled();
  const toggle = page
    .getByRole("group", { name: choice.title })
    .getByRole("button", { name: choice.title });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect.element(page.getByText(choice.consequenceOfDelay)).toBeVisible();
  readOnly = true;
  appAtomRegistry.refresh(environmentSession.sessionStateAtom(environmentId));
  await expect
    .element(page.getByText("You have read-only access", { exact: true }).first())
    .toBeVisible();
  await expect.element(primary).toBeDisabled();
  readOnly = false;
  appAtomRegistry.refresh(environmentSession.sessionStateAtom(environmentId));
  await expect.element(primary).toBeEnabled();
  const card = screen.container.querySelector<HTMLElement>("[data-pending-decision]")!;
  card.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(primary).toHaveFocus();
  expect(responses).toEqual([]);
  await page.getByRole("button", { name: "Continue now" }).click();
  const confirm = page.getByRole("button", { name: "Confirm", exact: true });
  await expect.element(confirm).toBeDisabled();
  await page.getByRole("textbox", { name: /Reason for choosing/ }).fill("Manually verified.");
  await expect.element(confirm).toBeEnabled();
  code = 503;
  refresh();
  await expect.element(page.getByText("as of 2:23 AM", { exact: true }).first()).toBeVisible();
  await expect.element(confirm).toBeDisabled();
  code = 200;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.element(confirm).toBeEnabled();
  await confirm.click();
  await expect
    .poll(() => responses)
    .toEqual([
      {
        environmentId,
        threadId,
        id: choice.id,
        revision: choice.revision,
        optionId: "resume",
        reason: "Manually verified.",
      },
    ]);
  board = {
    ...board,
    needsYou: [ask],
    sources: { ...board.sources, pager: { status: "offline", asOf: null } },
  };
  refresh();
  // The lineup does not read the pager, so losing it offers Retry without a partial lineup.
  await expect.element(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup8/12");
  await expect.element(page.getByText("Partial", { exact: true })).not.toBeInTheDocument();
});

it("suppresses retired plan and review composer bars while keeping the composer clean", async () => {
  const reviewOptions = [
    { id: "finish", label: "Ship & settle" },
    { id: "work", label: "Send to work" },
    { id: "continue", label: "Replan" },
    { id: "park", label: "Park" },
  ].map((o, i) => ({ ...o, requireReason: false, recommended: i === 0 }));
  const board = {
    ...linkedBoard(withoutRequest),
    needsYou: [
      {
        ...choice,
        kind: "review_budget" as const,
        title: "Ready for review",
        source: "threads" as const,
        options: reviewOptions,
        incidentId: null,
      },
      {
        ...choice,
        id: "plan:" + threadId,
        kind: "send_to_work" as const,
        title: "Plan",
        source: "threads" as const,
        options: [{ id: "work", label: "Send to work", recommended: true, requireReason: false }],
        incidentId: null,
      },
    ],
  };
  await using screen = await openFocus(268, {
    ...roomy,
    focusApi: () => Response.json(board),
  });
  refresh();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup7/12");
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.poll(() => screen.container.querySelector("[data-pending-decision]")).toBeNull();
});

it("shows a waiting member's reason in its slot", async () => {
  const base = linkedBoard(withoutRequest);
  const updatedAt = base.updatedAt;
  const startedAt = DateTime.makeUnsafe(Date.parse(focusTime) - 25 * 60_000);
  const fixtures = threads.map((t, i) =>
    i === 4
      ? {
          ...t,
          updatedAt: startedAt,
          runs: t.runs.map((r) => ({
            ...r,
            status: "running" as const,
            startedAt,
            requestedAt: startedAt,
            completedAt: null,
          })),
        }
      : t,
  );
  await using screen = await openFocus(
    310,
    {
      ...roomy,
      focusApi: () =>
        Response.json({
          ...base,
          needsYou: [],
          stages: [
            { threadId, stage: "working", updatedAt, runId: null },
            {
              threadId: threads[2]!.id,
              stage: "waiting",
              waitingOn: "CI checks",
              updatedAt,
              runId: null,
            },
            { threadId: threads[3]!.id, stage: "working", updatedAt, runId: null },
          ],
        }),
    },
    fixtures,
  );
  refresh();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-waiting-on]")?.textContent).toContain("CI checks"),
  );
  const row = screen.container.querySelector("[data-waiting-on]")!.closest("[data-sidebar-row]")!;
  expect(row.textContent).toContain(threads[2]!.title);
  expect(row.getAttribute("data-lineup-state")).toBe("agent_busy");
  expect(row.querySelector('[data-lineup-state="done"]')).toBeNull();
  expect(row.querySelector("[data-focus-badge]")).toBeNull();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup7/12");
});

const button = (name: string) => page.getByRole("button", { name, exact: true });
const factoryTasks = () => page.getByRole("region", { name: "Factory tasks" });
const taskButton = (name: string) => factoryTasks().getByRole("button", { name, exact: true });
const cardOf = (name: string) =>
  taskButton(name).element().closest<HTMLElement>("[data-task-card]")!;
const taskGroup = (name: string) =>
  cardOf(name).closest<HTMLElement>("[data-board-group]")?.dataset.boardGroup;
/** Each owner's waits fold inside their own section. */
const showWaitingTasks = async () => {
  for (const fold of factoryTasks()
    .getByRole("button", { name: /^Waiting on dependencies/ })
    .all())
    await fold.click();
};
const showCompletedTasks = async () => {
  const done = factoryTasks()
    .getByRole("group", { name: "Done" })
    .getByRole("button", { name: /^Done/ });
  if (done.element().getAttribute("aria-expanded") === "false") await done.click();
};
const openGraph = async () => {
  appAtomRegistry.refresh(environmentSession.sessionStateAtom(environmentId));
  appAtomRegistry.refresh(focusEnvironment.graph({ environmentId }));
  await userEvent.keyboard("{Alt>}g{/Alt}");
  // Factory opens on its overview. These tests read the task list.
  await page
    .getByRole("group", { name: "Factory view" })
    .getByRole("button", { name: "Task board", exact: true })
    .click();
  await expect.element(taskButton("Shared build cache").first()).toBeVisible();
};

it("names what waits in Factory on one line and still fills an open slot from it", async () => {
  const board = data();
  const { focusApi, state } = graphApi();
  const preferences: unknown[] = [];
  using _save = answerRpc("server.updateSettings", (input: { patch: Partial<ServerSettings> }) => {
    preferences.push(input.patch);
    return Effect.succeed(publishServerSettings(input.patch));
  });
  const readyTasks = ["first", "second", "third", "fourth"].map((nodeId) => ({
    environmentId,
    nodeId,
    title: nodeId,
    priority: "p2",
    unlocksCount: 0,
    mode: "ship" as const,
    starterReady: true,
    project: null,
    deadlineAt: null,
    updatedAt: focusTime,
    revision: 1,
  }));
  state.board = {
    ...board,
    factoryBoard: {
      ...factoryBoard(),
      queuePinned: ["first", "second"],
      lineupSize: 1,
    },
    needsYou: [],
    activeSlots: { ...board.activeSlots, items: [] },
    readyTasks,
  };
  await using screen = await openFocus(302, {
    settings: {
      factoryRoster: {
        size: 8,
        emptySlots: 1,
        locked: [],
        benched: [],
        queuePinned: ["node:stale-local"],
      },
    },
    focusApi,
  });
  refresh();
  // Work outside the lineup is one quiet line. The Factory orders and starts it.
  const elsewhere = button("12 more tasks in Factory");
  await expect.element(elsewhere).toBeVisible();
  expect(screen.container.querySelector('[data-focus-task="first"]')).toBeNull();
  using _clock = afterSidebarShift();
  await elsewhere.click();
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe("/graph"));
  await page.getByRole("button", { name: "Fill empty slots from Factory" }).first().click();
  await vi.waitFor(() =>
    expect(state.actions.at(-1)).toMatchObject({
      action: "set_lineup",
      before: [],
      after: ["first"],
    }),
  );
  await expect.element(lineupHeader()).toHaveTextContent("Lineup1/1");
  expect(preferences).toHaveLength(0);
  await expect.element(button("11 more tasks in Factory")).toBeVisible();
});

it("hydrates cross-machine queuePinned & lineupSize from factoryBoard and fills the lineup from it", async () => {
  const board = data();
  const { focusApi, state } = graphApi();
  const workingThread = {
    ...threadWithHistory("working-q", 1),
    title: "Working job",
    isFactory: true,
  };
  const waitingHumanThread = {
    ...threadWithHistory("wh-q", 1),
    title: "Needs human job",
    isFactory: true,
  };
  state.board = {
    ...board,
    incidents: [],
    needsYou: [
      {
        id: "factory:wh-task",
        environmentId,
        threadId: waitingHumanThread.id,
        title: "Needs human job",
        source: "checkin",
        revision: "1",
        kind: "needs_human",
        recommendation: "Approve the migration?",
        consequenceOfDelay: "",
        deadlineAt: null,
        incidentId: null,
        options: [{ id: "go", label: "Go", recommended: true, requireReason: false }],
      },
    ],
    activeSlots: { ...board.activeSlots, items: [] },
    stages: [{ threadId: workingThread.id, stage: "working", runId: null, updatedAt: focusTime }],
    taskLinks: [
      {
        threadId: workingThread.id,
        nodeId: "working-task",
        domain: "factory",
        priority: "p0",
        mode: "ship",
        phase: "working",
      },
      {
        threadId: waitingHumanThread.id,
        nodeId: "wh-task",
        domain: "factory",
        priority: "p2",
        mode: "probe",
        phase: null,
      },
    ],
    readyTasks: [],
    factoryBoard: {
      needsYou: ["wh-task"],
      running: ["working-task"],
      lineup: [],
      queuePinned: ["unstarted-pin", "wh-task"],
      lineupSize: 6,
    },
    board: {
      emergencies: [],
      needsYou: [],
      running: [],
      sleeping: [],
      waitingRelease: [],
      ready: [
        {
          id: "unstarted-pin",
          title: "Unstarted pinned task",
          brief: "Kick off first",
          acceptance: null,
          state: "unstarted",
          repo: "org/app",
          priority: "p3",
          revision: 1,
          autoStart: false,
          starterTurn: null,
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
          alarmState: "none",
          alarmFireAt: null,
          emergencyDismissedAt: null,
        },
      ],
      providers: [],
      founderOverrides: [],
      turnsWarnings: [],
    },
  };
  await using _screen = await openFocus(
    302,
    {
      settings: {
        factoryRoster: {
          size: 2,
          emptySlots: 0,
          locked: ["node:stale"],
          benched: [],
          queuePinned: ["node:working-task"],
        },
      },
      focusApi,
    },
    [workingThread, waitingHumanThread],
  );
  refresh();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup0/6");
  await expect.element(button("3 more tasks in Factory")).toBeVisible();
  await page.getByRole("button", { name: "Fill empty slots from Factory" }).first().click();
  // Pinned work leads the fill, ahead of a more urgent task that already runs.
  await vi.waitFor(() =>
    expect(state.actions.at(-1)).toMatchObject({
      action: "set_lineup",
      after: ["unstarted-pin", "wh-task", "working-task"],
    }),
  );
});

it("keeps four lineup members visible and leaves the other nine to Factory", async () => {
  const { focusApi, state } = graphApi();
  const reviews = [
    "Verify notifications",
    "Collect release notes",
    "Reduce queue time",
    "Check rollback",
    "Review keyboard navigation",
    "Test the installer",
    "Verify reconnects",
    "Audit translations",
    "Inspect startup traces",
    "Tune caching",
  ].map((title, i) => ({ ...threadWithHistory("review-" + i, 1), title }));
  state.board = {
    ...state.board,
    incidents: [],
    needsYou: [],
    activeSlots: { ...state.board.activeSlots, items: state.board.activeSlots.items.slice(0, 2) },
    factoryBoard: factoryBoard(),
    taskLinks: [
      ...state.board.taskLinks!,
      ...threads.slice(1, 3).map(linkThread),
      ...reviews.map(linkThread),
    ],
    reviews: reviews.map((t) => ({
      ...state.board.reviews![0]!,
      threadId: t.id,
      runId: t.runs[0]!.id,
    })),
  };
  await using screen = await openFocus(302, { focusApi }, [...threads.slice(0, 3), ...reviews]);
  refresh();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup0/4");
  await page
    .getByRole("button", { name: /Fill empty slots/ })
    .first()
    .click();
  await expect.element(button("9 more tasks in Factory")).toBeVisible();
  const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  await expect.element(lineupHeader()).toHaveTextContent("Lineup4/4");
  await vi.waitFor(() =>
    expect(state.actions).toMatchObject([
      { action: "set_lineup", before: [], after: Array(4).fill(expect.stringMatching(/^[\w-]+$/)) },
    ]),
  );
  refresh();
  // Every member can leave in one click, and a full lineup offers no way in.
  await vi.waitFor(() =>
    expect(sidebar.querySelectorAll('[data-roster-action="remove"]')).toHaveLength(4),
  );
  expect(sidebar.querySelectorAll('[data-roster-action="add"]')).toHaveLength(0);
});

it("paginates both task windows, searches by chat and hydrates off-page task links", async () => {
  const { focusApi, state } = graphApi();
  state.graph = {
    ...state.graph,
    openTotal: 10000,
    completedTotal: 6400,
    openCursor: "open-next",
    completedCursor: "done-next",
  };
  const pages = new Set<string>();
  const older = graphTask("task-older", "Archived build", {
    status: "done",
    detailLoaded: false,
    threadTitle: "Earlier build chat",
  });
  const pending = graphTask("task-pending", "Future build", { detailLoaded: false });
  const hidden = graphTask("task-hidden", "Search outside this window", {
    threadTitle: "Compiler review",
    detailLoaded: false,
  });
  await using screen = await openFocus(268, {
    focusApi: async (request) => {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname.endsWith("/graph/task")) {
        const id = searchParams.get("nodeId");
        const node = id === hidden.id ? hidden : older;
        return Response.json({
          environmentId,
          node: { ...node, detailLoaded: true, description: "Full details from history" },
          edges: [],
        });
      }
      if (pathname.endsWith("/graph/search")) {
        const cursor = searchParams.get("cursor") ?? "";
        const query = searchParams.get("q") ?? "";
        pages.add(cursor || query);
        const items =
          cursor === "open-next"
            ? [pending]
            : cursor === "done-next"
              ? [older]
              : query === "compiler"
                ? [hidden]
                : [];
        return Response.json({
          environmentId,
          items,
          total: items.length,
          nextCursor: null,
          query,
        });
      }
      return focusApi(request);
    },
  });
  await openGraph();
  const more = page.getByRole("button", { name: "Load more" });
  await expect.element(more).toHaveLength(2);
  await more.first().click();
  await expect.element(button("Future build")).toBeInTheDocument();
  await more.last().click();
  await showCompletedTasks();
  await expect.element(button("Archived build")).toBeInTheDocument();
  await page.getByRole("searchbox", { name: "Search tasks…" }).fill("compiler");
  await button("Search outside this window").click();
  await expect.element(page.getByText("Compiler review", { exact: true }).last()).toBeVisible();
  expect(pages).toEqual(new Set(["open-next", "done-next", "compiler"]));
  await screen.router.navigate({ to: "/graph", search: { env: environmentId, node: older.id } });
  await expect.element(page.getByText("Earlier build chat", { exact: true }).last()).toBeVisible();
});

it("focuses graph search with slash, shows direct matches first and restores the graph on clear", async () => {
  const { focusApi, state } = graphApi();
  state.graph = {
    ...state.graph,
    nodes: state.graph.nodes.map((n) =>
      n.id === "rollout" ? { ...n, project: "Deployments" } : n,
    ),
  };
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  const input = page.getByRole("searchbox", { name: "Search tasks…" });
  await userEvent.keyboard("/");
  await expect.element(input).toHaveFocus();
  const count = () => screen.container.querySelectorAll("[data-task-node]").length;
  const board = count();
  expect(board).toBeGreaterThan(1);
  await userEvent.keyboard("release gates");
  await vi.waitFor(() => expect(count()).toBe(1));
  const viewport = screen.container.querySelector<HTMLElement>("[data-task-viewport]")!;
  const result = button("Release controls");
  await expect.element(result).toBeVisible();
  expect(viewport.scrollTop).toBe(0);
  // In the box a slash is a character, and punctuation never hides a match.
  await userEvent.keyboard("/");
  await expect.element(input).toHaveValue("release gates/");
  expect(count()).toBe(1);
  await input.fill("release zzqx");
  await vi.waitFor(() => expect(viewport.textContent).toContain("No tasks match this view."));
  expect(count()).toBe(0);
  await input.fill("shared build");
  await expect.element(button("Shared build cache")).toBeVisible();
  await input.fill("deployments");
  await expect.element(result).toBeVisible();
  expect(count()).toBe(1);
  await result.click();
  await expect.element(page.getByRole("complementary", { name: "Task inspector" })).toBeVisible();
  await button("Clear search").click();
  await expect.element(input).toHaveValue("");
  await vi.waitFor(() => expect(count()).toBe(board));
});

it("finds a Factory task by what was said in its chat and opens that chat at the message from the search box", async () => {
  using _find = { [Symbol.dispose]: closeThreadFind };
  const { focusApi, state } = graphApi();
  const chat = threads[1]!.id;
  const searches: string[] = [];
  await using screen = await openFocus(268, {
    focusApi: async (request) => {
      const { pathname, searchParams } = new URL(request.url);
      if (!pathname.endsWith("/graph/search")) return focusApi(request);
      const query = searchParams.get("q") ?? "";
      searches.push(query);
      // No field of the task holds the word. Only the server, which reads the chats, can find it.
      const hit = query === "failback";
      return Response.json({
        environmentId,
        items: hit ? state.graph.nodes.filter((node) => node.id === "docs") : [],
        ...(hit
          ? {
              matches: {
                docs: {
                  source: "user",
                  label: "You",
                  snippet: "Write the failback steps down first.",
                  threadId: chat,
                  environmentId,
                  messageId: "message-failback",
                  messageCreatedAt: "2026-12-14T16:00:00Z",
                  quality: 1,
                  hits: 1,
                },
              },
            }
          : {}),
        total: hit ? 1 : 0,
        nextCursor: null,
        query,
      });
    },
  });
  await openGraph();
  const input = page.getByRole("searchbox", { name: "Search tasks…" });
  await userEvent.keyboard("/");
  await expect.element(input).toHaveFocus();
  await userEvent.keyboard("failback");
  await expect.element(page.getByRole("group", { name: "Matched in chat" })).toBeVisible();
  const viewport = screen.container.querySelector<HTMLElement>("[data-task-viewport]")!;
  expect(viewport.querySelector("[data-search-hint]")?.textContent).toBe(
    "You: Write the failback steps down first.",
  );
  expect(searches).toEqual(["failback"]);
  expect(viewport.querySelector("[data-search-active]")?.getAttribute("data-task-card")).toBe(
    "docs",
  );
  expect(viewport.querySelector("[data-search-hint] mark")?.textContent).toBe("failback");
  await expect.element(input).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${chat}`),
  );
  expect(useThreadFindStore.getState()).toMatchObject({
    threadKey: scopedThreadKey({ environmentId, threadId: chat }),
    query: "failback",
  });
});

it("opens the Factory board by keyboard, follows dependencies, filters and returns to the thread", async () => {
  const { focusApi, state } = graphApi();
  state.graph = {
    ...state.graph,
    nodes: state.graph.nodes.map((node) => {
      if (node.id === "inspect") return { ...node, blockedBy: ["latency"] };
      if (node.id === "coverage") return { ...node, deadlineAt: "2000-01-01T00:00:00Z" };
      return node;
    }),
  };
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  await expect.element(button("Archive migration")).toBeInTheDocument();
  await expect.element(factoryTasks()).toBeVisible();
  await expect.element(taskButton("Changelog review")).toBeVisible();
  const dependents = (id: string) =>
    [...factoryTasks().element().querySelectorAll<HTMLElement>(`[data-blocker="${id}"]`)].map(
      (card) => card.dataset.taskCard,
    );
  // Nothing that waits on a task hangs off it in an active section.
  for (const id of ["cache", "rollout"]) expect(dependents(id)).toEqual([]);
  await expect.element(taskButton("Capacity forecast")).not.toBeInTheDocument();
  await showWaitingTasks();
  for (const name of [
    "Faster feedback",
    "Mobile readiness",
    "Staged rollout",
    "Capacity forecast",
  ]) {
    await expect.element(taskButton(name)).toBeVisible();
    // The forecast is a person's own task, so it waits under their work.
    expect(taskGroup(name)).toBe(name === "Capacity forecast" ? "crafts" : "auto");
  }
  // This one already runs, so it stays with the active work instead of folding under its blocker.
  expect(taskGroup("Queue analysis")).toBe("crafts");
  expect(taskGroup("Release controls")).toBe("crafts");
  expect(taskGroup("Shared build cache")).toBe("active");
  await button("Overdue 1").click();
  expect(screen.container.querySelectorAll("[data-task-node]")).toHaveLength(1);
  await expect.element(button("Recovery drills")).toBeVisible();
  await button("Overdue 1").click();
  await expect.element(button("Shared build cache")).toBeVisible();
  const toolbars = screen.container.querySelectorAll("[data-graph-toolbar]");
  expect(toolbars).toHaveLength(1);
  expect(toolbars[0]!.querySelector('[data-graph-nav="board"]')).not.toBeNull();
  await expect
    .element(page.getByRole("combobox", { name: "Graph environment" }))
    .not.toBeInTheDocument();
  await expect.element(button("Core & goals")).not.toBeInTheDocument();
  await expect.element(button("Manager")).toBeVisible();
  await button("Filter tasks").click();
  await page.getByRole("checkbox", { name: "Include parked" }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Archive migration")).not.toBeInTheDocument();
  await userEvent.keyboard("{Alt>}g{/Alt}");
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threadId}`),
  );
  const threadView = page.getByRole("group", { name: "Thread view" });
  await userEvent.keyboard("{Alt>}w{/Alt}");
  await expect
    .element(threadView.getByRole("button", { name: "Chat", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Alt>}q{/Alt}");
  await expect
    .element(threadView.getByRole("button", { name: "Lineup", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
});

it("hydrates task pills in chat and returns from a linked inspector with Escape or Back", async () => {
  const { focusApi, state } = graphApi();
  const current = threads[0]!;
  const items = current.items.map((item) =>
    item.type === "user_message"
      ? { ...item, text: "See tk-abcdef12" }
      : item.type === "assistant_message"
        ? { ...item, text: "See **`tk-a1b2c3d4`** or [Other](t3-task://unloaded)." }
        : item,
  );
  await using screen = await openFocus(268, { focusApi }, [
    { ...current, items },
    ...threads.slice(1),
  ]);
  await expect.element(page.getByText("tk-a1b2c3d4")).toBeVisible();
  await expect.element(page.getByRole("link", { name: "Other", exact: true })).toBeVisible();
  state.graph = {
    ...state.graph,
    nodes: [
      ...state.graph.nodes,
      graphTask("tk-a1b2c3d4", "Check the queue", { landmark: "Queue" }),
    ],
    completedNodes: [
      ...state.graph.completedNodes,
      graphTask("tk-abcdef12", "Shipped", { status: "done" }),
    ],
  };
  appAtomRegistry.refresh(focusEnvironment.graph({ environmentId }));
  const pill = page.getByRole("link", { name: "Queue", exact: true });
  await expect.element(pill).toHaveAttribute("title", "Check the queue · Ready · tk-a1b2c3d4");
  const shipped = page.getByRole("link", { name: "Shipped", exact: true });
  await expect.element(shipped).toHaveAttribute("title", "Shipped · Completed · tk-abcdef12");
  const { router } = screen;
  const origin = router.state.location;
  await pill.click();
  const inspector = page.getByRole("complementary", { name: "Task inspector" });
  await expect.element(inspector.getByRole("heading", { name: "Queue" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/graph");
  expect(router.state.location.search).toMatchObject({ env: environmentId, node: "tk-a1b2c3d4" });
  expect(router.state.location.state.graphOrigin).toBe(origin.state.__TSR_index);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(router.state.location.href).toBe(origin.href));
  await shipped.click();
  await expect.element(inspector.getByRole("heading", { name: "Shipped" })).toBeVisible();
  router.history.back();
  await vi.waitFor(() => expect(router.state.location.href).toBe(origin.href));
});

it("opens a linked chat's inspector, reads the original Markdown report and accepts proposals against the selected revision", async () => {
  const { focusApi, state } = graphApi();
  await using screen = await openFocus(268, { focusApi });
  await expect.element(button("Errand")).not.toBeInTheDocument();
  await button("Open in Graph").click();
  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  await expect.element(drawer.getByRole("heading", { name: "Release gates" })).toBeVisible();
  await expect.element(drawer.getByText("Release controls", { exact: true })).toBeVisible();
  await expect.element(drawer.getByRole("heading", { name: "Release plan" })).toBeVisible();
  expect(drawer.element().querySelector("ol li code")?.textContent).toBe("preflight");
  await expect.element(drawer.getByText("Prove rollback on a fresh worker.")).toBeVisible();
  await expect.element(drawer.getByText("release gates", { exact: true })).toBeVisible();
  await drawer.getByRole("button", { name: "5m" }).click();
  await expect.element(drawer.getByText("38 seconds", { exact: true })).toBeVisible();
  await expect.element(drawer.getByRole("heading", { name: "Gate checks" })).toBeVisible();
  expect(drawer.element().querySelector("ul li code")?.textContent).toBe("health");
  expect(drawer.element().querySelector("ul li strong")?.textContent).toBe("38 seconds");
  await expect.element(drawer.getByRole("table")).toBeVisible();
  await expect.element(drawer.getByRole("link", { name: "Review the checklist" })).toBeVisible();
  await expect.element(cardOf("Release controls")).toHaveAttribute("data-selected", "true");
  await drawer.getByRole("button", { name: "Accept prereqs" }).click();
  await expect.element(button("Check rollback capacity").first()).toBeInTheDocument();
  expect(state.actions).toEqual([
    { environmentId, nodeId: "rollout", action: "accept_prereqs", expectedRevision: 3 },
  ]);
  await drawer.getByRole("button", { name: "Mobile readiness" }).click();
  await expect.element(drawer.getByRole("heading", { name: "Mobile readiness" })).toBeVisible();
  await expect.element(drawer.getByText("Finish the prerequisites first.")).toBeVisible();
  await expect.element(drawer.getByRole("button", { name: "Start agent" })).toBeDisabled();
  await drawer.getByRole("button", { name: "Release controls" }).click();
  await drawer.getByRole("button", { name: "Open agent chat" }).click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threadId}`),
  );
});

it("opens a task's chat in one click from its card, without opening the inspector", async () => {
  const { focusApi, state } = graphApi();
  const chatThreadId = threads[1]!.id;
  state.graph = {
    ...state.graph,
    nodes: state.graph.nodes.map((node) =>
      node.id === "coverage"
        ? { ...node, threadId: chatThreadId, environmentId, threadStatus: "running" }
        : node,
    ),
  };
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  const card = () => screen.container.querySelector<HTMLElement>('[data-task-card="coverage"]')!;
  await vi.waitFor(() => expect(card().querySelector("[data-task-chat]")).not.toBeNull());
  expect(card().dataset.phase).toBe("working");
  expect(card().querySelector("[data-task-chat]")!.textContent).toBe("Open chat");
  // A task without a chat has nothing to open.
  expect(screen.container.querySelector('[data-task-card="notes"] [data-task-chat]')).toBeNull();
  await page
    .elementLocator(card())
    .getByRole("button", { name: "Open chat for Recovery drills" })
    .click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${chatThreadId}`),
  );
  expect(state.actions).toEqual([]);
});

it("resumes the existing chat when opening a parked task in the Graph", async () => {
  const { focusApi, state } = graphApi();
  const resumeThreadId = threads[2]!.id;
  state.graph = {
    ...state.graph,
    nodes: state.graph.nodes.map((node) =>
      node.id === "archive"
        ? { ...node, threadId: resumeThreadId, environmentId, threadStatus: "settled" }
        : node,
    ),
  };
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  await button("Archive migration").click();
  // The chat is the primary action of the pinned footer, not a button in the scrolling body.
  expect(
    screen.container.querySelector('[data-inspector-actions] [data-inspector-primary="chat"]'),
  ).not.toBeNull();
  await button("Open agent chat").click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${resumeThreadId}`),
  );
  expect(state.actions).toEqual([
    { environmentId, nodeId: "archive", action: "start", resumeThreadId, expectedRevision: 3 },
  ]);
});

it("renders diagrams and keeps untrusted markup inert in a context packet", async () => {
  const { focusApi, state } = graphApi();
  const contextPacket = [
    "### Handoff",
    "<button>Untrusted action</button>",
    "```html\n<div>Preview</div>\n```",
    "```mermaid\nflowchart LR\n  Build --> Verify\n```",
  ].join("\n\n");
  state.graph = {
    ...state.graph,
    nodes: state.graph.nodes.map((n) => (n.id === "rollout" ? { ...n, contextPacket } : n)),
  };
  await using _screen = await openFocus(268, { focusApi });
  await button("Open in Graph").click();
  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  await drawer.getByText("Context packet").click();
  await expect.element(drawer.getByRole("heading", { name: "Handoff" })).toBeVisible();
  await expect.element(drawer.getByRole("button", { name: "Expand diagram" })).toBeVisible();
  await expect
    .element(drawer.getByRole("button", { name: "Untrusted action" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(drawer.element().querySelector("pre code")?.textContent).toContain("<div>Preview</div>"),
  );
});

const warRoomHeading = () => page.getByRole("heading", { name: "War Room", exact: true });
const railRow = (name: RegExp) => page.getByRole("button", { name });
const fireRow = (title: string) =>
  page.getByRole("button", { name: new RegExp("^Active fire: " + title) });
// The strip opens an incident's chat. Its workbench is reached through the War Room tab.
const openInWarRoom = async (title: string) => {
  await button("War Room").click();
  await railRow(new RegExp("^" + title + " · ")).click();
};

it("keeps incidents out of the Factory list and names a blind detector in the War Room", async () => {
  const { focusApi, state } = graphApi();
  state.board = {
    ...state.board,
    incidents: state.board.incidents.filter((incident) => incident.hotpatch?.active),
    sources: {
      ...state.board.sources,
      pager: { ...state.board.sources.pager, detectors: { total: 7, degraded: ["ours"] } },
    },
  };
  await using screen = await openFocus(208, { focusApi });
  refresh();
  await expect.element(lineupHeader()).toBeVisible();
  // Nothing is burning, so no strip and no incident list take sidebar space.
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-active-fire-strip]")).toBeNull(),
  );
  expect(screen.container.querySelector("[data-watch]")).toBeNull();
  expect(screen.container.querySelector("[data-war-room-alert]")).toBeNull();
  const origin = screen.router.state.location.pathname;
  await userEvent.keyboard("{Alt>}r{/Alt}");
  await expect.element(warRoomHeading()).toBeVisible();
  expect(screen.router.state.location.pathname).toBe("/customer-watch");
  await vi.waitFor(() =>
    expect(
      screen.container.querySelector<HTMLElement>("[data-war-room-health]")?.dataset.warRoomHealth,
    ).toBe("degraded"),
  );
  // One blind detector is a coverage warning. The incident itself stays live.
  const health = screen.container.querySelector<HTMLElement>("[data-war-room-health]")!;
  expect(health.textContent).toContain("6/7");
  expect(health.textContent).toContain("ours");
  const row = screen.container.querySelector<HTMLElement>("[data-war-room-row]")!;
  expect(row.dataset.warRoomPhase).toBe("mitigated");
  expect(row.textContent).not.toContain("Last known");
  // The same shortcut returns to the chat the War Room was opened over.
  await userEvent.keyboard("{Alt>}r{/Alt}");
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(origin));
});

const pipelineStrip = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-pipeline-health-strip]");
it("shows only health warnings above Factory, even with tasks waiting for review", async () => {
  const { focusApi, state } = graphApi();
  state.graph = {
    ...state.graph,
    nodes: [
      ...state.graph.nodes,
      graphTask("gate", "Review rollout", { project: "Pipeline", threadStage: "review" }),
      graphTask("remake", "Check coverage", { project: "Pipeline", mode: "probe" }),
    ],
  };
  const report = (updatedAt: string, key: string | null, stale: boolean) => {
    const items = key
      ? [
          {
            key,
            title: "Dev replay failing",
            severity: "warn" as const,
            summary: "",
            detail: "pipeline-health.json: not a report",
            actionUrl: null,
            since: "2026-12-14T10:00:00Z",
          },
        ]
      : [];
    state.board = {
      ...state.board,
      pipelineHealth: { ok: !key, stale, degradedCount: items.length, updatedAt, items },
    };
    refresh();
    return vi.waitFor(() =>
      expect(
        appAtomRegistry.get(focusEnvironment.servers)[0]?.board?.pipelineHealth?.updatedAt,
      ).toBe(updatedAt),
    );
  };
  // Another server's warning was hidden on this device earlier.
  const dismissalsKey = "t3code:pipeline-health-dismissals:v2";
  const dismissals = () => JSON.parse(window.localStorage.getItem(dismissalsKey) ?? "{}");
  window.localStorage.setItem(dismissalsKey, JSON.stringify({ lab: ["hidden on lab"] }));
  using _dismissals = {
    [Symbol.dispose]: () => window.localStorage.removeItem(dismissalsKey),
  };
  await using screen = await openFocus(268, { focusApi });
  // An earlier test's board and graph are still cached for this server.
  refresh();
  appAtomRegistry.refresh(focusEnvironment.graph({ environmentId }));
  const strip = () => pipelineStrip(screen.container);
  await report("2026-12-14T10:20:00Z", null, false);
  expect(strip()).toBeNull();
  expect(sidebarOf(screen).textContent).not.toContain("waiting on you");
  await report("2026-12-14T10:21:00Z", "replay", false);
  await vi.waitFor(() => expect(strip()?.dataset.pipelineHealthStrip).toBe("degraded"));
  expect(strip()!.textContent).toContain("Dev replay failing");
  // A checker that went silent says so, with the age of its last report.
  await report("2026-12-14T09:38:00Z", null, true);
  await vi.waitFor(() => expect(strip()?.dataset.pipelineHealthStrip).toBe("stale"));
  expect(strip()!.textContent).toBe("Factory checks stopped45m ago");
  expect(strip()!.scrollWidth).toBeLessThanOrEqual(strip()!.clientWidth + 1);
  await button("Hide the Factory warning until it changes").click();
  await vi.waitFor(() => expect(strip()).toBeNull());
  // The hide is stored for this server and the other server's hide is untouched.
  expect(dismissals()).toEqual({ lab: ["hidden on lab"], [environmentId]: [expect.any(String)] });
  // So does a report the server could not read.
  await report("2026-12-14T10:22:00Z", "pipeline_health_malformed", false);
  await vi.waitFor(() => expect(strip()?.dataset.pipelineHealthStrip).toBe("unreadable"));
  expect(strip()!.textContent).toContain("Factory report unreadable");
  state.board = {
    ...state.board,
    factoryHealth: {
      connected: false,
      unlaunchableCount: 0,
      runningCount: 0,
      queuedCount: 0,
      escalatedCount: 0,
      shippedCount: 0,
      doomLoopWarnings: 0,
      longAutoWarnings: 0,
      lanes: [],
      items: [
        {
          key: "factory_unavailable",
          severity: "critical",
          title: "Unavailable",
          summary: "Missing graph",
        },
      ],
    },
  };
  await report("2026-12-14T10:23:00Z", null, false);
  await vi.waitFor(() => expect(strip()?.dataset.pipelineHealthStrip).toBe("factory_unreachable"));
  expect(strip()!.textContent).toBe("Factory unreachable");
});

it("leaves gates outside the lineup to Factory without a Needs you shelf", async () => {
  const { focusApi, state } = graphApi();
  const chats = ["Review rollout", "Plan next steps"].map((title, i) => ({
    ...threadWithHistory("gate-" + i, 1),
    title,
    isFactory: true,
  }));
  const ids = ["auto", "planned", "dependent", "delivery", "manual"];
  const needsYou = ids.map((id, index) => ({
    ...emergencyBoard.emergencies[0]!,
    id,
    title: chats[index]?.title ?? id,
    state: "waiting_human" as const,
    isEmergency: false,
    incidentKey: null,
    starterTurn: "plan" as const,
    autonomy: id === "auto" ? ("auto" as const) : ("human" as const),
    blockingDownstreamCount: id === "dependent" ? 1 : 0,
    prUrl: id === "delivery" ? "https://example.com/pr/5" : null,
  }));
  state.board = {
    ...quietBoard(),
    sources: { ...quietBoard().sources, pager: { status: "offline", asOf: null } },
    factoryBoard: { ...factoryBoard(), needsYou: ids },
    board: { ...emergencyBoard, emergencies: [], needsYou },
    needsYou: chats.map((chat, i) => ({
      ...ask,
      source: "checkin",
      id: "factory:" + ids[i],
      threadId: chat.id,
      title: chat.title,
    })),
    taskLinks: chats.map((chat, i) => ({
      threadId: chat.id,
      nodeId: ids[i]!,
      domain: "factory",
      mode: "probe",
      phase: null,
    })),
    gatedTasks: needsYou.slice(2).map(({ id, title }) => ({
      nodeId: id,
      title,
      environmentId,
      priority: "p2",
      unlocksCount: 0,
      mode: "probe",
      starterReady: false,
      project: null,
      deadlineAt: null,
      updatedAt: focusTime,
      revision: 1,
    })),
  };
  await using screen = await openFocus(296, { focusApi }, chats, chats[0]!.id);
  refresh();
  const sidebar = sidebarOf(screen);
  const badges = () => rowIds(sidebar, "data-focus-badge");
  await expect.element(button("5 more tasks in Factory")).toBeVisible();
  expect(pipelineStrip(screen.container)).toBeNull();
  expect(badges()).toEqual([]);
  expect(rowIds(sidebar, "data-sidebar-row")).toContain("shelf:focus-now");
  expect(rowIds(sidebar, "data-sidebar-row")).not.toContain("shelf:focus-blocked");
  for (const row of sidebar.querySelectorAll("button"))
    expect(row.textContent).not.toMatch(/^Needs you/);
  // An unreachable pager does not make the lineup partial either.
  expect(sidebar.textContent).not.toContain("Partial");
});

it("shows a fire's decision, bottom line, undo and silence on the workbench and answers in one click", async () => {
  const { focusApi, state } = graphApi();
  const answers: Array<Record<string, unknown>> = [];
  const api = async (request: Request) => {
    if (!new URL(request.url).pathname.endsWith("/ops-action")) return focusApi(request);
    const answer = (await request.json()) as Record<string, unknown>;
    answers.push(answer);
    return Response.json({ environmentId, threadId: answer.threadId });
  };
  const fire = state.board.incidents[0]!;
  const request = { ...choice, threadId: fire.threadId!, incidentId: fire.id };
  state.board = {
    ...state.board,
    needsYou: [
      request,
      {
        ...request,
        source: "pager",
        kind: "incident",
        id: "mitigation:4",
        title: "host drain · hst_one",
        options: [{ id: "undo", label: "Undo drain", recommended: false, requireReason: true }],
      },
    ],
    incidents: [
      {
        ...fire,
        needsDecision: true,
        activeAlarms: 2,
        bottomLine: {
          customers: ["Acme", "Globex"],
          affectedJobs: 14,
          startedAt: "2026-12-14T15:38:00.000Z",
          endedAt: "2026-12-14T15:42:12.000Z",
        },
        rootCause: "Shared database port",
        fix: {
          label: "PR #812",
          url: "https://github.com/example/repo/pull/812",
          status: "queued",
        },
        hotpatch: { id: "4", active: true, summary: "host drain · hst_one" },
        mitigations: [
          {
            id: "4",
            summary: "host drain · hst_one",
            status: "applied",
            revertible: true,
            expiresAt: null,
          },
        ],
        mergedIncidents: [
          { id: "dup-1", generation: "dup-1", title: "Acme · Retry storm", startedAt: focusTime },
          { id: "dup-2", generation: "dup-2", title: "Acme · Slow checkout", startedAt: focusTime },
        ],
      },
    ],
  };
  await using screen = await openFocus(268, { focusApi: api });
  refresh();
  using _clock = afterSidebarShift();
  await openInWarRoom("Sync conflict");
  const card = page.getByRole("article", { name: "Sync conflict" });
  await expect.element(card).toBeVisible();
  expect(screen.router.state.location.search).toMatchObject({ incident: fire.generation });
  const text = () => card.element().textContent ?? "";
  expect(card.element().querySelector("[data-war-room-status]")?.textContent).toBe(
    "Needs decision",
  );
  expect(text()).toContain("07:38–07:42 PT · 4m 12s");
  expect(text()).toContain("Affected customers2Acme, Globex");
  expect(text()).toContain("Affected jobs14");
  expect(text()).toContain("Merged duplicates2");
  expect(text()).toContain("Shared database port");
  await expect.element(card.getByRole("link", { name: /PR #812/ })).toBeVisible();
  expect(text()).toContain("In merge queue");
  await expect.element(card.getByText("Acme · Retry storm")).toBeVisible();
  // Nothing on the workbench is filler: no placeholder for what the pager did not report.
  expect(text()).not.toMatch(/Confirm whether the impact|No containment in place|Investigating/);
  expect(card.element().querySelector('[data-war-room-section="impact"]')).toBeNull();
  const decision = card.getByRole("region", { name: "Decision needed" });
  await expect.element(decision.getByText("Continue the rollout?")).toBeVisible();
  await expect
    .element(decision.getByRole("button", { name: "Option 2: Continue now" }))
    .toBeVisible();
  // An undo asks why before it reverts a containment.
  await card.getByRole("button", { name: "Undo host drain · hst_one" }).click();
  expect(answers).toEqual([]);
  await card.getByRole("textbox").fill("Recovered");
  await card.getByRole("button", { name: "Confirm undo" }).click();
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  expect(answers[0]).toMatchObject({ id: "mitigation:4", optionId: "undo", reason: "Recovered" });
  await decision.getByRole("button", { name: "Option 1: Hold rollout (recommended)" }).click();
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  expect(answers[1]).toEqual({
    environmentId,
    threadId: fire.threadId,
    id: choice.id,
    revision: choice.revision,
    optionId: "hold",
  });
  await expect.element(card.getByText("Answer sent. The responder is continuing.")).toBeVisible();
  // Silencing goes through the incident action pipe and needs no reason.
  expect(state.actions).toEqual([]);
  await button("Silence alarm").click();
  await vi.waitFor(() =>
    expect(state.actions).toEqual([
      { action: "silence_incident", generation: fire.generation, environmentId, evidenceRev: 1 },
    ]),
  );
  await expect.element(card.getByText("Alarm silenced")).toBeVisible();
  for (const part of screen.container.querySelectorAll<HTMLElement>("[data-watch]"))
    expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth + 1);
});

const emergencyBoard: FactoryBoard = {
  emergencies: [
    {
      id: "emergency",
      title: "Sync conflict",
      state: "running",
      isEmergency: true,
      incidentKey: "sync",
      emergencyDismissedAt: null,
      alarmState: "none",
      alarmFireAt: null,
      brief: null,
      acceptance: null,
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
    },
  ],
  needsYou: [],
  running: [],
  sleeping: [],
  waitingRelease: [],
  ready: [],
  providers: [],
  founderOverrides: [],
  turnsWarnings: [],
};

it("counts each ringing chat once across Factory emergencies and standalone rings", async () => {
  const { focusApi, state } = graphApi();
  // A task can be contained while its chat is still ringing. Keep that ring in its card.
  const chat = threads[3]!;
  const other = threads[4]!;
  const boardFor = (host: EnvironmentId): FactoryBoard => ({
    ...emergencyBoard,
    emergencies: [
      {
        ...emergencyBoard.emergencies[0]!,
        emergencyPhase: "contained",
        activeAgent: {
          environmentId: host,
          threadId: chat.id,
          turnId: "response",
          turnSeq: 1,
          role: "emergency",
        },
      },
    ],
  });
  state.board = { ...data(), board: boardFor(environmentId) };
  await using screen = await openFocus(208, { focusApi });
  refresh();
  await expect.element(button("1 Emergency Contained")).toBeVisible();
  publishThreadRing(chat.id, { triggeredAt: focusTime, reason: "Confirm the fix" });
  publishThreadRing(other.id, { triggeredAt: focusTime, reason: null });
  const summary = page.getByRole("button", { name: /2 Emergencies/ });
  await expect.element(summary).toHaveAttribute("aria-expanded", "false");
  await expect.element(summary.getByText("Ringing")).toBeVisible();
  await summary.click();
  const hud = page.getByRole("region", { name: "Factory alerts" });
  await expect.element(hud.getByText(other.title)).toBeVisible();
  const card = screen.container.querySelector<HTMLElement>('[data-emergency="emergency"]')!;
  await expect.element(page.elementLocator(card).getByText("Confirm the fix")).toBeVisible();
  expect(hud.element().querySelectorAll("li")).toHaveLength(2);
  expect(card.textContent).toContain(chat.title);
  // A turn on another machine with the same thread ID must not absorb the local ring.
  state.board = { ...data(), board: boardFor(EnvironmentId.make("linked")) };
  refresh();
  await expect.element(hud.getByText("3 Emergencies")).toBeVisible();
  publishThreadRing(chat.id, null);
  publishThreadRing(other.id, null);
  await expect.element(button("1 Emergency Contained")).toBeVisible();
});

const lead = threads[2]!;
const absorbed = threads[3]!;
const repair = threads[5]!;
const fire = {
  taskId: "absorbed",
  title: "eu-west queue is stuck",
  state: "running",
  active: true,
  threadId: absorbed.id,
  model: null,
  startedAt: focusTime,
  endedAt: null,
} as const;
const outage: FactoryIncident = {
  id: "outage",
  title: "Runners stopped taking jobs",
  incidentKey: "runners",
  generation: 1,
  platform: true,
  status: "stalled",
  stage: "deploying",
  openedAt: focusTime,
  startedAt: focusTime,
  containedAt: null,
  recoveredAt: null,
  downtimeSeconds: 0,
  alarmState: "none",
  ringAt: null,
  emergencyDismissedAt: null,
  regions: [],
  alertCount: 24,
  affectedCustomers: Array.from({ length: 8 }, (_, index) => ({
    customer: `customer-${index}`,
    status: "stalled" as const,
    alertCount: 3,
    firstSeenAt: focusTime,
    lastSeenAt: focusTime,
    detectors: [],
  })),
  coordination: {
    commander: { ...fire, taskId: "outage", threadId: lead.id },
    supporting: [fire],
    fixes: [
      {
        ...fire,
        taskId: "fix",
        title: "Restart the stuck queue consumers",
        threadId: repair.id,
        stage: "deploying",
        sev1FastPath: true,
        review: "post_hoc",
        delivery: { phase: "rolling_prod", prNumber: 481 },
        audit: null,
      },
    ],
    activeFixTaskId: "fix",
    edges: [],
  },
};
const incidentStrip = (incidents: readonly FactoryIncident[]): FactoryOpsStrip => ({
  ...data(),
  // The older task list still names the absorbed fire. The feed alone decides what shows.
  board: emergencyBoard,
  taskLinks: [
    { nodeId: "outage", threadId: lead.id, domain: "factory", mode: "ship", phase: "working" },
    { nodeId: "fix", threadId: repair.id, domain: "factory", mode: "ship", phase: "working" },
  ],
  incidentFeed: {
    serverTime: focusTime,
    production: {
      status: "stalled",
      observedAt: focusTime,
      runningVms: null,
      queuedJobs: null,
      oldestQueueWaitSeconds: null,
      stalledRegions: [],
      slowQueries: [],
      replicas: [],
      stale: false,
      converged: null,
    },
    incidents,
  },
});

it("keeps an outage on one card that opens each of its chats, and a link to an absorbed fire opens its owner", async () => {
  const { focusApi, state } = graphApi();
  const publish = (incidents: readonly FactoryIncident[]) => {
    state.board = incidentStrip(incidents);
    refresh();
  };
  await using screen = await openFocus(208, { focusApi });
  await page.viewport(1600, 970);
  publish([outage]);
  publishThreadRing(absorbed.id, { triggeredAt: focusTime, reason: "Confirm the restart" });
  const hud = page.getByRole("region", { name: "Factory alerts" });
  await expect.element(hud.getByRole("button", { name: /1 Emergency.*Ringing/ })).toBeVisible();
  const card = hud.getByRole("listitem");
  await expect.element(card.getByText("Confirm the restart")).toBeVisible();
  for (const text of [
    "Hotfixing",
    "customer-0, customer-1",
    "+6",
    "24 alerts",
    "Lead Commander",
    "Active Fix · Deploying",
    "#481",
  ])
    await expect.element(card.getByText(text)).toBeVisible();
  expect(hud.element().querySelectorAll("li")).toHaveLength(1);
  // The narrowest sidebar still fits the phase, the names and all three actions.
  expect(card.element().scrollWidth).toBeLessThanOrEqual(card.element().clientWidth + 1);

  const onChat = (id: ThreadId) =>
    vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${id}`));
  await card.getByRole("button", { name: /^Active Fix · Deploying: #481/ }).click();
  await onChat(repair.id);
  await card
    .getByRole("button", { name: `Emergency: ${outage.title}. Open lead chat`, exact: true })
    .click();
  await onChat(lead.id);

  // Only the incident feed names the absorbed chat, and it still leads to both the lead and the fix.
  const context = page.getByRole("region", { name: "Emergency", exact: true });
  await card.getByRole("button", { name: /Confirm the restart/ }).click();
  await onChat(absorbed.id);
  await expect
    .element(context.getByRole("button", { name: "Active Fix · Deploying" }))
    .toBeVisible();
  await context.getByRole("button", { name: "Lead Chat" }).click();
  await onChat(lead.id);

  // The task card carries the same outage and swaps between lead and fix.
  await context.getByRole("button", { name: "Active Fix · Deploying" }).click();
  await onChat(repair.id);
  await expect.element(context.getByText("Hotfixing")).toBeVisible();
  await context.getByRole("button", { name: "Lead Chat" }).click();
  await onChat(lead.id);
  await context.getByRole("button", { name: "War Room" }).click();
  const inRoom = () =>
    vi.waitFor(() =>
      expect(screen.router.state.location).toMatchObject({
        pathname: "/customer-watch",
        search: { incident: "outage" },
      }),
    );
  await inRoom();
  await card.getByRole("button", { name: /Open lead chat$/ }).click();
  await onChat(lead.id);
  await card.getByRole("button", { name: "Open War Room", exact: true }).click();
  await inRoom();

  // A lead shipping its own fix has one chat, so the card keeps the stage and PR without a second row.
  const [fix] = outage.coordination.fixes;
  publish([
    {
      ...outage,
      coordination: { ...outage.coordination, fixes: [{ ...fix!, threadId: lead.id }] },
    },
  ]);
  await expect.element(card.getByText("Hotfix · Deploying #481")).toBeVisible();
  await expect.element(card.getByRole("button", { name: /^Active Fix/ })).not.toBeInTheDocument();
  publish([outage]);
  await card.getByRole("button", { name: "Mitigated / Dismiss" }).click();
  await vi.waitFor(() =>
    expect(state.actions).toEqual([
      { environmentId, action: "dismiss_emergency", taskId: "outage", dismissed: true },
    ]),
  );
  publishThreadRing(absorbed.id, null);
  publish([
    {
      ...outage,
      status: "recovered",
      recoveredAt: focusTime,
      downtimeSeconds: 754,
      emergencyDismissedAt: focusTime,
    },
    { ...outage, id: "other", title: "Slow cold starts", incidentKey: "cold", status: "degraded" },
  ]);
  await screen.router.navigate({ to: "/customer-watch", search: { incident: "absorbed" } });
  const room = page.getByRole("region", { name: "Emergency command center" });
  const owner = room.getByRole("article", { name: outage.title });
  await expect.element(owner).toBeVisible();
  await expect.element(owner).toHaveAttribute("data-selected");
  await expect.element(owner.getByText("Down 12:34")).toBeVisible();
  expect(room.element().querySelectorAll("article")).toHaveLength(2);
});

it("names the agent on screen by its role, and keeps it marked under Emergency when folded, collapsed or dismissed", async () => {
  const { focusApi, state } = graphApi();
  const title = "Queue pickup stalled";
  const raw = `Production incident: ${title} (pickup_stall)`;
  const stalled: FactoryIncident = { ...outage, title: raw };
  const { threadId: _noChat, ...queued } = fire;
  const other: FactoryIncident = {
    ...outage,
    id: "other",
    title: "Slow cold starts",
    incidentKey: "cold",
    coordination: {
      commander: { ...queued, taskId: "other" },
      supporting: [],
      fixes: [],
      activeFixTaskId: null,
      edges: [],
    },
  };
  const publish = (incidents: readonly FactoryIncident[]) => {
    state.board = incidentStrip(incidents);
    refresh();
  };
  // The chats keep the titles they were opened with, which share no word with the live ones.
  const stored = new Map([
    [lead.id, "Raw pager alert alpha"],
    [repair.id, "Raw pager alert beta"],
  ]);
  await using screen = await openFocus(
    268,
    { focusApi },
    threads.map((thread) => ({ ...thread, title: stored.get(thread.id) ?? thread.title })),
  );
  publish([stalled, other]);
  const hud = page.getByRole("region", { name: "Factory alerts" });
  const group = hud.getByRole("button", { name: /^2 Emergencies/ });
  await expect.element(group).toHaveAttribute("aria-expanded", "false");

  const header = page.getByRole("navigation", { name: "Thread breadcrumb" });
  const openAgent = async (id: ThreadId, chatTitle: string, role: string, row: string) => {
    await screen.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: id },
    });
    await expect
      .element(header.getByRole("button", { name: `Thread actions for ${chatTitle}`, exact: true }))
      .toBeVisible();
    await expect.element(header.getByText(role, { exact: true })).toBeVisible();
    await vi.waitFor(() =>
      expect(
        [
          ...hud.element().querySelectorAll('[data-emergency-active="true"][aria-current="page"]'),
        ].map((active) => active.getAttribute("aria-label")),
      ).toEqual([row]),
    );
  };
  const leadRow = `Emergency: ${title}. Open lead chat`;
  await openAgent(lead.id, title, "Lead Commander", leadRow);
  await expect.element(group).toHaveAttribute("aria-expanded", "true");
  await openAgent(
    repair.id,
    "Restart the stuck queue consumers",
    "Active Fix",
    "Active Fix · Deploying: #481 Restart the stuck queue consumers. Open chat",
  );

  // A collapse lasts while its chat stays open. The next emergency chat opens the group again.
  await group.click();
  await expect.element(group).toHaveAttribute("aria-expanded", "false");
  const relatedRow = `Related Fire: ${fire.title}. Open chat`;
  await openAgent(absorbed.id, fire.title, "Related Fire", relatedRow);
  await expect.element(group).toHaveAttribute("aria-expanded", "true");

  // So does coming back to the same emergency chat by way of an ordinary one.
  await group.click();
  await expect.element(group).toHaveAttribute("aria-expanded", "false");
  await screen.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId, threadId },
  });
  await expect
    .element(header.getByRole("button", { name: `Thread actions for ${threads[0]!.title}` }))
    .toBeVisible();
  await expect.element(group).toHaveAttribute("aria-expanded", "false");
  await openAgent(absorbed.id, fire.title, "Related Fire", relatedRow);
  await expect.element(group).toHaveAttribute("aria-expanded", "true");

  // Search finds a chat by the name and role its row shows, and still by the stored title.
  const search = page.getByRole("combobox", { name: "Search threads" });
  const leadOption = page.getByRole("option", { name: new RegExp(`^Lead Commander · ${title}`) });
  const fixOption = page.getByRole("option", {
    name: /^Active Fix · Restart the stuck queue consumers/,
  });
  await search.fill("Queue pickup");
  await expect.element(leadOption).toBeVisible();
  await search.fill("Active Fix");
  await expect.element(fixOption).toBeVisible();
  await expect.element(leadOption).not.toBeInTheDocument();
  await search.fill("pager alert alpha");
  await expect.element(leadOption).toBeVisible();
  await page.getByRole("button", { name: "Clear thread search" }).click();

  // Dismissing the outage leaves the card up for the open chat, with the way back in its corner.
  publish([{ ...stalled, emergencyDismissedAt: focusTime }]);
  await expect.element(hud.getByRole("button", { name: /^1 Emergency.*Dismissed/ })).toBeVisible();
  await expect.element(hud.getByRole("button", { name: relatedRow })).toBeVisible();
  await expect
    .element(hud.getByRole("button", { name: "Mitigated / Dismiss" }))
    .not.toBeInTheDocument();
  await hud.getByRole("button", { name: "Pin to HUD" }).click();
  await vi.waitFor(() =>
    expect(state.actions).toEqual([
      { environmentId, action: "dismiss_emergency", taskId: "outage", dismissed: false },
    ]),
  );
  await screen.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId, threadId },
  });
  await expect.element(hud).not.toBeInTheDocument();
});

it("keeps an earlier turn of a task-only emergency marked under its card, in view and once dismissed", async () => {
  const { focusApi, state } = graphApi();
  const title = "Queue pickup stalled";
  const response: FactoryTurn = {
    id: "response",
    taskId: "stalled",
    turnSeq: 1,
    role: "emergency",
    state: "ended",
    ending: "handoff",
    environmentId,
    threadId: lead.id,
    reuseThread: false,
    threadBookmarkMsgId: null,
    brief: null,
    triggeredBy: null,
    startedAt: null,
    endedAt: null,
  };
  const task: FactoryBoard["emergencies"][number] = {
    ...emergencyBoard.emergencies[0]!,
    id: "stalled",
    title: `Production incident: ${title} (pickup_stall)`,
    incidentKey: "pickup",
    turnsTotal: 2,
    turns: [
      response,
      {
        ...response,
        id: "repair",
        turnSeq: 2,
        role: "repair",
        state: "active",
        ending: null,
        threadId: repair.id,
      },
    ],
    activeAgent: {
      environmentId,
      threadId: repair.id,
      turnId: "repair",
      turnSeq: 2,
      role: "repair",
    },
  };
  // Enough other emergencies that this one starts below the fold of the list.
  const others = Array.from({ length: 8 }, (_, index) => ({
    ...emergencyBoard.emergencies[0]!,
    id: `other-${index}`,
    title: `Slow cold starts ${index}`,
    incidentKey: `cold-${index}`,
  }));
  state.board = { ...data(), board: { ...emergencyBoard, emergencies: [...others, task] } };
  await using screen = await openFocus(208, { focusApi });
  refresh();
  const hud = page.getByRole("region", { name: "Factory alerts" });
  const primary = hud.getByRole("button", { name: `Emergency: ${title}. Open active fix chat` });
  const earlier = hud.getByRole("button", {
    name: `Lead Commander · Turn 1: ${title}. Open chat`,
  });
  const onChat = (id: ThreadId) =>
    vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${id}`));
  const openEarlier = () =>
    screen.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: lead.id },
    });
  const active = () => [...hud.element().querySelectorAll('[data-emergency-active="true"]')];

  await expect.element(hud.getByRole("button", { name: /^9 Emergencies/ })).toBeVisible();
  await openEarlier();
  await expect.element(earlier).toHaveAttribute("aria-current", "page");
  await expect.element(earlier).toBeInViewport();
  await expect.element(primary).not.toHaveAttribute("aria-current");
  expect(active()).toEqual([earlier.element()]);
  expect(earlier.element().closest("[data-emergency]")).toBe(
    primary.element().closest("[data-emergency]"),
  );

  // The card opens the current turn. The earlier turn's row opens its own chat.
  await earlier.click();
  await onChat(lead.id);
  await primary.click();
  await onChat(repair.id);
  await expect.element(primary).toHaveAttribute("aria-current", "page");
  await expect.element(earlier).not.toBeInTheDocument();
  expect(active()).toEqual([primary.element()]);

  // Dismissed, the task is only among the running ones, and the open chat keeps its card.
  state.board = {
    ...data(),
    board: {
      ...emergencyBoard,
      emergencies: [],
      running: [{ ...task, emergencyDismissedAt: focusTime }],
    },
  };
  refresh();
  await openEarlier();
  await expect.element(hud.getByRole("button", { name: /^1 Emergency.*Dismissed/ })).toBeVisible();
  await expect.element(earlier).toHaveAttribute("aria-current", "page");
  await hud.getByRole("button", { name: "Pin to HUD" }).click();
  await vi.waitFor(() =>
    expect(state.actions).toEqual([
      { environmentId, action: "dismiss_emergency", taskId: "stalled", dismissed: false },
    ]),
  );
});

it("opens and silences a ringing chat from Emergencies without a Factory", async () => {
  const chat = threadWithHistory("ring-target", 1);
  await using screen = await openFocus(208, { acceptCommands: true }, [threads[0]!, chat]);
  const ring = { triggeredAt: focusTime, reason: "Check the timing" };
  publishThreadRing(chat.id, ring);
  const hud = page.getByRole("region", { name: "Factory alerts" });
  await expect.element(hud.getByRole("button", { name: /1 Emergency.*Ringing/ })).toBeVisible();
  const open = hud.getByRole("button", { name: /Check the timing/ });
  await expect.element(open.getByText(chat.title)).toBeVisible();
  await open.click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${chat.id}`),
  );
  await hud.getByRole("button", { name: "Silence", exact: true }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "thread.metadata.update",
        threadId: chat.id,
        ring: { silence: ring.triggeredAt },
      }),
    ),
  );
  publishThreadRing(chat.id, null);
  await expect.element(hud).not.toBeInTheDocument();
});

it("keeps all shelves, the fire strip and a cached review accessible at the narrowest sidebar width", async () => {
  const { focusApi, state } = graphApi();
  const members = [threads[1]!, threads[2]!, threads[6]!];
  state.board = {
    ...state.board,
    factoryBoard: factoryBoard("rollout", ...members.map(({ id }) => id)),
    taskLinks: [...state.board.taskLinks!, ...members.map(linkThread)],
  };
  await using screen = await openFocus(208, { focusApi });
  await expect.element(lineupHeader()).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Queue/ })).not.toBeInTheDocument();
  refresh();
  appAtomRegistry.refresh(focusEnvironment.graph({ environmentId }));
  const fires = () =>
    [...screen.container.querySelectorAll<HTMLElement>("[data-active-fire]")].map(
      (row) => row.dataset.activeFire,
    );
  // The escalation and the undiagnosed incident burn. The mitigated one stays off the strip.
  await vi.waitFor(() => expect(fires()).toEqual(["sync", "queue"]));
  expect(screen.container.querySelector("[data-watch]")).toBeNull();
  expect(screen.container.querySelector("[data-war-room-alert]")).not.toBeNull();
  using _clock = afterSidebarShift();
  // The strip belongs to no tab: Chat shows it exactly as Factory does.
  await userEvent.keyboard("{Alt>}a{/Alt}");
  await expect.element(lineupHeader()).not.toBeInTheDocument();
  expect(fires()).toEqual(["sync", "queue"]);
  await userEvent.keyboard("{Alt>}a{/Alt}");
  await expect.element(lineupHeader()).toBeVisible();
  state.board = {
    ...state.board,
    incidents: state.board.incidents.map((i) =>
      i.id === "sync" ? { ...i, generation: "second" } : i,
    ),
  };
  refresh();
  await vi.waitFor(() => expect(fires()).toEqual(["second", "queue"]));
  const beforeEmergency = state.board;
  state.board = {
    ...beforeEmergency,
    board: emergencyBoard,
  };
  refresh();
  await vi.waitFor(() => {
    expect(screen.container.querySelector("[data-emergency]")).not.toBeNull();
    expect(fires()).toEqual([]);
  });
  const liveBoard = state.board.board!;
  const fire = liveBoard.emergencies[0]!;
  state.board = {
    ...state.board,
    factoryHealth: {
      connected: true,
      unlaunchableCount: 0,
      runningCount: 2,
      queuedCount: 0,
      escalatedCount: 0,
      shippedCount: 0,
      doomLoopWarnings: 0,
      longAutoWarnings: 0,
      lanes: [],
      items: [],
    },
    board: {
      ...liveBoard,
      emergencies: [fire, { ...fire, id: "other", incidentKey: null, alarmState: "firing" }],
    },
  };
  refresh();
  const summary = page.getByRole("button", { name: /2 Emergencies/ });
  await expect.element(summary).toHaveAttribute("aria-expanded", "false");
  expect(fires()).toEqual([]);
  await expect.element(summary.getByText("Ringing")).toBeVisible();
  await summary.click();
  await vi.waitFor(() =>
    expect(screen.container.querySelectorAll("[data-emergency]")).toHaveLength(2),
  );
  await summary.click();
  await expect.element(summary).toHaveAttribute("aria-expanded", "false");
  state.board = { ...state.board, board: { ...liveBoard, emergencies: [] } };
  refresh();
  await expect.element(summary).not.toBeInTheDocument();
  expect(fires()).toEqual([]);
  state.board = beforeEmergency;
  refresh();
  await vi.waitFor(() => expect(fires()).toEqual(["second", "queue"]));
  const overview = page.getByRole("button", { name: /Overview.*Safe to close/ });
  await expect.element(overview).toHaveAttribute("aria-expanded", "false");
  (overview.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(overview).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText("All 12 replay cases passed.")).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
  const brief = screen.container.querySelector("[data-review-brief]")!;
  expect(brief.querySelector("li strong")?.textContent).toBe("duplicate alerts");
  expect(brief.querySelector("li code")?.textContent).toBe("delivery");
  await expect.element(button("Approve & settle")).toBeEnabled();
  await expect.element(button("Snooze for one hour")).toBeEnabled();
  const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  expect(sidebar.getBoundingClientRect().width).toBe(208);
  expect(sidebar.querySelector('[data-lineup-state="needs_you"]')?.textContent).toContain(
    "Needs you",
  );
  expect(sidebar.querySelector('[data-focus-badge="review"]')).not.toBeNull();
  expect(sidebar.querySelector('[data-focus-badge="your_turn"]')).not.toBeNull();
  // Four tabs and the strip fit the narrowest sidebar without clipping.
  for (const row of sidebar.querySelectorAll<HTMLElement>(
    "[data-active-fire],[data-review-brief],[data-slot=toggle-group],[data-slot=toggle]",
  )) {
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
  }
  using _notifications = {
    [Symbol.dispose]: startThreadNotifications(appAtomRegistry, screen.router),
  };
  state.board = {
    ...state.board,
    incidents: state.board.incidents.map((i) =>
      i.id === "queue"
        ? { ...i, state: "CONTAINED", evidenceRev: 2 }
        : i.id === "sync"
          ? {
              ...i,
              decision: { note: "Confirm rollback.", options: ["Roll back", "Keep watching"] },
              impact: "**Four runs** stopped during checkout. A retry is available. ".repeat(40),
            }
          : i,
    ),
  };
  appAtomRegistry.refresh(focusEnvironment.board(environmentId));
  await expect.element(page.getByText("Northwind mitigated", { exact: true })).toBeVisible();
  appAtomRegistry.refresh(focusEnvironment.board(environmentId));
  // A contained incident is on guard, so it leaves the strip and stays in the War Room.
  await vi.waitFor(() => expect(fires()).toEqual(["second"]));
  await fireRow("Sync conflict").hover();
  await expect.element(page.getByText("Open incident chat", { exact: true })).toBeVisible();
  // A fire with a chat opens it at once, without a stop in the War Room.
  await fireRow("Sync conflict").click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[3]!.id}`),
  );
  expect(state.actions).toEqual([]);
  // Above the composer the incident rests as one line.
  const banner = await vi.waitFor(() => {
    const found = screen.container.querySelector<HTMLElement>("[data-war-room-brief]");
    expect(found).not.toBeNull();
    return found!;
  });
  const header = page.getByRole("button", { name: "Incident: Sync conflict" });
  await expect.element(header).toHaveAttribute("aria-expanded", "false");
  expect(banner.querySelector("[data-war-room-status]")?.textContent).toBe("Needs decision");
  expect(banner.querySelector("[data-war-room-brief-row]")).toBeNull();
  await expect.element(page.getByRole("link", { name: "Open the War Room" })).toBeVisible();
  await header.click();
  await expect.element(header).toHaveAttribute("aria-expanded", "true");
  const rows = () =>
    [...banner.querySelectorAll<HTMLElement>("[data-war-room-brief-row]")].map(
      (row) => row.dataset.warRoomBriefRow,
    );
  await vi.waitFor(() => expect(rows()).toEqual(["decision", "impact", "containment"]));
  expect(banner.querySelector("[data-war-room-brief-row=decision]")?.textContent).toContain(
    "Confirm rollback.",
  );
  expect(banner.querySelectorAll("[data-war-room-brief-row=decision] li")).toHaveLength(2);
  // A long impact scrolls inside the banner. None of it runs under the composer.
  const viewport = banner.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
  await vi.waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight));
  const composer = screen.container.querySelector<HTMLElement>(
    "[data-chat-composer-main-surface]",
  )!;
  // The panel opens over a moment. Once it rests, its scroller ends above the composer.
  await vi.waitFor(() =>
    expect(viewport.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      composer.getBoundingClientRect().top + 1,
    ),
  );
  viewport.scrollTop = viewport.scrollHeight;
  const last = banner.querySelector<HTMLElement>("[data-war-room-brief-row=containment]")!;
  await vi.waitFor(() =>
    expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      composer.getBoundingClientRect().top + 1,
    ),
  );
});

it("shows live incident chat work and a waiting-for-human completion on the fire pill", async () => {
  const { focusApi, state } = graphApi();
  const incidentThread = threads[3]!;
  // The pill combines all incidents. An unread completion in another chat takes precedence.
  state.board = {
    ...state.board,
    incidents: state.board.incidents.filter((incident) => incident.threadId === incidentThread.id),
  };
  const activeRun = {
    ...incidentThread.runs[0]!,
    status: "running" as const,
    completedAt: null,
  };
  const fixtures = threads.map((thread) =>
    thread.id === incidentThread.id ? { ...thread, runs: [activeRun] } : thread,
  );
  await using screen = await openFocus(268, { focusApi }, fixtures);
  refresh();
  const alert = () => screen.container.querySelector<HTMLElement>("[data-war-room-alert]");
  await vi.waitFor(() => expect(alert()?.textContent).toBe("Working"));
  expect(alert()).not.toHaveClass("motion-safe:animate-pulse");

  const fire = state.board.incidents[0]!;
  state.board = {
    ...state.board,
    incidents: state.board.incidents.map((incident) =>
      incident.id === fire.id ? { ...incident, waitingForHuman: true } : incident,
    ),
  };
  refresh();
  await vi.waitFor(() => expect(alert()?.textContent).toBe("Done"));
  expect(alert()).toHaveAccessibleName("Incident chat done");
});

it("starts a missing escalation chat only on a deliberate click", async () => {
  const { focusApi, state } = graphApi();
  const fire = state.board.incidents[0]!;
  const unlinked = { ...fire, title: "Northwind · Checkout delay" };
  delete unlinked.threadId;
  state.board = { ...state.board, incidents: [unlinked] };
  // The chat start is held open, so the button's progress state can be seen.
  const started = Promise.withResolvers<void>();
  const api = async (request: Request) => {
    if (new URL(request.url).pathname.endsWith("/graph/action")) await started.promise;
    return focusApi(request);
  };
  await using screen = await openFocus(268, { focusApi: api });
  refresh();
  using _clock = afterSidebarShift();
  await openInWarRoom("Northwind · Checkout delay");
  await expect
    .element(page.getByRole("article", { name: "Northwind · Checkout delay" }))
    .toBeVisible();
  // Looking at an incident starts nothing.
  expect(state.actions).toEqual([]);
  await button("Open War Room chat").click();
  // Starting a chat is a remote call. The button says so at once instead of freezing.
  const busy = () =>
    screen.container.querySelector<HTMLButtonElement>(
      "[data-war-room-actions] button[aria-busy=true]",
    );
  await vi.waitFor(() => expect(busy()?.textContent).toBe("Opening…"));
  expect(busy()!.disabled).toBe(true);
  expect(state.actions).toEqual([]);
  expect(screen.router.state.location.pathname).toBe("/customer-watch");
  started.resolve();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[2]!.id}`),
  );
  expect(state.actions).toEqual([
    { action: "incident_chat", environmentId, generation: fire.generation, evidenceRev: 1 },
  ]);
});

it("starts a missing chat from the fire strip and shows the incident when that fails", async () => {
  const { focusApi, state } = graphApi();
  const fire = state.board.incidents[0]!;
  const unlinked = { ...fire, title: "Northwind · Checkout delay" };
  delete unlinked.threadId;
  state.board = { ...state.board, incidents: [unlinked] };
  let fail = true;
  const api = async (request: Request) =>
    fail && new URL(request.url).pathname.endsWith("/graph/action")
      ? Response.json({ message: "The pager is unreachable." }, { status: 503 })
      : focusApi(request);
  await using screen = await openFocus(268, { focusApi: api });
  refresh();
  using _clock = afterSidebarShift();
  await fireRow("Northwind · Checkout delay").click();
  // The failure is said, and the incident is still one look away.
  await expect.element(page.getByText("Couldn’t open incident chat")).toBeVisible();
  await expect
    .element(page.getByRole("article", { name: "Northwind · Checkout delay" }))
    .toBeVisible();
  expect(screen.router.state.location.search).toMatchObject({ incident: fire.generation });
  fail = false;
  await fireRow("Northwind · Checkout delay").click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[2]!.id}`),
  );
  expect(state.actions).toEqual([
    { action: "incident_chat", environmentId, generation: fire.generation, evidenceRev: 1 },
  ]);
});

it.each([
  { coverage: null, heading: "Incident status is not verified", pill: null },
  { coverage: { total: 0, degraded: [] }, heading: "Monitoring is blind", pill: "blind" },
  {
    coverage: { total: 2, degraded: ["mq", "ours"] },
    heading: "Monitoring is blind",
    pill: "blind",
  },
  { coverage: { total: 2, degraded: ["mq"] }, heading: "Monitoring is limited", pill: "degraded" },
  {
    coverage: { total: 2, degraded: [] },
    heading: "All clear. Zero active fires.",
    pill: "healthy",
  },
])("shows $heading for live War Room coverage $coverage", async ({ coverage, heading, pill }) => {
  await using screen = await render(
    <>
      <WarRoomCoveragePill fresh loading={false} coverage={coverage} />
      <WarRoomAllClear
        fresh
        loading={false}
        coverage={coverage}
        closed={0}
        onInspectClosed={vi.fn()}
      />
    </>,
  );
  await expect.element(screen.getByRole("heading")).toHaveTextContent(heading);
  const badge = screen.container.querySelector("[data-war-room-health]");
  expect(badge?.getAttribute("data-war-room-health") ?? null).toBe(pill);
});

it("keeps quiet incidents in history and opens a cleared notification at the matching incident", async () => {
  const { focusApi, state } = graphApi();
  const [fire, queue, patch] = state.board.incidents;
  const closed = {
    ...queue!,
    title: "Northwind · Queue delay",
    state: "CLEARED",
    closedAt: state.board.updatedAt,
    evidenceRev: 2,
    impact: "**Three builds** waited for capacity. All completed successfully.",
  };
  state.board = {
    ...state.board,
    incidents: [],
    customerWatchHistory: [closed],
    sources: {
      ...state.board.sources,
      pager: { ...state.board.sources.pager, detectors: { total: 2, degraded: [] } },
    },
  };
  await using screen = await openFocus(294, { focusApi });
  await expect.element(button("War Room")).toBeVisible();
  await expect.element(button("Factory")).toBeVisible();
  await expect.element(button("Chat")).toBeVisible();
  await expect.element(button("Lineup")).toBeVisible();
  await button("War Room").hover();
  await expect.element(page.getByText(/^War Room \(.+\)$/)).toBeVisible();
  await expect.element(lineupHeader()).toBeVisible();
  refresh();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-active-fire-strip]")).toBeNull(),
  );
  using _clock = afterSidebarShift();
  await button("War Room").click();
  await expect.element(warRoomHeading()).toBeVisible();
  await expect.element(page.getByText("All clear. Zero active fires.")).toBeVisible();
  // With nothing open, the last 24 hours are one click away on the rail.
  await railRow(/Northwind · Queue delay.*Closed/).click();
  await expect.element(page.getByText("Three builds", { exact: true })).toBeVisible();
  expect(page.getByText("Three builds", { exact: true }).element().tagName).toBe("STRONG");
  state.board = {
    ...state.board,
    incidents: [
      {
        ...fire!,
        title: "Acme · Sync conflict",
        impact: "**Four runs** stopped during checkout. A retry is available.",
      },
      patch!,
      {
        ...queue!,
        id: "capacity",
        generation: "capacity",
        title: "Northwind · Capacity delay",
        impact: "Jobs are waiting for a worker.",
      },
    ],
  };
  refresh();
  await railRow(/Acme · Sync conflict.*Needs decision/).click();
  await expect.element(button("Dismiss (false alarm)")).toBeVisible();
  await railRow(/Acme · Artifact uploads.*Mitigated/).click();
  await expect.element(button("Open fix in Factory")).toBeVisible();
  await expect.element(page.getByText("Two uploads", { exact: true })).toBeVisible();
  using _notifications = {
    [Symbol.dispose]: startThreadNotifications(appAtomRegistry, screen.router),
  };
  state.board = {
    ...state.board,
    incidents: state.board.incidents.slice(0, 2),
    customerWatchHistory: [
      closed,
      { ...closed, id: "capacity", generation: "capacity", title: "Northwind · Capacity delay" },
    ],
  };
  refresh();
  await expect.element(page.getByText("Northwind cleared", { exact: true })).toBeVisible();
  await button("View history").click();
  await expect
    .element(page.getByRole("article", { name: "Northwind · Capacity delay" }))
    .toBeVisible();
  await expect
    .element(railRow(/Northwind · Capacity delay.*Closed/))
    .toHaveAttribute("aria-current", "true");
  expect(screen.router.state.location.pathname).toBe("/customer-watch");
  expect(screen.router.state.location.search).toMatchObject({ incident: "capacity" });
  await railRow(/Acme · Sync conflict.*Needs decision/).click();
  await button("Dismiss (false alarm)").click();
  expect(state.actions).toEqual([]);
  await button("Confirm false alarm").click();
  await vi.waitFor(() =>
    expect(state.actions).toEqual([
      { action: "dismiss_incident", generation: "sync", environmentId, evidenceRev: 1 },
    ]),
  );
  await railRow(/Acme · Artifact uploads.*Mitigated/).click();
  await button("Open fix in Factory").click();
  await expect
    .element(
      page
        .getByRole("complementary", { name: "Task inspector" })
        .getByRole("heading", { name: "Release gates" }),
    )
    .toBeVisible();
});

it("opens completed history, shows the lineup control, runs Plan Triage and creates a task with two upstream dependencies", async () => {
  const { focusApi, state } = graphApi();
  state.graph = {
    ...state.graph,
    activeSlots: { used: 4, cap: 4, incidentBorrowed: 2 },
    completedNodes: [
      ...state.graph.completedNodes,
      ...Array.from({ length: 28 }, (_, i) =>
        graphTask("done" + i, "Completed " + i, { status: "done", doneAt: "2026-12-12T20:00:00Z" }),
      ),
    ],
  };
  await using _screen = await openFocus(268, { focusApi });
  await openGraph();
  await showCompletedTasks();
  await expect.element(taskButton("Completed 27")).toBeInTheDocument();
  // The toolbar counts the lineup on one chip, which opens the lineup and its size control.
  const lineupChip = page.getByRole("button", { name: /^Factory lineup, \d of 4 slots filled/ });
  expect(lineupChip.element().textContent).toMatch(/^Lineup\d\/4$/);
  await lineupChip.click();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-graph-lineup]")?.textContent).toMatch(/^Lineup \d\/4$/),
  );
  expect(
    document
      .querySelector("[data-graph-lineup]")!
      .parentElement!.querySelector("[data-roster-stepper]")?.textContent,
  ).toBe("4");
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.querySelector("[data-lineup-tray]")).toBeNull());
  const history = factoryTasks().getByRole("group", { name: "Done" });
  await history.getByRole("button", { name: /^Done/ }).click();
  await expect.element(taskButton("Completed 27")).not.toBeInTheDocument();
  await expect.element(taskButton("Shared build cache")).toBeVisible();
  await button("Intake (2)").click();
  await button("Run Plan Triage").click();
  await expect.element(page.getByText("Plan Triage started")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await button("New task").click();
  await page.getByRole("textbox", { name: "Task title" }).fill("Cross-platform smoke tests");
  for (const title of ["Shared build cache", "Release gates"]) {
    await button("Depends on").click();
    await page.getByRole("textbox", { name: "Find a task" }).fill(title);
    await page.getByRole("button", { name: new RegExp("P0.*" + title) }).click();
  }
  await button("Create task").click();
  await expect
    .element(
      page
        .getByRole("complementary", { name: "Task inspector" })
        .getByRole("heading", { name: "Cross-platform smoke tests" }),
    )
    .toBeVisible();
  expect(state.actions).toMatchObject([
    { action: "triage", environmentId },
    {
      action: "create",
      title: "Cross-platform smoke tests",
      domain: "factory",
      dependsOn: ["cache", "rollout"],
      blocks: [],
    },
  ]);
});

it("keeps Factory and Personal in separate tabs, links a personal goal to its Factory work and filters by cluster", async () => {
  const { focusApi, state } = graphApi();
  state.graph = {
    ...state.graph,
    nodes: [
      ...state.graph.nodes.map((n) => (n.id === "cache" ? { ...n, project: "Core" } : n)),
      graphTask("goal", "Public beta", { kind: "goal", domain: "personal", project: null }),
      graphTask("errand", "Book the venue", { domain: "personal", project: null }),
    ],
    edges: [
      ...state.graph.edges,
      { from: "cache", to: "goal", kind: "blocks" },
      { from: "trace", to: "goal", kind: "blocks" },
    ],
  };
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  const tab = (domain: string) =>
    screen.container.querySelector<HTMLElement>(`[data-graph-nav="${domain}"]`)!;
  const cards = () => screen.container.querySelectorAll("[data-task-node]").length;
  expect(tab("board").getAttribute("aria-pressed")).toBe("true");
  expect(tab("personal").textContent).toContain("2");
  await expect.element(button("Public beta")).not.toBeInTheDocument();
  expect(screen.container.querySelector("[data-factory-progress]")).toBeNull();
  const all = cards();

  const clusters = page.getByRole("group", { name: "Factory cluster" });
  // Pipeline leads the bar before any task is filed in it, in the amber of its sidebar bar.
  const chips = [...screen.container.querySelectorAll<HTMLElement>("[data-graph-cluster]")];
  expect(chips[0]!.dataset.graphCluster).toBe("Pipeline");
  expect(chips[0]!.textContent).toBe("Pipeline0");
  expect(chips[0]!.querySelector("[data-cluster-tone]")!.getAttribute("data-cluster-tone")).toBe(
    "amber",
  );
  await chips[0]!.click();
  await vi.waitFor(() => expect(cards()).toBe(0));
  await vi.waitFor(() =>
    expect((screen.router.state.location.search as { cluster?: string }).cluster).toBe("Pipeline"),
  );
  // Core has no room on the bar at this width, so it comes from the menu of every cluster.
  await clusters.getByRole("button", { name: /more clusters$/ }).click();
  await page.getByRole("menuitemradio", { name: /^Core/ }).click();
  await vi.waitFor(() => expect(cards()).toBe(1));
  await expect.element(button("Shared build cache")).toBeVisible();
  await clusters.getByRole("button", { name: /^All clusters/ }).click();
  await vi.waitFor(() => expect(cards()).toBe(all));

  tab("personal").click();
  await expect.element(button("Book the venue")).toBeVisible();
  // The goal waits on Factory work, so it folds inside Personal.
  expect(cards()).toBe(1);
  await showWaitingTasks();
  await expect.element(button("Public beta")).toBeVisible();
  expect(cards()).toBe(2);
  await expect.element(clusters).not.toBeInTheDocument();
  expect(cardOf("Public beta").textContent).toContain("Factory 1/2");
  expect(screen.container.querySelectorAll("[data-graph-source]")).toHaveLength(0);

  await button("Public beta").click();
  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  await expect.element(drawer.getByText("Linked Factory work")).toBeVisible();
  await drawer.getByRole("button", { name: "Open Shared build cache in Factory" }).click();
  await expect.element(drawer.getByRole("heading", { name: "Shared build cache" })).toBeVisible();
  expect(tab("board").getAttribute("aria-pressed")).toBe("true");
  // The Factory task still names the goal it unlocks, but the goal has no card here.
  await expect.element(drawer.getByRole("button", { name: "Public beta" })).toBeVisible();
  expect(screen.container.querySelector('[data-task-node="goal"]')).toBeNull();
  await userEvent.keyboard("{Escape}");

  tab("personal").click();
  await expect.element(button("Book the venue")).toBeVisible();
  await button("New task").click();
  await page.getByRole("textbox", { name: "Task title" }).fill("Plan the offsite");
  await button("Create task").click();
  await expect.element(drawer.getByRole("heading", { name: "Plan the offsite" })).toBeVisible();
  expect(state.actions).toMatchObject([{ action: "create", domain: "personal" }]);
  expect(tab("personal").getAttribute("aria-pressed")).toBe("true");
  await expect.element(button("Book the venue")).toBeVisible();
});

it("fills a context-only draft and opens exactly the returned thread", async () => {
  const { focusApi, state } = graphApi();
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  await button("Recovery drills").click();
  await button("Start agent").click();
  const ref = { environmentId, threadId: threads[2]!.id };
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${ref.threadId}`),
  );
  expect(state.actions).toEqual([
    {
      action: "start",
      nodeId: "coverage",
      environmentId,
      projectId: PROJECT_ID,
      starterPrompt: null,
      expectedRevision: 3,
    },
  ]);
  expect(readComposerDraftPrompt(ref)).toBe("Walk through a planned failover.");
});

it("keeps completed reports readable on a read-only connection, including at phone width", async () => {
  const { focusApi } = graphApi();
  await using screen = await openFocus(268, {
    focusApi,
    sessionScopes: () => [AuthOrchestrationReadScope],
  });
  await openGraph();
  await page.viewport(387, 812);
  await expect.element(button("New task")).not.toBeInTheDocument();
  await showCompletedTasks();
  await taskButton("Trace collection").click();
  await expect.element(page.getByText("Submitted report")).toBeVisible();
  await expect.element(button("Start agent")).not.toBeInTheDocument();
  const drawer = screen.container.querySelector<HTMLElement>("[data-task-inspector]")!;
  expect(drawer.scrollWidth).toBeLessThanOrEqual(drawer.clientWidth);
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Close inspector")).not.toBeInTheDocument();
});

it("keeps a direct external blocker visible and limits the inspector to a bump and an errand", async () => {
  const { focusApi, state } = graphApi();
  const blocker = graphTask("access", "Signing access", {
    owner: "teammate",
    mode: "probe",
    priority: "p2",
    effectivePriority: "p0",
    unlocksCount: 2,
    unlocksIds: ["cache", "rollout"],
    description: "Enable signing for the next release and confirm access for both build workers.",
    starterPrompt: "Confirm each worker can sign.",
    threadId: threads[3]!.id,
  });
  state.graph = {
    ...state.graph,
    primaryOwner: "alice",
    nodes: [
      blocker,
      graphTask("extra", "Unrelated work", { owner: "teammate" }),
      ...state.graph.nodes,
    ],
    edges: [
      { from: "access", to: "cache", kind: "blocks" },
      { from: "access", to: "rollout", kind: "blocks" },
      ...state.graph.edges,
    ],
  };
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  await expect.element(button("Signing access")).toBeVisible();
  await expect.element(button("Unrelated work")).not.toBeInTheDocument();
  expect(cardOf("Signing access").textContent).toContain("Teammate");
  expect(cardOf("Signing access").querySelector("[data-task-chat]")).toBeNull();
  await button("Filter tasks").click();
  const owners = page.getByRole("checkbox", { name: "All owners" });
  await owners.click();
  await expect.element(button("Unrelated work")).toBeVisible();
  await owners.click();
  await expect.element(button("Unrelated work")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await button("Signing access").click();
  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  await expect.element(drawer.getByText("Review first")).toBeVisible();
  for (const name of [
    "Mark done",
    "Park / Snooze",
    "Queue next",
    "Pin to top of queue",
    "Unpin from queue",
    "Cram into Now",
    "Add to lineup",
    "Remove from lineup",
    "Edit links",
    "Submit report",
    "Add follow-up",
    "Start agent",
    "Open agent chat",
    "P1",
  ])
    await expect.element(drawer.getByRole("button", { name, exact: true })).not.toBeInTheDocument();
  await expect.element(drawer.getByRole("textbox")).not.toBeInTheDocument();
  await expect.element(button("Chat about this")).toBeEnabled();
  await button("Bump priority").click();
  await vi.waitFor(() =>
    expect(state.actions[0]).toEqual({
      environmentId,
      nodeId: "access",
      expectedRevision: 3,
      action: "bump",
    }),
  );
  await button("Chat about this").click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[2]!.id}`),
  );
  expect(state.actions[1]).toMatchObject({
    nodeId: "access",
    action: "discuss",
    requestId: expect.any(String),
  });
});

it("queues a Factory task and offers the lineup in place of cram", async () => {
  const { focusApi, state } = graphApi();
  const ready = {
    environmentId,
    nodeId: "coverage",
    title: "Expand recovery drill coverage",
    landmark: "Recovery drills",
    priority: "p3",
    unlocksCount: 0,
    mode: "ship" as const,
    starterReady: true,
    project: null,
    deadlineAt: null,
    updatedAt: focusTime,
    revision: 3,
  };
  state.board = { ...state.board, factoryBoard: factoryBoard(), readyTasks: [ready] };
  await using screen = await openFocus(268, {
    focusApi: async (request) => {
      const response = await focusApi(request);
      if (state.actions.at(-1)?.action === "promote")
        state.graph = {
          ...state.graph,
          nodes: state.graph.nodes.map((node) =>
            node.id === "coverage" ? { ...node, queueTopAt: focusTime } : node,
          ),
        };
      return response;
    },
  });
  refresh();
  await openGraph();
  const graph = page.elementLocator(
    screen.container.querySelector<HTMLElement>("[data-task-viewport]")!,
  );
  await graph.getByRole("button", { name: "Recovery drills", exact: true }).click();
  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  await drawer.getByRole("button", { name: "Add to lineup", exact: true }).click();
  await expect.element(drawer.getByText("In lineup", { exact: true })).toBeVisible();
  await expect
    .element(drawer.getByRole("button", { name: "Remove from lineup", exact: true }))
    .toBeEnabled();
  await expect.element(button("Cram into Now")).not.toBeInTheDocument();
  await expect
    .element(drawer.getByRole("button", { name: "Add to lineup", exact: true }))
    .not.toBeInTheDocument();
  expect(
    screen.container.querySelector('[data-task-card="coverage"] [data-in-lineup]'),
  ).not.toBeNull();
  const inspectorAction = (name: string) => drawer.getByRole("button", { name, exact: true });
  await inspectorAction("Remove from lineup").click();
  await inspectorAction("Pin to top of queue").click();
  await inspectorAction("Unpin from queue").click();
  await expect.element(inspectorAction("Pin to top of queue")).toBeEnabled();
  expect(state.actions).toMatchObject([
    { action: "set_lineup", before: [], after: ["coverage"] },
    { action: "set_lineup", before: ["coverage"], after: [] },
    {
      action: "set_lineup",
      before: [],
      after: [],
      queuePinnedBefore: [],
      queuePinnedAfter: ["coverage"],
    },
    {
      action: "set_lineup",
      before: [],
      after: [],
      queuePinnedBefore: ["coverage"],
      queuePinnedAfter: [],
    },
  ]);
  await inspectorAction("Add to lineup").click();
  await inspectorAction("Queue next").click();
  await inspectorAction("Unpin from queue").click();
  await vi.waitFor(() => expect(state.actions).toHaveLength(7));
  expect(state.actions.slice(-3)).toEqual([
    { environmentId, action: "set_lineup", before: [], after: ["coverage"] },
    { environmentId, nodeId: "coverage", action: "promote", expectedRevision: 3 },
    { environmentId, nodeId: "coverage", action: "clear_queue", expectedRevision: 3 },
  ]);
});

it("opens the lineup from the toolbar, keeps it open while a slot is cleared, filled and added, and closes it on a pick", async () => {
  const { focusApi, state } = graphApi();
  state.board = {
    ...state.board,
    readyTasks: [
      {
        environmentId,
        nodeId: "coverage",
        title: "Expand recovery drill coverage",
        landmark: "Recovery drills",
        priority: "p3",
        unlocksCount: 0,
        mode: "ship" as const,
        starterReady: true,
        project: null,
        deadlineAt: null,
        updatedAt: focusTime,
        revision: 3,
      },
    ],
  };
  state.board = { ...state.board, factoryBoard: factoryBoard("coverage") };
  await using screen = await openFocus(268, { focusApi });
  refresh();
  await openGraph();
  // The lineup is a popup of the toolbar's chip, so it lives outside the graph's own element.
  const tray = () => document.querySelector<HTMLElement>("[data-lineup-tray]")!;
  const slots = (kind: string) => tray().querySelectorAll(`[data-lineup-slot="${kind}"]`).length;
  const card = () => screen.container.querySelector<HTMLElement>('[data-task-card="coverage"]')!;
  await vi.waitFor(() => expect(card().querySelector("[data-in-lineup]")).not.toBeNull());
  expect(document.querySelector("[data-lineup-tray]")).toBeNull();
  const chip = page.getByRole("button", { name: /^Factory lineup/ });
  await chip.click();
  await vi.waitFor(() => expect(tray()).not.toBeNull());
  const size = Number(tray().querySelector("[data-roster-stepper]")!.textContent);
  const filled = slots("filled");
  expect(filled).toBeGreaterThan(0);
  expect(filled + slots("empty")).toBe(size);
  expect(tray().querySelector("[data-graph-lineup]")!.textContent).toBe(`Lineup ${filled}/${size}`);
  expect(chip.element().textContent).toBe(`Lineup${filled}/${size}`);
  // One click on the slot removes the task and leaves a dashed empty slot in its place.
  const remove = { name: "Remove Recovery drills from the lineup" };
  await page.elementLocator(tray()).getByRole("button", remove).click();
  await vi.waitFor(() => expect(slots("filled")).toBe(filled - 1));
  expect(slots("empty")).toBe(size - filled + 1);
  await vi.waitFor(() => expect(card().querySelector('[data-lineup-toggle="add"]')).not.toBeNull());
  expect(card().querySelector("[data-in-lineup]")).toBeNull();
  await page
    .elementLocator(tray())
    .getByRole("button", { name: /^Fill slot/ })
    .first()
    .click();
  await page.getByRole("textbox", { name: "Find a task" }).fill("Recovery");
  await page.getByRole("button", { name: /P1.*Recovery drills/i }).click();
  await vi.waitFor(() => expect(slots("filled")).toBe(filled));
  expect(card().querySelector("[data-in-lineup]")).not.toBeNull();
  await page.elementLocator(tray()).getByRole("button", { name: "Add a lineup slot" }).click();
  await vi.waitFor(() => expect(slots("empty")).toBe(size - filled + 1));
  expect(chip.element().textContent).toBe(`Lineup${filled}/${size + 1}`);
  // Picking a slot's task is the one thing that closes the lineup.
  const inspector = page.getByRole("complementary", { name: "Task inspector" });
  await page
    .elementLocator(tray())
    .getByRole("button", { name: /^Slot \d+: Recovery drills$/ })
    .click();
  await expect.element(inspector.getByRole("heading", { name: "Recovery drills" })).toBeVisible();
  await vi.waitFor(() => expect(document.querySelector("[data-lineup-tray]")).toBeNull());
  await button("Close inspector").click();
  await page.elementLocator(card()).getByRole("button", remove).click();
  await vi.waitFor(() => expect(card().querySelector('[data-lineup-toggle="add"]')).not.toBeNull());
  await vi.waitFor(() =>
    expect(chip.element().textContent).toBe(`Lineup${filled - 1}/${size + 1}`),
  );
  await expect.element(inspector).not.toBeInTheDocument();
  expect(state.actions).toMatchObject([
    { action: "set_lineup", after: [] },
    { action: "set_lineup", after: ["coverage"] },
    { action: "set_lineup", before: ["coverage"], after: ["coverage"], size: size + 1 },
    { action: "set_lineup", after: [] },
  ]);
});

it("keeps both lineup resizes visible through a stale poll and the first write receipt", async () => {
  const { focusApi: serve, state } = graphApi();
  state.board = {
    ...state.board,
    needsYou: [],
    factoryBoard: { ...factoryBoard("rollout"), queuePinned: [], lineupSize: 4 },
  };
  const stale = "2026-12-14T10:23:16.000Z";
  const fresh = "2026-12-14T10:23:17.000Z";
  const pollStarted = Promise.withResolvers<void>();
  const releasePoll = Promise.withResolvers<void>();
  const writes: Array<ReturnType<typeof Promise.withResolvers<void>>> = [];
  let holdPoll = false;
  const focusApi = async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/ops-strip") && holdPoll) {
      holdPoll = false;
      const snapshot = { ...state.board, updatedAt: stale };
      pollStarted.resolve();
      await releasePoll.promise;
      return Response.json(snapshot);
    }
    if (path.endsWith("/graph/action") && (await request.clone().json()).action === "set_lineup") {
      const write = Promise.withResolvers<void>();
      writes.push(write);
      await write.promise;
      await serve(request);
      if (writes.length === 2) state.board = { ...state.board, updatedAt: fresh };
      return Response.json({ environmentId, nodeId: null, lineup: state.board.factoryBoard });
    }
    return serve(request);
  };

  await using _screen = await openFocus(268, { focusApi });
  refresh();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup1/4");
  holdPoll = true;
  refresh();
  await pollStarted.promise;

  const board = () =>
    appAtomRegistry.get(focusEnvironment.servers).find((s) => s.environmentId === environmentId)
      ?.board;
  const sizes: number[] = [];
  const unsubscribe = appAtomRegistry.subscribe(focusEnvironment.servers, () => {
    const size = board()?.factoryBoard?.lineupSize;
    if (size !== undefined && size !== sizes.at(-1)) sizes.push(size);
  });
  using _unsub = { [Symbol.dispose]: unsubscribe };

  const addSlot = page.getByRole("button", { name: "Add a lineup slot" });
  await addSlot.click();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup1/5");
  await addSlot.click();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup1/6");
  releasePoll.resolve();
  await vi.waitFor(() => expect(board()?.updatedAt).toBe(stale));
  expect(lineupHeader().element().textContent).toBe("Lineup1/6");
  expect(writes).toHaveLength(1);

  writes[0]!.resolve();
  await vi.waitFor(() => expect(writes).toHaveLength(2));
  expect(lineupHeader().element().textContent).toBe("Lineup1/6");
  writes[1]!.resolve();
  await vi.waitFor(() => expect(board()?.updatedAt).toBe(fresh));
  expect(lineupHeader().element().textContent).toBe("Lineup1/6");
  expect(sizes).toEqual([5, 6]);
  expect(state.actions).toMatchObject([
    { action: "set_lineup", size: 5, before: ["rollout"], after: ["rollout"] },
    { action: "set_lineup", size: 6, before: ["rollout"], after: ["rollout"] },
  ]);
});

it("fits the graph's command and scope bars in two rows with nothing scrolling sideways", async () => {
  const { focusApi, state } = graphApi();
  const clusters = [
    "Pipeline",
    "Incidents",
    "Research",
    "Core",
    "Storage layer",
    "Stability",
    "Runner base images",
    "Merge queue",
    "Tooling",
    "Docs",
    "Onboarding",
    "Website",
  ];
  const lanes = ["repair", "product", "hardening"] as const;
  state.graph = {
    ...state.graph,
    factoryHealth: {
      connected: true,
      unlaunchableCount: 0,
      runningCount: 6,
      queuedCount: 5,
      escalatedCount: 1,
      shippedCount: 3,
      doomLoopWarnings: 0,
      longAutoWarnings: 0,
      lanes: [],
      items: [],
    },
    nodes: state.graph.nodes.map((node, i) => ({
      ...node,
      project: clusters[i % clusters.length]!,
      lane: lanes[i % lanes.length]!,
      ...(node.id === "coverage" ? { deadlineAt: "2000-01-01T00:00:00Z" } : {}),
      ...(node.id === "notes" ? { autonomy: "auto" as const, escalated: true } : {}),
    })),
  };
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  const q = (selector: string) => screen.container.querySelector<HTMLElement>(selector)!;
  const cluster = () => (screen.router.state.location.search as { cluster?: string }).cluster;
  // A truncated label is cut on purpose and a screen-reader-only one is a pixel wide.
  // Anything else wider than its own box would scroll or spill. The search field is the
  // app's shared input, which lays its key hint over its own inner edge.
  const spilling = (...roots: HTMLElement[]) =>
    roots
      .flatMap((root) => [root, ...root.querySelectorAll<HTMLElement>("*")])
      .filter(
        (el) =>
          el.clientWidth > 1 &&
          el.scrollWidth > el.clientWidth &&
          !el.matches(
            '[data-slot="input-group"], [data-slot="input-group"] *, :has(> [data-slot="input-group"])',
          ) &&
          getComputedStyle(el).textOverflow !== "ellipsis",
      )
      .map((el) => `${el.tagName.toLowerCase()} ${el.textContent?.slice(0, 40)}`);
  const chips = () => [...screen.container.querySelectorAll<HTMLElement>("[data-graph-cluster]")];
  const shown = () => chips().filter((chip) => chip.checkVisibility());
  const fits: number[] = [];
  // The graph's pane beside the 268px sidebar: 1012px and 1600px.
  for (const pane of [1012, 1600]) {
    await page.viewport(pane + 268, 970);
    await vi.waitFor(() => expect(q("[data-graph-view]").clientWidth).toBe(pane));
    const bars = [q("[data-graph-toolbar]"), q("[data-graph-scope]")];
    await vi.waitFor(() => expect(spilling(...bars)).toEqual([]));
    expect(bars[0]!.offsetHeight + bars[1]!.offsetHeight).toBeLessThanOrEqual(96);
    // Every chip on show is whole: inside the cluster group, on its one row.
    const strip = q("[data-graph-clusters]").getBoundingClientRect();
    for (const chip of shown()) {
      const box = chip.getBoundingClientRect();
      expect(box.right).toBeLessThanOrEqual(strip.right + 0.5);
      expect(box.bottom).toBeLessThanOrEqual(strip.bottom + 0.5);
    }
    // The strip measures itself once the pane has its new width.
    await vi.waitFor(() => expect(shown().length).toBeGreaterThan(fits.at(-1) ?? 0));
    fits.push(shown().length);
  }
  expect(fits[1]).toBeGreaterThan(fits[0]!);
  expect(fits[1]).toBeLessThan(chips().length);

  // The clusters that do not fit are one menu away, and the menu never scrolls sideways.
  await page.viewport(1012 + 268, 970);
  await vi.waitFor(() => expect(shown().length).toBe(fits[0]));
  const last = chips().at(-1)!;
  expect(last.checkVisibility()).toBe(false);
  const name = last.dataset.graphCluster!;
  const more = page.getByRole("button", { name: /^\d+ more clusters$/ });
  const choices = page.getByRole("menuitemradio");
  // Escape closes the menu alone and leaves the graph open behind it.
  await more.click();
  await expect.element(choices.first()).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(choices).toHaveLength(0);
  expect(q("[data-graph-scope]")).not.toBeNull();
  await more.click();
  // All clusters leads the list, then every cluster, on the strip or not.
  await expect.element(choices).toHaveLength(chips().length + 1);
  expect(spilling(document.querySelector<HTMLElement>('[data-slot="menu-popup"]')!)).toEqual([]);
  await page.getByPlaceholder("Find a cluster").fill(name);
  await expect.element(choices).toHaveLength(1);
  await choices.click();
  await vi.waitFor(() => expect(cluster()).toBe(name));
  // A chosen cluster that has no room on the strip shows on the menu's button.
  await expect
    .element(page.getByRole("button", { name: new RegExp(`^Cluster: ${name}\\.`) }))
    .toBeVisible();
  expect(spilling(q("[data-graph-toolbar]"), q("[data-graph-scope]"))).toEqual([]);
  await button("Clear filters").click();
  await vi.waitFor(() => expect(cluster()).toBeUndefined());
  await expect.element(button("Clear filters")).not.toBeInTheDocument();

  // The Factory's health counts escalations, and its count narrows the graph to them.
  const health = q("[data-factory-strip]");
  expect(health.textContent).not.toContain("escalated");
  await page.elementLocator(health).click();
  await button("Show 1 escalated task").click();
  await expect
    .element(
      page.getByRole("group", { name: "Owner" }).getByRole("button", { name: /^Needs you\s*1$/ }),
    )
    .toHaveAttribute("aria-pressed", "true");
  expect(screen.container.querySelectorAll("[data-task-node]")).toHaveLength(1);
});

it("nests subtasks under their parent, offers the parent chat or a linked agent, and colors clusters", async () => {
  const { focusApi, state } = graphApi();
  state.graph = {
    ...state.graph,
    nodes: [
      ...state.graph.nodes.map((n) =>
        n.id === "cache"
          ? { ...n, project: "Core", blockedBy: ["warm"] }
          : n.id === "notes"
            ? { ...n, project: "Research" }
            : n,
      ),
      graphTask("warm", "Warm the cache", {
        parentId: "cache",
        project: "Core",
        starterPrompt: "Prime both regions.",
      }),
      graphTask("probe", "Probe cold starts", {
        parentId: "cache",
        project: "Core",
        threadId: threads[1]!.id,
        environmentId,
        threadStatus: "running",
      }),
      graphTask("loose", "Loose end", { parentId: "notes", project: "Research" }),
    ],
    edges: [
      ...state.graph.edges,
      { from: "warm", to: "cache", kind: "blocks" },
      { from: "warm", to: "cache", kind: "parent" },
      { from: "probe", to: "cache", kind: "parent" },
      { from: "loose", to: "notes", kind: "parent" },
    ],
  };
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  const q = (selector: string) => screen.container.querySelector<HTMLElement>(selector);
  const status = (selector: string) =>
    q(selector + " [data-task-status]")?.getAttribute("data-task-status");
  for (const id of ["warm", "probe", "loose"]) expect(q(`[data-task-node="${id}"]`)).toBeNull();
  expect(
    [...screen.container.querySelectorAll('[data-blocker="cache"][data-subtask]')].map((row) =>
      row.getAttribute("data-subtask"),
    ),
  ).toEqual(["probe", "warm"]);
  expect(screen.container.querySelector("button button")).toBeNull();
  expect(status('[data-task-card="cache"]')).toBe("working");
  expect(q('[data-task-card="cache"] [data-task-chat]')).not.toBeNull();
  expect(status('[data-subtask="probe"]')).toBe("working");
  expect(status('[data-subtask="warm"]')).toBe("starter");
  expect(status('[data-task-card="notes"]')).toBe("starter");
  expect(q('[data-task-card="notes"] [data-task-chat]')).toBeNull();
  expect(status('[data-task-card="docs"]')).toBe("ready");
  expect(q('[data-task-card="latency"]')).toBeNull();
  await showWaitingTasks();
  expect(q('[data-waiting-group="auto"] [data-task-card="latency"]')).not.toBeNull();
  expect(q('[data-waiting-group="auto"] [data-task-card="mobile"]')).not.toBeNull();
  expect(status('[data-task-card="latency"]')).toBe("blocked");
  expect(q('[data-task-card="latency"]')!.textContent).toContain("Waiting on 1");
  expect(q('[data-task-card="mobile"]')!.textContent).toContain("Waiting on 2");
  expect(q('[data-task-card="latency"]')!.getBoundingClientRect().top).toBeGreaterThan(
    q('[data-task-card="cache"]')!.getBoundingClientRect().bottom,
  );
  // A cluster keeps one tone on its filter chip and its card header.
  const chips = q('[role="group"][aria-label="Factory cluster"]')!;
  const chipTone = (name: string) =>
    [...chips.querySelectorAll("button")]
      .find((chip) => chip.textContent?.startsWith(name))
      ?.querySelector("[data-cluster-tone]")
      ?.getAttribute("data-cluster-tone");
  expect(chipTone("Core")).toBe("emerald");
  expect(chipTone("Research")).toBe("violet");
  for (const [id, cluster] of [
    ["cache", "Core"],
    ["notes", "Research"],
    ["docs", "render"],
  ] as const) {
    expect(q(`[data-task-card="${id}"] [data-cluster-tone]`)!.dataset.clusterTone).toBe(
      chipTone(cluster),
    );
  }
  const subtask = (id: string) => page.elementLocator(q(`[data-subtask="${id}"] button`)!);
  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  const choice = (name: string) => page.getByRole("button", { name: new RegExp("^" + name) });
  // A started subtask and a subtask whose parent has no chat both open in the inspector.
  await subtask("probe").click();
  await expect.element(drawer.getByRole("heading", { name: "Probe cold starts" })).toBeVisible();
  await expect.element(choice("Send to parent chat")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await subtask("loose").click();
  await expect.element(drawer.getByRole("heading", { name: "Loose end" })).toBeVisible();
  await expect.element(choice("Send to parent chat")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  // An unstarted subtask of a task with a chat asks which way to start.
  await subtask("warm").click();
  await expect.element(choice("Send to parent chat")).toBeVisible();
  await expect.element(choice("Start as linked agent")).toBeVisible();
  await expect.element(drawer).toBeVisible();
  await choice("Send to parent chat").click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[0]!.id}`),
  );
  await openGraph();
  await subtask("warm").click();
  await expect.element(drawer.getByRole("heading", { name: "Warm the cache" })).toBeVisible();
  expect(q("[data-task-inspector] [data-parent-chat]")).not.toBeNull();
  await drawer.getByRole("button", { name: /^Start as linked agent/ }).click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[2]!.id}`),
  );
  expect(state.actions).toEqual([
    { action: "send_to_parent", environmentId, nodeId: "warm", expectedRevision: 3 },
    {
      action: "start",
      environmentId,
      nodeId: "warm",
      expectedRevision: 3,
      parentThreadId: threads[2]!.id,
    },
  ]);
});

it("renders the lineup with Review, Plan, and threadless Start tasks and starts a task in one click", async () => {
  const { focusApi, state } = graphApi();
  state.board = {
    ...state.board,
    incidents: [],
    needsYou: [],
    taskLinks: [
      {
        threadId: threads[0]!.id,
        nodeId: "notes",
        priority: "p0",
        mode: "probe",
        phase: "ready_for_review",
      },
      {
        threadId: threads[1]!.id,
        nodeId: "rollout",
        priority: "p1",
        mode: "probe",
        phase: "idle",
        planReady: true,
      },
    ],
    readyTasks: [
      {
        environmentId,
        nodeId: "coverage",
        title: "Expand recovery drill coverage",
        landmark: "Recovery drills",
        priority: "p1",
        unlocksCount: 2,
        mode: "ship",
        starterReady: true,
        project: null,
        deadlineAt: null,
        updatedAt: focusTime,
        revision: 3,
      },
    ],
  };
  state.board = {
    ...state.board,
    factoryBoard: factoryBoard("notes", "rollout", "coverage", "triage"),
    gatedTasks: [
      { ...state.board.readyTasks![0]!, nodeId: "triage", landmark: "Choose a priority" },
    ],
  };
  await using screen = await openFocus(296, { focusApi });
  refresh();
  const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  await vi.waitFor(() => {
    expect(sidebar.querySelector('[data-focus-badge="review"]')).not.toBeNull();
    expect(sidebar.querySelector('[data-focus-badge="plan"]')).not.toBeNull();
    expect(sidebar.querySelector('[data-focus-task="coverage"]')).not.toBeNull();
    expect(sidebar.querySelector('[data-focus-task="coverage"] [data-task-priority]')).toBeNull();
    const gate = sidebar.querySelector('[data-focus-task="triage"]');
    expect(gate?.querySelector('[data-focus-badge="needs_you"]')?.textContent).toBe("Needs you");
    expect(gate?.querySelector("[data-sidebar-action-for]")).toBeNull();
  });
  const startButton = page.getByRole("button", { name: "Start Recovery drills" });
  await expect.element(startButton).toBeEnabled();
  using _clock = afterSidebarShift();
  await startButton.click();
  await vi.waitFor(() =>
    expect(state.actions).toContainEqual({
      environmentId,
      nodeId: "coverage",
      expectedRevision: 3,
      action: "start",
    }),
  );
});

it("groups work by owner, answers an escalation's question and hands the task back to a person", async () => {
  const { focusApi, state } = graphApi();
  state.graph = {
    ...state.graph,
    factoryHealth: {
      connected: true,
      unlaunchableCount: 1,
      runningCount: 1,
      queuedCount: 2,
      escalatedCount: 1,
      shippedCount: 0,
      doomLoopWarnings: 0,
      longAutoWarnings: 0,
      lanes: [{ lane: "repair", active: 1, cap: 2, queued: 2 }],
      items: [],
    },
    nodes: state.graph.nodes.map((n) =>
      n.id === "notes"
        ? {
            ...n,
            autonomy: "auto",
            escalated: true,
            lane: "repair",
            state: "waiting_human",
            humanQuestion: "The notes disagree with the changelog. Retry or park?",
            humanOptions: ["Park", "Retry once"],
            humanRecommended: "Retry once",
          }
        : n,
    ),
  };
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  await vi.waitFor(() => expect(taskGroup("Changelog review")).toBe("needs_you"));
  expect(taskGroup("Release controls")).toBe("crafts");
  expect(taskGroup("Shared build cache")).toBe("active");
  expect(cardOf("Changelog review").getAttribute("data-task-owner")).toBe("escalated");
  expect(cardOf("Changelog review").textContent).toContain(
    "The notes disagree with the changelog. Retry or park?",
  );
  // An autonomous task takes no lineup seat once the Factory launches it.
  expect(cardOf("Shared build cache").querySelector("[data-lineup-toggle]")).toBeNull();
  expect(cardOf("Release controls").querySelector("[data-lineup-toggle]")).not.toBeNull();
  const strip = screen.container.querySelector<HTMLElement>("[data-factory-strip]")!;
  expect(strip.getAttribute("data-factory-strip")).toBe("critical");
  expect(strip.getAttribute("aria-label")).toBe(
    "Factory health. Auto: 1 running, 2 queued, 1 escalated, 1 unlaunchable",
  );

  const escalated = page
    .getByRole("group", { name: "Owner" })
    .getByRole("button", { name: /^Needs you\s*1$/ });
  await escalated.click();
  expect(screen.container.querySelectorAll("[data-task-node]")).toHaveLength(1);
  await escalated.click();
  await expect.element(button("Shared build cache")).toBeVisible();

  await taskButton("Changelog review").click();
  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  await expect.element(drawer.getByText("Repair lane")).toBeVisible();
  await drawer.getByRole("textbox", { name: "Reply to the agent" }).fill("rebase first");
  await drawer.getByRole("button", { name: /^Retry once/ }).click();
  await vi.waitFor(() =>
    expect(state.actions).toContainEqual({
      environmentId,
      action: "reply_task",
      taskId: "notes",
      message: "rebase first",
      options: ["Retry once"],
    }),
  );
  // The answer clears the question and returns the task to active work.
  await expect.element(drawer.getByRole("button", { name: /^Retry once/ })).not.toBeInTheDocument();
  await vi.waitFor(() => expect(taskGroup("Changelog review")).toBe("active"));

  await drawer.getByRole("button", { name: /^Human/ }).click();
  await vi.waitFor(() =>
    expect(state.actions).toContainEqual({
      environmentId,
      taskId: "notes",
      expectedRevision: 4,
      action: "set_autonomy",
      autonomy: "human",
    }),
  );
  await vi.waitFor(() => expect(taskGroup("Changelog review")).toBe("crafts"));
  expect(cardOf("Changelog review").getAttribute("data-task-owner")).toBe("human");
});

it("edits personal priorities against the current revision and refreshes the graph", async () => {
  const { focusApi, state } = graphApi();
  await using _screen = await openFocus(268, { focusApi });
  await openGraph();
  await taskButton("Changelog review").click();
  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  await expect
    .element(drawer.getByRole("button", { name: /^Auto/ }))
    .toHaveAttribute("aria-pressed", "true");
  for (const [i, priority] of ["p1", "p2", "p3", "p0"].entries()) {
    const toggle = drawer.getByRole("button", { name: priority.toUpperCase(), exact: true });
    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
    expect(state.actions[i]).toEqual({
      environmentId,
      nodeId: "notes",
      action: "priority",
      expectedRevision: 3 + i,
      priority,
    });
  }
});

it("gives live agents and the lineup a page each, and leaves queued work to one sidebar line", async () => {
  const { focusApi, state } = graphApi();
  state.board = {
    ...quietBoard(),
    factoryBoard: { ...factoryBoard(), queuePinned: [], lineupSize: 1 },
    readyTasks: ["Rotate keys", "Trim logs"].map((title, i) => ({
      environmentId,
      nodeId: `ready-${i}`,
      title,
      priority: "p2",
      unlocksCount: 0,
      mode: "ship" as const,
      starterReady: true,
      project: null,
      deadlineAt: null,
      updatedAt: focusTime,
      revision: 1,
    })),
  };
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  const nav = page.getByRole("group", { name: "Factory view" });
  const view = () => screen.container.querySelector<HTMLElement>("[data-graph-view]")!.dataset;

  await nav.getByRole("button", { name: "Lineup & history" }).click();
  await expect.element(page.getByRole("heading", { name: /^Next in lineup/ })).toBeVisible();
  await expect.element(page.getByRole("heading", { name: /^Lineup history/ })).toBeVisible();
  await expect
    .element(
      page
        .elementLocator(sidebarOf(screen))
        .getByRole("button", { name: /more tasks? in Factory$/ }),
    )
    .toBeVisible();

  await nav.getByRole("button", { name: "Live agents" }).click();
  await vi.waitFor(() => expect(view()).toMatchObject({ graphView: "live" }));
});

it("asks a question once: in the open task card, or above the composer when it is closed", async () => {
  const { focusApi, state } = graphApi();
  state.board = {
    ...quietBoard(),
    taskLinks: [{ nodeId: "asks", threadId, domain: "factory", mode: "ship", phase: "working" }],
  };
  state.graph = {
    ...state.graph,
    nodes: [
      graphTask("asks", "Nightly export", {
        threadId,
        environmentId,
        state: "waiting_human",
        humanQuestion: "Roll back the export?",
        humanOptions: ["Keep it", "Roll back"],
        humanRecommended: "Roll back",
      }),
    ],
  };
  await using screen = await openFocus(268, { focusApi });
  await page.viewport(1600, 970);
  refresh();
  appAtomRegistry.refresh(focusEnvironment.graph({ environmentId }));
  const places = () =>
    [...screen.container.querySelectorAll<HTMLElement>("[data-task-reply]")]
      .filter((card) => card.checkVisibility())
      .map((card) => (card.closest("[data-thread-details-card]") ? "card" : "composer"));
  await vi.waitFor(() => expect(places()).toEqual(["card"]));
  await page
    .getByRole("button", { name: /thread details/i })
    .first()
    .click();
  await vi.waitFor(() => expect(places()).toEqual(["composer"]));
  await page
    .getByRole("button", { name: /thread details/i })
    .first()
    .click();
  await vi.waitFor(() => expect(places()).toEqual(["card"]));
});
