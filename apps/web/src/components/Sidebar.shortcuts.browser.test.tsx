import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { createMemoryHistory } from "@tanstack/react-router";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthStandardClientScopes, AuthOrchestrationReadScope, ThreadId } from "@t3tools/contracts";
import { DEFAULT_KEYBINDINGS, compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { DEFAULT_SERVER_SETTINGS, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  dispatchedCommands,
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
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
import { openCommandPalette } from "../commandPaletteBus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSession } from "../state/session";
import { focusEnvironment } from "../state/focus";
import { startThreadNotifications } from "./ThreadNotificationCoordinator";
import { readComposerDraftPrompt, useComposerDraftStore } from "../composerDraftStore";
import { graphApi, graphTask } from "../../test/graphFixture";
import { openFocus } from "../../test/openFocus";
import { writeStoredGraphSkin } from "./graph/graphSkin";
import "~/index.css";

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
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const path = (id: string) => `/${ENVIRONMENT_ID}/${id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [path(first.id)] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const composer = page.getByTestId("composer-editor");
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}e{/Control}");
  await vi.waitFor(() => expect(router.history.location.pathname).toBe(path(second.id)));
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}e{/Control}");
  await vi.waitFor(() => expect(router.history.location.pathname).toBe(path(third.id)));
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}q{/Control}");
  await vi.waitFor(() => expect(router.history.location.pathname).toBe(path(second.id)));

  const input = document.createElement("input");
  document.body.append(input);
  using _input = { [Symbol.dispose]: () => input.remove() };
  for (const attribute of ["data-keybinding-capture", "data-terminal-owner"]) {
    input.setAttribute(attribute, attribute === "data-terminal-owner" ? "drawer" : "");
    input.focus();
    await userEvent.keyboard("{Control>}e{/Control}");
    expect(router.history.location.pathname).toBe(path(second.id));
    input.removeAttribute(attribute);
  }

  // A focused widget that claims a thread jump (the SSH host suggestions) keeps it.
  input.addEventListener("keydown", (event) => event.stopPropagation());
  input.focus();
  await userEvent.keyboard("{Meta>}1{/Meta}");
  expect(router.history.location.pathname).toBe(path(second.id));
});

const environmentId = ENVIRONMENT_ID;
// The fixtures carry more live Factory work than the default four slots, and only members surface.
const roomy = {
  settings: { factoryRoster: { size: 12, locked: [], benched: [], emptySlots: 0 } },
};
const lineupHeader = () => page.getByRole("button", { name: /^Lineup/ }).first();
const refresh = () => appAtomRegistry.refresh(focusEnvironment.board(environmentId));

// The native sidebar ignores pointer presses for 500ms after a row moves under the cursor.
function afterSidebarShift() {
  const now = performance.now.bind(performance);
  return vi.spyOn(performance, "now").mockImplementation(() => now() + 501);
}

it("distinguishes first load, offline, signed out, empty and unsupported on a 208px sidebar", async () => {
  let code = 503;
  const waiting = Promise.withResolvers<void>();
  let board = data();
  await using screen = await openFocus(208, {
    focusApi: async () => {
      await waiting.promise;
      return Response.json(code === 200 ? board : { error: "Unavailable" }, { status: code });
    },
  });
  const needs = page.getByRole("button", { name: /^Blocked/ });
  await expect.element(needs).toBeVisible();
  expect(needs.element().textContent).toBe("Blocked");
  waiting.resolve();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect.element(retry).toBeVisible();
  expect(needs.element().textContent).toContain("Offline");
  await expect
    .element(page.getByText("Factory is clean. Triage tasks from Intake or open the Task Graph."))
    .not.toBeInTheDocument();
  code = 401;
  await retry.click();
  await expect.element(page.getByText("Sign in", { exact: true }).first()).toBeVisible();
  code = 200;
  refresh();
  await expect.element(page.getByRole("button", { name: "Hold rollout" })).toBeVisible();
  const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  expect(sidebar.getBoundingClientRect().width).toBe(208);
  expect(sidebar.querySelector('[data-lineup-state="needs_you"]')?.textContent).toContain(
    "Needs you",
  );
  // The sidebar's resize handle intentionally extends past its right edge.
  const bounds = sidebar.getBoundingClientRect();
  for (const row of sidebar.querySelectorAll<HTMLElement>(
    '[data-sidebar-row], [data-slot="toggle-group"]',
  )) {
    const rect = row.getBoundingClientRect();
    expect(rect.right).toBeLessThanOrEqual(bounds.right);
    expect(rect.left).toBeGreaterThanOrEqual(bounds.left);
  }
  board = { ...board, needsYou: [], activeSlots: { ...board.activeSlots, items: [], used: 0 } };
  refresh();
  await expect
    .element(page.getByText("Factory is clean. Triage tasks from Intake or open the Task Graph."))
    .toBeVisible();
  await expect.element(needs).not.toBeInTheDocument();
  code = 404;
  refresh();
  await expect.element(page.getByText("Factory", { exact: true })).not.toBeInTheDocument();
  await expect.element(page.getByText(threads[1]!.title, { exact: true }).first()).toBeVisible();
  code = 200;
  board = data();
  refresh();
  await expect.element(needs).toBeVisible();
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
    const saves: unknown[] = [];
    using _save = answerRpc("server.updateSettings", (input: { patch: unknown }) => {
      saves.push(input.patch);
      return Effect.succeed(DEFAULT_SERVER_SETTINGS);
    });
    const board = data();
    await using screen = await openFocus(
      268,
      {
        acceptCommands: true,
        settings: {
          factoryRoster: { size: 1, locked: ["node:release"], benched: [], emptySlots: 0 },
        },
        focusApi: () =>
          Response.json({
            ...board,
            needsYou: [],
            activeSlots: { ...board.activeSlots, items: [] },
            taskLinks: [
              { threadId, nodeId: "release", mode: "ship", domain: "factory", phase: "completed" },
            ],
          }),
      },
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
      expect(saves).toMatchObject([{ factoryRoster: { locked: [], emptySlots: 1 } }]),
    );
    const settlements = () =>
      dispatchedCommands().filter((command) => command.type === "thread.settle");
    if (action === "Unlock & settle")
      await vi.waitFor(() => expect(settlements()).toMatchObject([{ threadId }]));
    else expect(settlements()).toEqual([]);
  },
);

it("opens recently completed Factory chats below the clean state and keeps collapsed rows out of navigation", async () => {
  const history = Array.from({ length: 11 }, (_, index) => ({
    ...threadWithHistory("past-" + index, 1),
    title: "Past release " + index,
    olderSettled: true as const,
  }));
  const board = data();
  const items = history.map((thread) => ({
    ...board.activeSlots.items[0]!,
    id: thread.id,
    threadId: thread.id,
    title: thread.title,
  }));
  await using screen = await openFocus(
    268,
    {
      focusApi: () =>
        Response.json({
          ...board,
          needsYou: [],
          activeSlots: { ...board.activeSlots, items },
          taskLinks: history.map(({ id }) => ({
            threadId: id,
            nodeId: id,
            mode: "ship",
            domain: "factory",
            phase: "completed",
          })),
        }),
    },
    [threads[0]!, ...history],
  );
  refresh();
  const sidebar = page.elementLocator(
    screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!,
  );
  const shelf = sidebar.getByRole("button", { name: /^Recently done/ });
  await expect.element(sidebar.getByText(/Factory is clean/)).toBeVisible();
  await expect.element(shelf).toHaveTextContent("Recently done(11)");
  await expect.element(shelf).toHaveAttribute("aria-expanded", "false");
  const rows = sidebar.getByRole("button", { name: /Past release/ });
  await expect.element(rows).not.toBeInTheDocument();
  using _clock = afterSidebarShift();
  await shelf.click();
  await expect.element(rows).toHaveLength(10);
  (rows.first().element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(shelf).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(rows).not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(rows).toHaveLength(10);
  await sidebar.getByRole("button", { name: "Show more" }).click();
  await expect.element(rows).toHaveLength(11);
  const target = rows.last();
  const ref = parseScopedThreadKey(target.element().getAttribute("data-sidebar-row")!)!;
  await target.click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${ref.environmentId}/${ref.threadId}`),
  );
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
      focusApi: (request) => decisionData(new URL(request.url).pathname) ?? Response.json(data()),
      ...roomy,
    },
    threads.map((thread, index) => (index === 1 ? { ...thread, olderSettled: true } : thread)),
  );
  const { router } = screen;
  const toggle = page.getByText("Factory", { exact: true }).first();
  await expect.element(toggle).toBeVisible();
  await expect.element(page.getByText("Blocked", { exact: true })).toBeVisible();
  const primary = page.getByRole("button", { name: "Hold rollout" });
  await expect.element(primary).toBeVisible();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup8/12");
  await expect.element(page.getByRole("group", { name: "Lineup size" })).toBeVisible();
  await userEvent.keyboard("{Alt>}a{/Alt}");
  await expect.element(page.getByText("Blocked", { exact: true })).not.toBeInTheDocument();
  await userEvent.keyboard("{Alt>}a{/Alt}");
  await expect.element(page.getByText("Blocked", { exact: true })).toBeVisible();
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
  await expect
    .element(page.getByRole("button", { name: /^Queue/ }).first())
    .toHaveAttribute("aria-expanded", "false");
});

it("opens the actual side chat for a child request missing from the initial shell", async () => {
  await using screen = await openFocus(
    268,
    { focusApi: () => Response.json(data()), ...roomy },
    threads.map((thread, index) =>
      index === 1 ? { ...thread, olderSettled: true, sideChatOf: threads[2]!.id } : thread,
    ),
  );
  const sidebar = page.elementLocator(
    screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!,
  );
  await expect.element(sidebar.getByText("Blocked", { exact: true })).toBeVisible();
  const row = sidebar.getByRole("button", { name: /Choose a release window/ });
  await expect.element(row).toBeVisible();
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
  let board = data();
  let code = 200;
  await using screen = await openFocus(268, {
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
  await expect.element(page.getByText("Partial", { exact: true })).toBeVisible();
});

const reviewOptions = [
  { id: "finish", label: "Ship & settle" },
  { id: "work", label: "Send to work" },
  { id: "continue", label: "Replan" },
  { id: "park", label: "Park" },
].map((o, i) => ({ ...o, requireReason: false, recommended: i === 0 }));
it.each(reviewOptions)(
  "keeps the composer available and submits $label for the current review",
  async ({ id, label }) => {
    let board = {
      ...data(),
      needsYou: [
        { ...choice, kind: "incident" as const, source: "pager" as const, options: [] },
      ] as ReturnType<typeof data>["needsYou"],
    };
    const responses: unknown[] = [];
    await using screen = await openFocus(268, {
      ...roomy,
      focusApi: async (request) => {
        if (new URL(request.url).pathname === "/api/factory/ops-action") {
          responses.push(await request.json());
          return Response.json({ threadId, environmentId });
        }
        return Response.json(board);
      },
    });
    // Each case reuses the environment id. Wait for this case's initial board.
    refresh();
    await expect.element(lineupHeader()).toHaveTextContent("Lineup6/12");
    await expect.poll(() => screen.container.querySelector("[data-pending-decision]")).toBeNull();
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();
    board = {
      ...board,
      stages: [
        {
          threadId,
          stage: "review",
          runId: null,
          updatedAt: board.updatedAt,
          verdict: "Ready to release",
          whatChanged: "Verified the rollout",
          decisionNeeded: "Ship now?",
        },
      ],
      reviews: [
        {
          threadId,
          runId: null,
          verdict: "Ready to release",
          whatChanged: "Verified the rollout",
          decisionNeeded: "Ship now?",
          goal: "Release",
          verifiedStatus: "All checks passed.",
          sharpestRisk: "Cold start",
          safeToClose: null,
        },
      ],
      needsYou: [
        ...board.needsYou,
        {
          ...choice,
          kind: "review_budget",
          title: "Ready for review",
          source: "threads",
          options: reviewOptions,
          incidentId: null,
        },
      ],
    };
    refresh();
    const toggle = page.getByRole("button", { name: "Ready for review", exact: true });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(button("Ship & settle")).toHaveTextContent("Ship & settle");
    await expect.element(button("Park")).toBeVisible();
    await expect.element(button("Ready to release")).toBeVisible();
    await expect.element(button("Send to work")).toBeVisible();
    await expect.element(button("Replan")).toBeVisible();
    (button("Ready to release").element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Ship now?", { exact: true })).toBeVisible();
    expect(screen.container.querySelector("[data-review-brief] dd")?.textContent).toBe(
      "Ready to release",
    );
    await userEvent.keyboard("{Enter}");
    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    for (const { label } of reviewOptions)
      await expect.element(page.getByRole("button", { name: label, exact: true })).toBeEnabled();
    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(button("Send to work")).toBeVisible();
    await expect.element(button("Replan")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Next request" }))
      .not.toBeInTheDocument();

    await button(label).click();
    await expect
      .poll(() => responses)
      .toEqual([
        { environmentId, threadId, id: choice.id, revision: choice.revision, optionId: id },
      ]);
    // The refresh still returns the old revision. A successful response retires it immediately.
    await expect.poll(() => screen.container.querySelector("[data-pending-decision]")).toBeNull();
  },
);

it.each([
  { stage: "plan", id: "work", label: "Send & start work", input: "click" },
  { stage: "review", id: "work", label: "Send & work", input: "click" },
  { stage: "review", id: "work", label: "Send & work", input: "failure" },
  { stage: "review", id: "continue", label: "Send & replan", input: "click" },
  { stage: "review", id: "finish", label: "Send & ship", input: "click" },
  { stage: "plan", id: "work", label: "Send & start work", input: "Control" },
  { stage: "review", id: "finish", label: "Send & ship", input: "Meta" },
  { stage: "review", id: "continue", label: "Send & replan", input: "edit" },
  { stage: "review", id: "finish", label: "Send & ship", input: "Enter" },
  { stage: "plan", id: "work", label: "Send & start work", input: "failure" },
  { stage: "review", id: "park", label: "Park", input: "click" },
])("submits a $stage draft for $id via $input", async ({ stage, id, label, input }) => {
  const plan = stage === "plan";
  // A pending command in the fake driver holds all subsequent sends to its thread.
  const threadId = ThreadId.make(`composer-${stage}-${id}-${input}`);
  const fixtures = [
    {
      ...threadWithHistory(threadId, 1),
      title: threads[0]!.title,
      updatedAt: threads[0]!.updatedAt,
    },
    ...threads.slice(1),
  ];
  using _platform = vi
    .spyOn(navigator, "platform", "get")
    .mockReturnValue(input === "Meta" ? "MacIntel" : "Linux x86_64");
  using _draft = {
    [Symbol.dispose]: () =>
      useComposerDraftStore.getState().setPrompt({ environmentId, threadId }, ""),
  };
  const item = {
    ...choice,
    threadId,
    source: "threads" as const,
    incidentId: null,
    id: "stage-" + id,
    kind: plan ? ("send_to_work" as const) : ("review_budget" as const),
    options: plan
      ? [{ id: "work", label: "Send to work", recommended: true, requireReason: false }]
      : reviewOptions,
  };
  const responses: unknown[] = [];
  const release = Promise.withResolvers<void>();
  await using screen = await openFocus(
    286,
    {
      acceptCommands: true,
      focusApi: async (request) => {
        if (new URL(request.url).pathname === "/api/factory/ops-action") {
          responses.push(await request.json());
          if (input === "edit") await release.promise;
          return input === "failure"
            ? Response.json({ error: "Unable to save." }, { status: 400 })
            : Response.json({ threadId, environmentId });
        }
        return Response.json({
          ...data(),
          needsYou: [],
          taskLinks: [
            {
              threadId,
              nodeId: "release",
              mode: "ship",
              phase: plan ? "idle" : "ready_for_review",
              priority: plan ? "p0" : "p1",
            },
            {
              threadId: threads[2]!.id,
              nodeId: "startup",
              mode: "ship",
              phase: "idle",
              priority: "p2",
            },
            {
              threadId: threads[3]!.id,
              nodeId: "spacing",
              mode: "ship",
              phase: "ready_for_review",
              priority: "p3",
              errand: true,
            },
            {
              threadId: threads[4]!.id,
              nodeId: "build",
              mode: "ship",
              phase: "idle",
              priority: "p3",
            },
          ],
          planActions: plan ? [item] : [],
          reviewActions: plan ? [] : [item],
          stages: [
            { threadId, stage: plan ? "plan" : "review", runId: null, updatedAt: focusTime },
          ],
        });
      },
    },
    fixtures,
    threadId,
  );
  refresh();
  await expect.element(button(plan ? "Send to work" : "Ship & settle")).toBeEnabled();
  const priority = plan ? "p0" : "p1";
  const pill = `[data-task-priority="${priority}"]`;
  await expect.poll(() => screen.container.querySelectorAll(pill).length).toBe(1);
  const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  await vi.waitFor(() =>
    expect(sidebar.querySelector('[data-lineup-state="your_turn"]')).not.toBeNull(),
  );
  expect(sidebar.querySelector("[data-lineup-state] [data-task-priority]")).toBeNull();
  const editor = page.getByTestId("composer-editor");
  const text = plan ? "Include the mobile checks." : "Verify the release notes first.";
  await editor.click();
  await cdp().send("Input.insertText", { text });
  const draft = () => readComposerDraftPrompt({ environmentId, threadId });
  if (input === "Control" || input === "Meta") {
    await userEvent.keyboard(`{${input}>}{Enter}{/${input}}`);
  } else if (input === "Enter") {
    await expect.poll(draft).toBe(text);
    await expect.element(button(label)).toBeEnabled();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => dispatchedCommands().filter((cmd) => cmd.type === "message.dispatch"))
      .toMatchObject([{ threadId, text }]);
    expect(responses).toEqual([]);
    return;
  } else {
    await expect.element(button(label)).toBeEnabled();
    await button(label).click();
  }
  await expect
    .poll(() => responses)
    .toEqual([
      {
        environmentId,
        threadId,
        id: item.id,
        revision: item.revision,
        optionId: id,
        ...(id === "park" ? {} : { note: text }),
      },
    ]);
  expect(dispatchedCommands().filter((cmd) => cmd.type === "message.dispatch")).toEqual([]);
  if (input === "edit") {
    await editor.click();
    await cdp().send("Input.insertText", { text: " Also check mobile." });
    await expect.poll(draft).toContain("Also check mobile.");
    release.resolve();
  }
  if (input === "failure") {
    await expect.element(page.getByText("Unable to save.")).toBeVisible();
  } else {
    await expect.poll(() => screen.container.querySelector("[data-pending-decision]")).toBeNull();
  }
  if (input === "edit") expect(draft()).toContain("Also check mobile.");
  else await expect.poll(draft).toBe(input === "failure" || id === "park" ? text : "");
});

it("sends a plan to work once and shows a waiting member's reason in its slot", async () => {
  const plan = {
    ...choice,
    kind: "send_to_work" as const,
    source: "threads" as const,
    title: "Plan",
    id: "plan:" + threadId,
    incidentId: null,
    options: [{ id: "work", label: "Send to work", recommended: true, requireReason: false }],
  };
  const base = data();
  const replies: unknown[] = [];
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
      focusApi: async (request) => {
        if (new URL(request.url).pathname === "/api/factory/ops-action") {
          replies.push(await request.json());
          return Response.json({ threadId, environmentId });
        }
        return Response.json({
          ...base,
          needsYou: [],
          planActions: replies.length ? [] : [plan],
          stages: [
            { threadId, stage: replies.length ? "working" : "plan", updatedAt, runId: null },
            {
              threadId: threads[2]!.id,
              stage: "waiting",
              waitingOn: "CI checks",
              updatedAt,
              runId: null,
            },
            { threadId: threads[3]!.id, stage: "working", updatedAt, runId: null },
          ],
        });
      },
    },
    fixtures,
  );
  refresh();
  await expect.element(button("Send to work")).toBeEnabled();
  await button("Send to work").click();
  await expect
    .poll(() => replies)
    .toEqual([{ threadId, environmentId, id: plan.id, revision: plan.revision, optionId: "work" }]);
  refresh();
  await expect.element(button("Send to work")).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-waiting-on]")?.textContent).toContain("CI checks"),
  );
  const row = screen.container.querySelector("[data-waiting-on]")!.previousElementSibling!;
  expect(row.textContent).toContain(threads[2]!.title);
  expect(row.textContent).not.toContain("Done");
  expect(row.querySelector('[data-lineup-state="agent_busy"]')).not.toBeNull();
  expect(row.querySelector("[data-focus-badge]")).toBeNull();
  await expect.element(lineupHeader()).toHaveTextContent("Lineup7/12");
});

const button = (name: string) => page.getByRole("button", { name, exact: true });
// A graph card is a container around its button, so its subtask rows are never nested buttons.
const cardOf = (name: string) => button(name).element().closest<HTMLElement>("[data-task-card]")!;
const openGraph = async () => {
  // Existing graph regression tests exercise the retired Original canvas; Astra is tested explicitly.
  writeStoredGraphSkin("original");
  appAtomRegistry.refresh(environmentSession.sessionStateAtom(environmentId));
  appAtomRegistry.refresh(focusEnvironment.graph({ environmentId }));
  await userEvent.keyboard("{Alt>}e{/Alt}");
  await expect.element(button("Shared build cache")).toBeVisible();
};

it("allows only pinned queue rows to swap positions and lets any row fill an open slot", async () => {
  const board = data();
  const readyTasks = ["first", "second", "third", "fourth"].map((nodeId) => ({
    environmentId,
    nodeId,
    title: nodeId,
    priority: "p2",
    unlocksCount: 0,
    mode: "ship",
    starterReady: true,
    project: null,
    deadlineAt: null,
    updatedAt: focusTime,
    revision: 1,
  }));
  await using screen = await openFocus(302, {
    settings: {
      factoryRoster: {
        size: 1,
        emptySlots: 1,
        locked: [],
        benched: [],
        queuePinned: ["node:first", "node:second"],
      },
    },
    focusApi: () =>
      Response.json({
        ...board,
        needsYou: [],
        activeSlots: { ...board.activeSlots, items: [] },
        readyTasks,
      }),
  });
  refresh();
  const queue = page.getByRole("button", { name: /^Queue.*\(4\)/ });
  await queue.click();
  const task = (name: string) =>
    page.elementLocator(
      screen.container.querySelector<HTMLElement>(
        `[data-focus-task="${name}"] [data-sidebar-row]`,
      )!,
    );
  const order = () =>
    Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-queue-pinned] [data-focus-task]"),
      (row) => row.dataset.focusTask,
    );
  await vi.waitFor(() => expect(order()).toEqual(["first", "second", "third", "fourth"]));
  using _clock = afterSidebarShift();
  await userEvent.dragAndDrop(task("fourth"), task("first"));
  expect(order()).toEqual(["first", "second", "third", "fourth"]);
  await userEvent.dragAndDrop(task("second"), task("first"));
  await vi.waitFor(() => expect(order()).toEqual(["second", "first", "third", "fourth"]));
  await userEvent.dragAndDrop(task("fourth"), lineupHeader());
  await expect.element(lineupHeader()).toHaveTextContent("Lineup1/1");
  expect(order()).toEqual(["second", "first", "third"]);
});

it("keeps four lineup members visible and exposes the other nine in Queue on demand", async () => {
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
    activeSlots: { ...state.board.activeSlots, items: state.board.activeSlots.items.slice(0, 2) },
    reviews: reviews.map((t) => ({
      ...state.board.reviews![0]!,
      threadId: t.id,
      runId: t.runs[0]!.id,
    })),
  };
  await using screen = await openFocus(302, { focusApi }, [...threads.slice(0, 3), ...reviews]);
  refresh();
  const waiting = page.getByRole("button", { name: /Queue.*\(9\)/ });
  await expect.element(waiting).toHaveAttribute("aria-expanded", "false");
  const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  await expect.element(lineupHeader()).toHaveTextContent("Lineup4/4");
  // Every member can leave in one click, and a full lineup offers the queue no way in.
  await vi.waitFor(() =>
    expect(sidebar.querySelectorAll('[data-roster-action="remove"]')).toHaveLength(4),
  );
  expect(sidebar.querySelectorAll('[data-roster-action="add"]')).toHaveLength(0);
  const initialBriefs = sidebar.querySelectorAll("[data-review-brief]").length;
  expect(initialBriefs).toBeGreaterThanOrEqual(1);
  using _clock = afterSidebarShift();
  await waiting.click();
  await expect.element(waiting).toHaveAttribute("aria-expanded", "true");
  await vi.waitFor(() => expect(sidebar.querySelectorAll("[data-review-brief]")).toHaveLength(10));
  const pin = page.getByRole("button", { name: "Pin to top of queue" });
  await expect.element(pin).toHaveLength(9);
  await pin.last().click();
  const unpin = page.getByRole("button", { name: "Unpin from queue" });
  await expect.element(unpin).toHaveLength(1);
  expect(sidebar.querySelector("[data-queue-pinned]")?.getAttribute("data-queue-pinned")).toBe(
    "true",
  );
  await unpin.click();
  await expect.element(pin).toHaveLength(9);
  (waiting.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(waiting).toHaveAttribute("aria-expanded", "false");
  await vi.waitFor(() =>
    expect(sidebar.querySelectorAll("[data-review-brief]")).toHaveLength(initialBriefs),
  );
});

it("focuses graph search with slash, centers direct matches and restores the graph on clear", async () => {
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
  await userEvent.keyboard("release gates");
  await vi.waitFor(() => expect(count()).toBe(1));
  const viewport = screen.container.querySelector<HTMLElement>("[data-task-viewport]")!;
  const result = button("Release controls");
  await expect.element(result).toBeVisible();
  await vi.waitFor(() => {
    const rect = result.element().getBoundingClientRect();
    expect(
      Math.abs(
        rect.y + rect.height / 2 - viewport.getBoundingClientRect().y - viewport.clientHeight / 2,
      ),
    ).toBeLessThan(40);
  });
  await userEvent.keyboard("/");
  await expect.element(input).toHaveValue("release gates/");
  expect(viewport.textContent).toContain("No tasks match these filters.");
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
  await vi.waitFor(() => expect(count()).toBe(14));
});

it("opens a task-only graph with Alt+G, traces both directions, filters and returns to the thread", async () => {
  const { focusApi } = graphApi();
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  await expect.element(button("Archive migration")).toBeInTheDocument();
  await expect.element(button("Reset zoom")).toHaveTextContent("85%");
  const height = () => button("Shared build cache").element().getBoundingClientRect().height;
  expect(Math.abs(height() - 156 * 0.85)).toBeLessThan(1);
  await button("Zoom in").click();
  await vi.waitFor(() => expect(height()).toBe(156));
  await button("Zoom out").click();
  await button("Zoom out").click();
  await expect.element(button("Zoom out")).toBeDisabled();
  await button("Reset zoom").click();
  await expect.element(button("Reset zoom")).toHaveTextContent("85%");
  await expect.element(button("Changelog review")).toBeVisible();
  expect(screen.container.querySelectorAll("[data-task-node]")).toHaveLength(14);
  await userEvent.hover(button("Faster feedback"));
  await vi.waitFor(() =>
    expect(screen.container.querySelectorAll("[data-highlight=true]")).toHaveLength(4),
  );
  expect(
    screen.container
      .querySelector('[data-task-edge="cache-mobile"]')
      ?.getAttribute("data-highlight"),
  ).toBe("false");
  // One toolbar row: no server picker, no title bar of its own and no Core & goals filter.
  const toolbars = screen.container.querySelectorAll("[data-graph-toolbar]");
  expect(toolbars).toHaveLength(1);
  expect(toolbars[0]!.querySelector('[data-graph-domain="factory"]')).not.toBeNull();
  await expect
    .element(page.getByRole("combobox", { name: "Graph environment" }))
    .not.toBeInTheDocument();
  await expect.element(button("Core & goals")).not.toBeInTheDocument();
  await expect.element(button("Manager")).toBeVisible();
  const skinSelect = page.getByRole("combobox", { name: "Graph skin" });
  await expect.element(skinSelect).toHaveTextContent("Original");
  await skinSelect.click();
  await expect.element(page.getByRole("option", { name: "Original", exact: true })).toBeVisible();
  await expect.element(page.getByRole("option", { name: "Original+", exact: true })).toBeVisible();
  await expect.element(page.getByRole("option", { name: "Fable", exact: true })).toBeVisible();
  await expect.element(page.getByRole("option", { name: "Astra", exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await button("Include parked").click();
  await expect.element(button("Archive migration")).not.toBeInTheDocument();
  await userEvent.keyboard("{Alt>}e{/Alt}");
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threadId}`),
  );
  await userEvent.keyboard("{Alt>}w{/Alt}");
  await expect
    .element(page.getByRole("button", { name: "Chats", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Alt>}q{/Alt}");
  await expect
    .element(page.getByRole("button", { name: "Factory", exact: true }))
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
  await button("Zoom in").click();
  const viewport = screen.container.querySelector<HTMLElement>("[data-task-viewport]")!;
  await vi.waitFor(() => {
    const card = button("Release controls").element().getBoundingClientRect();
    const center = card.top + card.height / 2 - viewport.getBoundingClientRect().top;
    expect(Math.abs(center - viewport.clientHeight / 2)).toBeLessThan(2);
  });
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
  expect(card().dataset.cardState).toBe("live");
  expect(card().querySelector("[data-task-chat]")!.textContent).toBe("Chat");
  // A task without a chat has nothing to open.
  expect(screen.container.querySelector('[data-task-card="notes"] [data-task-chat]')).toBeNull();
  await button("Open chat: Recovery drills").click();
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

it("collapses a hotpatch-only watch by default and keeps the count visible", async () => {
  const { focusApi, state } = graphApi();
  state.board = {
    ...state.board,
    incidents: state.board.incidents.filter((incident) => incident.hotpatch?.active),
  };
  await using screen = await openFocus(208, { focusApi });
  refresh();
  const watch = page.getByRole("button", { name: "Customer Watch 1 hotpatched", exact: true });
  await expect.element(watch).toHaveAttribute("aria-expanded", "false");
  expect(screen.container.querySelector("[data-watch]")).toBeNull();
  using _preference = {
    [Symbol.dispose]: () => window.localStorage.removeItem("t3code:customerWatchCollapsed"),
  };
  using _clock = afterSidebarShift();
  await watch.click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector('[data-watch="green"]')).not.toBeNull(),
  );
});

it("keeps all shelves, watch, and a cached review accessible at the narrowest sidebar width", async () => {
  const { focusApi, state } = graphApi();
  await using screen = await openFocus(208, { focusApi });
  await expect.element(lineupHeader()).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /^Queue/ }).first())
    .toHaveAttribute("aria-expanded", "false");
  refresh();
  await vi.waitFor(() => expect(screen.container.querySelectorAll("[data-watch]")).toHaveLength(3));
  const watch = page.getByRole("button", { name: /Customer Watch.*1 emergency/ });
  await expect.element(watch).toHaveAttribute("aria-expanded", "true");
  using _preference = {
    [Symbol.dispose]: () => window.localStorage.removeItem("t3code:customerWatchCollapsed"),
  };
  using _clock = afterSidebarShift();
  await watch.click();
  await expect.element(watch).toHaveAttribute("aria-expanded", "false");
  await userEvent.keyboard("{Alt>}a{/Alt}");
  await expect.element(watch).not.toBeInTheDocument();
  await userEvent.keyboard("{Alt>}a{/Alt}");
  await expect.element(watch).toHaveAttribute("aria-expanded", "false");
  await expect.element(watch.getByText("1 diagnosing")).toBeVisible();
  await expect.element(watch.getByText("1 hotpatched")).toBeVisible();
  expect(watch.element().scrollWidth).toBeLessThanOrEqual(watch.element().clientWidth + 1);
  expect(screen.container.querySelector("[data-watch]")).toBeNull();
  await expect.element(page.getByRole("link", { name: "Customer Watch history" })).toBeVisible();
  state.board = {
    ...state.board,
    incidents: state.board.incidents.map((i) =>
      i.id === "sync" ? { ...i, generation: "second" } : i,
    ),
  };
  refresh();
  await expect.element(watch).toHaveAttribute("aria-expanded", "true");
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
  for (const row of sidebar.querySelectorAll<HTMLElement>(
    "[data-watch],[data-review-brief],[data-slot=toggle-group]",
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
          ? { ...i, brief: "### Sync conflict\n\n**Action needed** Confirm rollback." }
          : i,
    ),
  };
  appAtomRegistry.refresh(focusEnvironment.board(environmentId));
  await expect.element(page.getByText("Northwind mitigated", { exact: true })).toBeVisible();
  appAtomRegistry.refresh(focusEnvironment.board(environmentId));
  await vi.waitFor(() =>
    expect(screen.container.querySelectorAll('[data-watch="green"]')).toHaveLength(1),
  );
  await page.getByRole("button", { name: /Sync conflict.*Needs you/ }).click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[3]!.id}`),
  );
  const action = page.getByText("Action needed", { exact: true });
  await expect.element(action).toBeVisible();
  expect(action.element().closest("details")?.textContent).toContain("Confirm rollback.");
  expect(state.actions).toEqual([]);
});

it("starts a missing escalation chat only on a deliberate click", async () => {
  const { focusApi, state } = graphApi();
  const fire = state.board.incidents[0]!;
  const unlinked = { ...fire, title: "Northwind · Checkout delay" };
  delete unlinked.threadId;
  state.board = { ...state.board, incidents: [unlinked] };
  await using screen = await openFocus(268, { focusApi });
  refresh();
  const red = page.getByRole("button", { name: /Northwind · Checkout delay.*Needs you/ });
  await expect.element(red).toBeVisible();
  expect(state.actions).toEqual([]);
  await red.click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[2]!.id}`),
  );
  expect(state.actions).toEqual([
    { action: "incident_chat", environmentId, generation: fire.generation, evidenceRev: 1 },
  ]);
});

it("keeps quiet incidents in history and opens a cleared notification at the matching card", async () => {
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
  state.board = { ...state.board, incidents: [], customerWatchHistory: [closed] };
  await using screen = await openFocus(294, { focusApi });
  await expect.element(button("Customer Watch")).toBeVisible();
  await expect.element(lineupHeader()).toBeVisible();
  refresh();
  await vi.waitFor(() => expect(screen.container.querySelector("[data-watch]")).toBeNull());
  await button("Customer Watch").click();
  await expect.element(page.getByRole("heading", { name: "Customer Watch" })).toBeVisible();
  await expect.element(page.getByText("No active incidents")).toBeVisible();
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
  await expect.element(button("Open fix in Graph")).toBeVisible();
  await expect.element(button("Dismiss (false alarm)")).toBeVisible();
  await expect.element(page.getByRole("button", { name: /Acme · Hotpatch active/ })).toBeVisible();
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
    .toHaveAttribute("aria-current", "true");
  expect(screen.router.state.location.pathname).toBe("/customer-watch");
  expect(screen.router.state.location.search).toMatchObject({ incident: "capacity" });
  await button("Dismiss (false alarm)").click();
  expect(state.actions).toEqual([]);
  await button("Confirm false alarm").click();
  await vi.waitFor(() =>
    expect(state.actions).toEqual([
      { action: "dismiss_incident", generation: "sync", environmentId, evidenceRev: 1 },
    ]),
  );
  await button("Open fix in Graph").click();
  await expect.element(page.getByRole("heading", { name: "Release gates" })).toBeVisible();
});

it("scrolls from completed history to Now, shows the lineup control, runs Plan Triage and creates a task with two upstream dependencies", async () => {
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
  await using screen = await openFocus(268, { focusApi });
  await openGraph();
  await expect.element(button("Completed 27")).toBeInTheDocument();
  // The toolbar shows the lineup and its size control in place of the old slot count.
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-graph-lineup]")?.textContent).toMatch(
      /^Lineup \d\/4$/,
    ),
  );
  expect(
    screen.container
      .querySelector("[data-graph-lineup]")!
      .parentElement!.querySelector("[data-roster-stepper]")?.textContent,
  ).toBe("4");
  const viewport = screen.container.querySelector<HTMLElement>("[data-task-viewport]")!;
  const checkNow = () => {
    const band = viewport.querySelector('[data-task-band="frontier"]')!;
    const offset = band.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    expect(Math.abs(offset - Math.min(viewport.clientHeight * 0.26, 240))).toBeLessThan(2);
  };
  await vi.waitFor(checkNow);
  for (const control of ["Zoom in", "Reset zoom"]) {
    viewport.scrollTo({ top: 0, behavior: "instant" });
    await button(control).click();
    await button("Jump to Now").click();
    await vi.waitFor(checkNow);
  }
  await button("Intake (2)").click();
  await button("Run Plan Triage").click();
  await expect.element(page.getByText("Plan Triage started")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await button("New task").click();
  await page.getByRole("textbox", { name: "Task title" }).fill("Cross-platform smoke tests");
  for (const title of ["Shared build cache", "Release controls"]) {
    await button("Depends on").click();
    await page.getByRole("textbox", { name: "Find a task" }).fill(title);
    await page.getByRole("button", { name: new RegExp("P0.*" + title) }).click();
  }
  await button("Create task").click();
  await expect
    .element(page.getByRole("heading", { name: "Cross-platform smoke tests" }))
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
    screen.container.querySelector<HTMLElement>(`[data-graph-domain="${domain}"]`)!;
  const cards = () => screen.container.querySelectorAll("[data-task-node]").length;
  expect(tab("factory").getAttribute("aria-pressed")).toBe("true");
  expect(tab("personal").textContent).toContain("2");
  await expect.element(button("Public beta")).not.toBeInTheDocument();
  expect(screen.container.querySelector("[data-factory-progress]")).toBeNull();
  const all = cards();

  const clusters = page.getByRole("group", { name: "Factory cluster" });
  await clusters.getByRole("button", { name: /^Core/ }).click();
  await vi.waitFor(() => expect(cards()).toBe(1));
  await expect.element(button("Shared build cache")).toBeVisible();
  await clusters.getByRole("button", { name: "All clusters" }).click();
  await vi.waitFor(() => expect(cards()).toBe(all));

  tab("personal").click();
  await expect.element(button("Public beta")).toBeVisible();
  await expect.element(button("Book the venue")).toBeVisible();
  expect(cards()).toBe(2);
  await expect.element(clusters).not.toBeInTheDocument();
  expect(cardOf("Public beta").textContent).toContain("Factory 1/2");
  expect(screen.container.querySelectorAll("[data-task-edge]")).toHaveLength(0);

  await button("Public beta").click();
  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  await expect.element(drawer.getByText("Linked Factory work")).toBeVisible();
  await drawer.getByRole("button", { name: "Open Shared build cache in Factory" }).click();
  await expect.element(drawer.getByRole("heading", { name: "Shared build cache" })).toBeVisible();
  expect(tab("factory").getAttribute("aria-pressed")).toBe("true");
  // The Factory task still names the goal it unlocks, but the goal has no card here.
  await expect.element(drawer.getByRole("button", { name: "Public beta" })).toBeVisible();
  expect(screen.container.querySelector('[data-task-node="goal"]')).toBeNull();
  await userEvent.keyboard("{Escape}");

  tab("personal").click();
  await expect.element(button("Book the venue")).toBeVisible();
  await button("New task").click();
  await page.getByRole("textbox", { name: "Task title" }).fill("Plan the offsite");
  await button("Create task").click();
  await expect.element(page.getByRole("heading", { name: "Plan the offsite" })).toBeVisible();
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
  await button("Trace collection").click();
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
  expect(getComputedStyle(cardOf("Signing access")).borderStyle).toBe("dashed");
  expect(cardOf("Signing access").textContent).toContain("Teammate");
  // The card keeps its mode for assistive tech and leaves the pill out.
  expect(cardOf("Shared build cache").textContent).not.toContain("Auto-ship");
  expect(button("Shared build cache").element().getAttribute("aria-description")).toContain(
    "Auto-ship",
  );
  await button("All owners").click();
  await expect.element(button("Unrelated work")).toBeVisible();
  await button("All owners").click();
  await expect.element(button("Unrelated work")).not.toBeInTheDocument();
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
  state.board = { ...state.board, readyTasks: [ready] };
  await using screen = await openFocus(268, {
    focusApi: async (request) => {
      const response = await focusApi(request);
      if (new URL(request.url).pathname.endsWith("/graph/action"))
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
  // A ready Factory task is dealt into an open slot, and its inspector can take it back out.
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
  expect(state.actions).toEqual([]);
  await inspectorAction("Add to lineup").click();
  await inspectorAction("Queue next").click();
  await inspectorAction("Unpin from queue").click();
  await vi.waitFor(() => expect(state.actions).toHaveLength(2));
  expect(state.actions).toEqual([
    { environmentId, nodeId: "coverage", action: "promote", expectedRevision: 3 },
    { environmentId, nodeId: "coverage", action: "clear_queue", expectedRevision: 3 },
  ]);
});

it("shows the lineup as slot cards above the graph, clears a slot in place and locks a card into it", async () => {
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
  await using screen = await openFocus(268, { focusApi });
  refresh();
  await openGraph();
  const tray = () => screen.container.querySelector<HTMLElement>("[data-lineup-tray]")!;
  const slots = (kind: string) => tray().querySelectorAll(`[data-lineup-slot="${kind}"]`).length;
  const card = () => screen.container.querySelector<HTMLElement>('[data-task-card="coverage"]')!;
  await vi.waitFor(() => expect(card().querySelector("[data-in-lineup]")).not.toBeNull());
  const size = Number(tray().querySelector("[data-roster-stepper]")!.textContent);
  const filled = slots("filled");
  expect(filled).toBeGreaterThan(0);
  expect(filled + slots("empty")).toBe(size);
  expect(tray().querySelector("[data-graph-lineup]")!.textContent).toBe(`Lineup ${filled}/${size}`);
  // One click on the slot card removes the task and leaves a dashed empty slot in its place.
  await button("Remove Recovery drills from the lineup").click();
  await vi.waitFor(() => expect(slots("filled")).toBe(filled - 1));
  expect(slots("empty")).toBe(size - filled + 1);
  await vi.waitFor(() => expect(card().querySelector('[data-lineup-toggle="add"]')).not.toBeNull());
  expect(card().querySelector("[data-in-lineup]")).toBeNull();
  // Choosing the empty slot asks for a card, and the card's own button fills it.
  const empty = tray().querySelector<HTMLElement>('[data-lineup-slot="empty"] button')!;
  empty.click();
  await vi.waitFor(() => expect(empty.getAttribute("aria-pressed")).toBe("true"));
  expect(card().querySelector('[data-lineup-toggle="add"]')!.textContent).toBe("Lock in");
  await button("Add Recovery drills to the lineup").click();
  await vi.waitFor(() => expect(slots("filled")).toBe(filled));
  expect(card().querySelector("[data-in-lineup]")).not.toBeNull();
  expect(empty.isConnected && empty.getAttribute("aria-pressed") === "true").toBe(false);
  // The card's own pill takes it back out, with no inspector open.
  await button("Recovery drills is in the lineup. Remove it.").click();
  await vi.waitFor(() => expect(slots("filled")).toBe(filled - 1));
  await expect
    .element(page.getByRole("complementary", { name: "Task inspector" }))
    .not.toBeInTheDocument();
  expect(state.actions).toEqual([]);
});

it("nests subtasks in their parent card, offers the parent chat or a linked agent, and colors clusters", async () => {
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
  // A subtask is a row in its parent's card, never a card of its own or a button inside a button.
  for (const id of ["warm", "probe", "loose"]) expect(q(`[data-task-node="${id}"]`)).toBeNull();
  expect(
    [...screen.container.querySelectorAll('[data-task-subtasks="cache"] [data-subtask]')].map(
      (row) => row.getAttribute("data-subtask"),
    ),
  ).toEqual(["probe", "warm"]);
  expect(screen.container.querySelector("button button")).toBeNull();
  expect(screen.container.querySelector('[data-task-edge^="warm-"]')).toBeNull();
  // The card grows by its two rows, and its own subtask does not lock it.
  const height = button("Shared build cache").element().getBoundingClientRect().height;
  expect(Math.abs(height - (156 + 10 + 2 * 26) * 0.85)).toBeLessThan(1);
  expect(status('[data-task-card="cache"]')).toBe("working");
  expect(q('[data-task-card="cache"] [data-task-chat]')).not.toBeNull();
  // Started and unstarted work never look alike.
  expect(status('[data-subtask="probe"]')).toBe("working");
  expect(status('[data-subtask="warm"]')).toBe("unstarted");
  expect(q('[data-subtask="warm"]')!.textContent).toContain("Not started");
  expect(status('[data-task-card="notes"]')).toBe("unstarted");
  expect(q('[data-task-card="notes"]')!.textContent).toContain("Starter ready");
  expect(q('[data-task-card="notes"] [data-task-chat]')).toBeNull();
  expect(status('[data-task-card="docs"]')).toBe("unstarted");
  // What can run sits above what waits on it.
  expect(q('[data-task-band="frontier"]')!.textContent).toContain("Ready & Active");
  expect(q('[data-task-band="blocked"]')!.textContent).toContain("Locked / Downstream");
  expect(status('[data-task-card="latency"]')).toBe("blocked");
  expect(q('[data-task-card="latency"]')!.textContent).toContain("Blocked by 1");
  expect(q('[data-task-card="mobile"]')!.textContent).toContain("Blocked by 2");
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
  expect(q('[data-task-card="cache"] [data-cluster-header]')!.dataset.clusterHeader).toBe(
    "emerald",
  );
  expect(q('[data-task-card="notes"] [data-cluster-header]')!.dataset.clusterHeader).toBe("violet");
  expect(q('[data-task-card="docs"] [data-cluster-header]')!.dataset.clusterHeader).toBe(
    chipTone("render"),
  );
  // Hovering separates what blocks a card from what it unlocks.
  await userEvent.hover(button("Faster feedback"));
  await vi.waitFor(() =>
    expect(q('[data-task-edge="cache-latency"]')?.getAttribute("data-direction")).toBe("upstream"),
  );
  expect(q('[data-task-edge="latency-inspect"]')?.getAttribute("data-direction")).toBe(
    "downstream",
  );
  expect(q('[data-task-card="cache"]')!.dataset.spotlight).toBe("upstream");
  expect(q('[data-task-card="inspect"]')!.dataset.spotlight).toBe("downstream");
  expect(q('[data-task-card="docs"]')!.dataset.spotlight).toBe("dim");
  await userEvent.unhover(button("Faster feedback"));

  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  const choice = (name: string) => page.getByRole("button", { name: new RegExp("^" + name) });
  // A started subtask and a subtask whose parent has no chat both open in the inspector.
  await button("Probe cold starts").click();
  await expect.element(drawer.getByRole("heading", { name: "Probe cold starts" })).toBeVisible();
  await expect.element(choice("Send to parent chat")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await button("Loose end").click();
  await expect.element(drawer.getByRole("heading", { name: "Loose end" })).toBeVisible();
  await expect.element(choice("Send to parent chat")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  // An unstarted subtask of a task with a chat asks which way to start.
  await button("Warm the cache").click();
  await expect.element(choice("Send to parent chat")).toBeVisible();
  await expect.element(choice("Start as linked agent")).toBeVisible();
  await expect.element(drawer).not.toBeInTheDocument();
  await choice("Send to parent chat").click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[0]!.id}`),
  );
  await openGraph();
  // The inspector offers the same two choices.
  await button("Warm the cache").click();
  await button("Open details").click();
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
    taskLinks: [
      ...(state.board.taskLinks ?? []),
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
  await using screen = await openFocus(296, { focusApi, ...roomy });
  refresh();
  const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  await vi.waitFor(() => {
    expect(sidebar.querySelector('[data-focus-badge="review"]')).not.toBeNull();
    expect(sidebar.querySelector('[data-focus-badge="plan"]')).not.toBeNull();
    expect(sidebar.querySelector('[data-focus-task="coverage"]')).not.toBeNull();
    expect(sidebar.querySelector('[data-focus-task="coverage"] [data-task-priority]')).toBeNull();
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

it("edits personal priorities against the current revision and refreshes the graph", async () => {
  const { focusApi, state } = graphApi();
  await using _screen = await openFocus(268, { focusApi });
  await openGraph();
  await button("Changelog review").click();
  const drawer = page.getByRole("complementary", { name: "Task inspector" });
  await expect.element(drawer.getByText("Auto-ship")).toBeVisible();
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
