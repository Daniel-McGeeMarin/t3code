import { createMemoryHistory } from "@tanstack/react-router";
import { AuthStandardClientScopes, AuthOrchestrationReadScope } from "@t3tools/contracts";
import { DEFAULT_KEYBINDINGS, compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import {
  ask,
  choice,
  data,
  focusTime,
  historicalDecision,
  relatedData,
  threadId,
  threads,
} from "../../test/focusFixture";
import { openCommandPalette } from "../commandPaletteBus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSession } from "../state/session";
import { focusEnvironment } from "../state/focus";
import { THREAD_SIDEBAR_WIDTH_STORAGE_KEY } from "./threadSidebarWidth";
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
const refresh = () => appAtomRegistry.refresh(focusEnvironment.board(environmentId));

async function openFocus(
  width: number,
  opts: NonNullable<Parameters<typeof installFakeEnvironment>[1]>,
  fixtures: Parameters<typeof installFakeEnvironment>[0] = threads,
) {
  await using stack = new AsyncDisposableStack();
  vi.setSystemTime(new Date(focusTime));
  stack.defer(() => {
    vi.useRealTimers();
  });
  await page.viewport(1280, 970);
  window.localStorage.setItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY, String(width));
  stack.defer(() => window.localStorage.removeItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY));
  stack.use(installFakeEnvironment(fixtures, opts));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${environmentId}/${threadId}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.id = "root";
  const screen = stack.use(
    await render(<AppRoot router={router} />, { container, router: false, locale: false }),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const cleanup = stack.move();
  return {
    router,
    container: screen.container,
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  };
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
  const needs = page.getByRole("button", { name: /^Needs you/ });
  await expect.element(needs).toBeVisible();
  expect(needs.element().textContent).toBe("Needs you");
  waiting.resolve();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect.element(retry).toBeVisible();
  expect(needs.element().textContent).toContain("Offline");
  await expect.element(page.getByText("Nothing needs you")).not.toBeInTheDocument();
  code = 401;
  await retry.click();
  await expect.element(page.getByText("Sign in", { exact: true }).first()).toBeVisible();
  code = 200;
  refresh();
  await expect.element(page.getByRole("button", { name: "Hold rollout" })).toBeVisible();
  const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  expect(sidebar.getBoundingClientRect().width).toBe(208);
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
  await expect.element(page.getByText("Nothing needs you")).toBeVisible();
  await expect.element(needs).not.toBeInTheDocument();
  code = 404;
  refresh();
  await expect.element(page.getByText("Focus", { exact: true })).not.toBeInTheDocument();
  await expect.element(page.getByText(threads[1]!.title, { exact: true }).first()).toBeVisible();
  code = 200;
  board = data();
  refresh();
  await expect.element(needs).toBeVisible();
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
      focusApi: (request) => relatedData(new URL(request.url).pathname) ?? Response.json(data()),
    },
    threads.map((thread, index) => (index === 1 ? { ...thread, olderSettled: true } : thread)),
  );
  const { router } = screen;
  const toggle = page.getByText("Focus", { exact: true }).first();
  await expect.element(toggle).toBeVisible();
  await expect.element(page.getByText("Needs you", { exact: true })).toBeVisible();
  const primary = page.getByRole("button", { name: "Hold rollout" });
  await expect.element(primary).toBeVisible();
  await expect.element(page.getByText("5 · 1 over", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Alt>}a{/Alt}");
  await expect.element(page.getByText("Needs you", { exact: true })).not.toBeInTheDocument();
  await userEvent.keyboard("{Alt>}a{/Alt}");
  await expect.element(page.getByText("Needs you", { exact: true })).toBeVisible();
  // The second request belongs to a thread omitted from the cold shell.
  await expect.element(page.getByText(threads[1]!.title, { exact: true }).first()).toBeVisible();
  const onThread = (index: number) =>
    vi.waitFor(() =>
      expect(router.state.location.pathname).toBe(`/${environmentId}/${threads[index]!.id}`),
    );
  await userEvent.keyboard("{Control>}2{/Control}");
  await onThread(1);
  await userEvent.keyboard("{Control>}{Shift>}{BracketLeft}{/Shift}{/Control}");
  await onThread(0);
  await userEvent.keyboard("{Control>}{Shift>}{BracketRight}{/Shift}{/Control}");
  await onThread(1);
  await userEvent.keyboard("{Control>}1{/Control}");
  await onThread(0);
  await expect.element(primary).toBeVisible();
  await page.getByRole("button", { name: "Related threads", exact: true }).click();
  await expect.element(page.getByText("Release safely", { exact: true })).toBeVisible();
  await expect.element(page.getByText(historicalDecision.text, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: threads[1]!.title, exact: true }).click();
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
  const waiting = page.getByRole("button", { name: /Waiting/ }).first();
  await waiting.click();
  await expect.element(page.getByText("in 3h", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Collect release notes", { exact: true })).toBeVisible();
  await waiting.click();
});

it("opens the actual side chat for a child request missing from the initial shell", async () => {
  await using screen = await openFocus(
    268,
    { focusApi: () => Response.json(data()) },
    threads.map((thread, index) =>
      index === 1 ? { ...thread, olderSettled: true, sideChatOf: threads[2]!.id } : thread,
    ),
  );
  const sidebar = page.elementLocator(
    screen.container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!,
  );
  await expect.element(sidebar.getByText("Needs you", { exact: true })).toBeVisible();
  const row = sidebar.getByRole("button", { name: /Choose a release window/ });
  await expect.element(row).toBeVisible();
  // The native sidebar ignores pointer presses for 500ms after a row moves under the cursor.
  const now = performance.now.bind(performance);
  using _clock = vi.spyOn(performance, "now").mockImplementation(() => now() + 501);
  await userEvent.click(row);
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${environmentId}/${threads[1]!.id}`),
  );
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
