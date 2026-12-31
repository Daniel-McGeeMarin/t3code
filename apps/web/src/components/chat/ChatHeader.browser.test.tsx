import type { FocusServer } from "@t3tools/client-runtime/state/focus";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: ({ threadRef }) => ({
    openMenu: () => openMenu(threadRef?.threadId),
    closeMenu: () => {},
    readMenu: () => null,
  }),
}));

// One outage whose lead and fix chats still carry the titles they were opened with.
vi.mock(import("../../state/focus"), async (importOriginal) => {
  const actual = await importOriginal();
  const { Atom } = await import("effect/reactivity");
  const schemas = await import("@t3tools/contracts/baseSchemas");
  const environmentId = schemas.EnvironmentId.make("environment");
  const at = "2026-12-14T10:23:15.000Z";
  const fresh = { status: "fresh", asOf: at } as const;
  const chat = (id: string, title: string) => ({
    taskId: id,
    title,
    state: "running" as const,
    active: true,
    threadId: schemas.ThreadId.make(id),
    model: null,
    startedAt: at,
    endedAt: null,
  });
  const server: FocusServer = {
    environmentId,
    status: "live",
    board: {
      environmentId,
      updatedAt: at,
      incidents: [],
      needsYou: [],
      sources: {
        pager: fresh,
        threads: fresh,
        checkin: fresh,
        outgoing: fresh,
        handoffs: fresh,
        workflows: fresh,
      },
      activeSlots: { used: 0, cap: 4, items: [] },
      incidentFeed: {
        serverTime: at,
        production: {
          status: "stalled",
          observedAt: at,
          runningVms: null,
          queuedJobs: null,
          oldestQueueWaitSeconds: null,
          stalledRegions: [],
          slowQueries: [],
          replicas: [],
          stale: false,
          converged: null,
        },
        incidents: [
          {
            id: "lead",
            title: "Queue pickup stalled",
            incidentKey: "pickup",
            generation: 1,
            platform: true,
            status: "stalled",
            stage: "deploying",
            openedAt: at,
            startedAt: at,
            containedAt: null,
            recoveredAt: null,
            downtimeSeconds: 0,
            alarmState: "none",
            ringAt: null,
            emergencyDismissedAt: null,
            regions: [],
            alertCount: 1,
            affectedCustomers: [],
            coordination: {
              commander: chat("lead", "Queue pickup stalled"),
              supporting: [],
              fixes: [
                {
                  ...chat("fix", "Restart the pickup workers"),
                  stage: "deploying",
                  sev1FastPath: true,
                  review: "post_hoc",
                  delivery: null,
                  audit: null,
                },
              ],
              activeFixTaskId: "fix",
              edges: [],
            },
          },
        ],
      },
    },
  };
  const { buildEmergencyThreadDisplayIndex } =
    await import("@t3tools/client-runtime/state/factory-board");
  return {
    ...actual,
    focusEnvironment: { ...actual.focusEnvironment, servers: Atom.make(() => [server]) },
    emergencyThreadDisplaysAtom: Atom.make(() => buildEmergencyThreadDisplayIndex([server])),
  };
});

import { render } from "../../../test/render";
import { ChatHeader } from "./ChatHeader";

function header(title: string, threadId = "thread") {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make(threadId)}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("does not open the current thread's menu when the parent is right-clicked", async () => {
  openMenu.mockClear();
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={EnvironmentId.make("environment")}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Child thread"
      isServerThread
      activeProject={null}
      originTitle="Parent thread"
      originDescription="Open parent thread: Parent thread"
      onOpenOrigin={() => {}}
      originThreadEnvironmentId={EnvironmentId.make("environment")}
      originThreadId={ThreadId.make("parent")}
      rightPanelOpen={false}
    />,
  );
  await screen
    .getByRole("button", { name: "Open parent thread: Parent thread" })
    .click({ button: "right" });
  expect(openMenu).not.toHaveBeenCalledWith("thread");
  expect(openMenu).toHaveBeenLastCalledWith("parent");

  await screen
    .getByRole("button", { name: "Thread actions for Child thread" })
    .click({ button: "right" });
  expect(openMenu).toHaveBeenLastCalledWith("thread");
});

it("names an emergency chat by its live title and role, not the alert it was opened with", async () => {
  const raw = "Production incident: Queue pickup stalled (pickup_stall)";
  await using screen = await render(header(raw, "lead"));
  const title = screen.getByRole("button", { name: "Thread actions for Queue pickup stalled" });
  await expect.element(title).toBeVisible();
  await expect.element(screen.getByText("Lead Commander")).toBeVisible();
  expect(screen.container.textContent).not.toContain("pickup_stall");

  // Renaming starts from the title on screen, and leaving it untouched saves nothing.
  persisted.title = raw;
  await title.dblClick();
  await expect
    .element(screen.getByRole("textbox", { name: "Thread title" }))
    .toHaveValue("Queue pickup stalled");
  await userEvent.keyboard("{Enter}");
  await expect.element(title).toHaveFocus();
  expect(persisted.title).toBe(raw);

  await screen.rerender(header(raw, "fix"));
  await expect
    .element(screen.getByRole("button", { name: "Thread actions for Restart the pickup workers" }))
    .toBeVisible();
  await expect.element(screen.getByText("Active Fix")).toBeVisible();
});
