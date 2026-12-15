import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { THREAD_SIDEBAR_WIDTH_STORAGE_KEY } from "~/components/threadSidebarWidth";
import { installFakeEnvironment, ENVIRONMENT_ID as environmentId } from "./fakeEnvironment";
import { focusTime, threadId, threads } from "./focusFixture";
import { render } from "./render";
import "~/index.css";

export async function openFocus(
  width: number,
  opts: NonNullable<Parameters<typeof installFakeEnvironment>[1]>,
  fixtures: Parameters<typeof installFakeEnvironment>[0] = threads,
  initialThreadId = threadId,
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
    createMemoryHistory({ initialEntries: [`/${environmentId}/${initialThreadId}`] }),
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
