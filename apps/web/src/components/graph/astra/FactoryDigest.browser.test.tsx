// oxlint-disable t3code/no-mock-soup-in-tests -- The socket is the only fake layer. The pages, their atoms and the router are real.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryBoard,
  FactoryDigest,
  FactoryOpsStrip,
  FactoryTaskSnapshot,
} from "@t3tools/contracts/factory";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import "~/index.css";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  type FakeDriver,
} from "../../../../test/fakeEnvironment";
import { data, focusTime, threads } from "../../../../test/focusFixture";
import { graphApi } from "../../../../test/graphFixture";
import { openFocus } from "../../../../test/openFocus";
import { readComposerDraftPrompt, useComposerDraftStore } from "../../../composerDraftStore";
import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { focusEnvironment } from "../../../state/focus";

vi.mock(
  "../../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const environmentId = EnvironmentId.make(ENVIRONMENT_ID);

function snapshot(id: string, patch: Partial<FactoryTaskSnapshot>): FactoryTaskSnapshot {
  return {
    id,
    title: id,
    brief: null,
    acceptance: null,
    state: "waiting_human",
    repo: null,
    autoStart: true,
    starterTurn: "execute",
    waitFor: null,
    waitDeadlineAt: null,
    sleepUntil: null,
    sleepReason: null,
    humanQuestion: null,
    humanRecommended: null,
    turnsTotal: 1,
    turnsWarning: false,
    nonMergeStreak: 0,
    isEmergency: false,
    incidentKey: null,
    emergencyDismissedAt: null,
    alarmState: "none",
    alarmFireAt: null,
    ...patch,
  };
}

const mess = snapshot("broken-writes", {
  title: "Restore writes",
  pauseKind: "mess_report",
  whatBroke: "Writes fail in one region",
  blastRadius: "Two projects",
  turns: [
    {
      id: "turn-1",
      taskId: "broken-writes",
      turnSeq: 1,
      role: "execute",
      brief: null,
      threadId: threads[3]!.id,
      environmentId,
      threadBookmarkMsgId: null,
      reuseThread: false,
      state: "ended",
      ending: "needs_human",
      triggeredBy: null,
      startedAt: focusTime,
      endedAt: focusTime,
    },
  ],
});
const paused = snapshot("stuck-release", {
  title: "Roll out the scheduler",
  state: "waiting_release",
  delivery: { phase: "release_paused", releasePauseReason: "Canary failed" },
});

const factoryBoard = (patch: Partial<FactoryBoard>): FactoryBoard => ({
  emergencies: [],
  needsYou: [],
  running: [],
  sleeping: [],
  waitingRelease: [],
  ready: [],
  providers: [],
  founderOverrides: [],
  turnsWarnings: [],
  ...patch,
});

const digest: FactoryDigest = {
  environmentId,
  generatedAt: focusTime,
  windowHours: 24,
  windowStart: "2026-12-13T10:23:15.000Z",
  windowEnd: focusTime,
  messesAndAlerts: [
    {
      kind: "evict_main",
      taskId: "reverted",
      title: "Cache rewrite",
      repo: "example/project",
      pauseKind: null,
      whatBroke: "Builds read stale outputs",
      messSummary: null,
      blastRadius: "Every branch build",
      threadId: threads[4]!.id,
      prNumber: 12,
      prUrl: "https://github.com/example/project/pull/12",
      occurredAt: focusTime,
    },
  ],
  shipped: [
    {
      taskId: "shipped",
      title: "Faster pickup",
      repo: "example/project",
      lane: "product",
      priority: "p1",
      doneOutcome: "merged",
      mergedSha: null,
      prNumber: 14,
      prUrl: "javascript:alert(1)",
      threadId: threads[5]!.id,
      doneAt: focusTime,
      turnsTotal: 3,
      reviewRounds: 1,
    },
  ],
  completedOps: [
    {
      taskId: "op",
      title: "Queue delay",
      repo: null,
      lane: "repair",
      priority: "p2",
      doneOutcome: "no_change",
      doneReason: "Recovered on its own",
      threadId: null,
      doneAt: focusTime,
      turnsTotal: 1,
    },
  ],
  flowEfficiency: {
    activeSeconds: 600,
    necessaryHumanWaitSeconds: 200,
    avoidableHumanWaitSeconds: 50,
    otherWaitSeconds: 150,
    totalTrackedSeconds: 1000,
    activePct: 60,
    necessaryHumanWaitPct: 20,
    avoidableHumanWaitPct: 5,
    otherWaitPct: 15,
    humanPauses: {
      necessary: 3,
      avoidable: 1,
      byKind: {
        mess_report: 1,
        requested_checkin: 0,
        plan_approval: 3,
        customer_cost: 0,
        founder_gate: 0,
        blocked_external: 0,
        untyped_legacy: 0,
      },
    },
  },
  glanceTelemetry: { count: 42, p50Seconds: 7, escalatedCount: 2 },
  plainText: "FACTORY DIGEST\nShipped 1",
};

/** A quiet Factory: nothing asks for a person and nothing runs. */
const stripWith = (patch: Partial<FactoryBoard> = {}): FactoryOpsStrip => ({
  ...data(),
  needsYou: [],
  activeSlots: { used: 0, cap: 4, items: [] },
  board: factoryBoard(patch),
});

function server(patch: Partial<FactoryBoard>) {
  const api = graphApi();
  api.state.board = stripWith(patch);
  const digestWindows: (string | null)[] = [];
  const focusApi = async (request: Request) => {
    const url = new URL(request.url);
    if (!url.pathname.endsWith("/digest")) return api.focusApi(request);
    const hours = url.searchParams.get("window_hours");
    digestWindows.push(hours);
    return Response.json({ ...digest, windowHours: Number(hours) });
  };
  return { state: api.state, digestWindows, focusApi };
}
// An earlier test's answers are still cached for this server.
const refresh = () => {
  appAtomRegistry.refresh(focusEnvironment.board(environmentId));
  appAtomRegistry.refresh(focusEnvironment.graph({ environmentId }));
};
const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
type App = Awaited<ReturnType<typeof openFocus>>;
const at = (app: App, threadId: string) =>
  vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${environmentId}/${threadId}`),
  );

it("pins mess reports and paused releases above the sidebar, one click from their chat", async () => {
  const { state, focusApi } = server({ messReports: [mess], needsYou: [mess] });
  await using app = await openFocus(268, { focusApi });
  refresh();
  const strip = () => app.container.querySelector<HTMLElement>("[data-mess-strip]");
  const kinds = () =>
    [...app.container.querySelectorAll<HTMLElement>("[data-mess-alert]")].map((row) => [
      row.dataset.messAlert,
      row.dataset.messKind,
    ]);
  await vi.waitFor(() => expect(kinds()).toEqual([[mess.id, "mess_report"]]));
  expect(strip()!.textContent).toContain("Restore writes · Mess Report");
  expect(strip()!.textContent).toContain("Writes fail in one region");
  expect(strip()!.textContent).toContain("Blast radius: Two projects");
  await button(/^Restore writes · Mess Report/).click();
  await at(app, threads[3]!.id);

  state.board = stripWith({ messReports: [mess], waitingRelease: [paused] });
  refresh();
  await expect.element(button("2 Factory Alerts")).toHaveAttribute("aria-expanded", "true");
  expect(kinds()).toEqual([
    [mess.id, "mess_report"],
    [paused.id, "release_paused"],
  ]);
  expect(strip()!.textContent).toContain("Canary failed");
  // No turn has a chat yet, so the task itself opens.
  await button(/^Roll out the scheduler · Release Paused/).click();
  await vi.waitFor(() =>
    expect(app.router.state.location).toMatchObject({
      pathname: "/graph",
      search: { env: environmentId, task: paused.id },
    }),
  );

  state.board = stripWith();
  refresh();
  await vi.waitFor(() => expect(strip()).toBeNull());
});

it("opens on the daily report, reads it in full and leaves questions about it in the manager's draft", async () => {
  const { state, digestWindows, focusApi } = server({ messReports: [mess] });
  // Only a chat outside the Factory can hold the manager's slot.
  const manager = { ...threads[6]!, isFactory: false };
  await using app = await openFocus(
    268,
    { focusApi, settings: { factoryManagerThread: { environmentId, threadId: manager.id } } },
    [...threads.slice(0, 6), manager],
  );
  refresh();
  const ref = { environmentId, threadId: manager.id };
  const openGraph = () => app.router.navigate({ to: "/graph", search: { env: environmentId } });
  const part = (name: string) =>
    app.container.querySelector<HTMLElement>(`[data-digest-${name}]`)?.textContent;
  await openGraph();
  // Intake leaves the header once nothing waits for triage.
  await expect.element(button("Intake (2)")).toBeVisible();
  state.graph = { ...state.graph, intakeCount: 0 };
  refresh();
  await expect.element(button(/^Intake/)).not.toBeInTheDocument();
  // Factory opens on the report and the open question, with nothing to press first.
  const overview = page.getByRole("region", { name: "Factory overview" });
  await expect.element(overview.getByText("Faster pickup")).toBeVisible();
  await expect.element(overview.getByText("Builds read stale outputs")).toBeVisible();
  // Every agent on the live task is a way into its chat.
  await overview.getByRole("button", { name: /^Open chat: Shared build cache/ }).click();
  await at(app, threads[2]!.id);
  await openGraph();
  await button("Reports (1 alert)").click();

  await vi.waitFor(() => expect(part("mess-banner")).toContain("Reverted from main"));
  expect(part("mess-banner")).toContain("Builds read stale outputs");
  expect(part("mess-banner")).toContain("Blast radiusEvery branch build");
  await expect
    .element(page.getByRole("link", { name: "#12" }))
    .toHaveAttribute("href", digest.messesAndAlerts[0]!.prUrl!);
  expect(part("shipped")).toContain("3 turns · 1 review round");
  // A pull request link that is not https never reaches the page.
  expect(app.container.querySelector("[data-digest-shipped] a")).toBeNull();
  expect(part("ops")).toContain("No change");
  expect(part("ops")).toContain("Recovered on its own");
  expect(part("flow")).toContain("Agents working60%");
  expect(part("flow")).toContain("Waiting on you, needed20% · 3 pauses");
  expect(part("flow")).toContain("Waiting on you, avoidable5% · 1 pause");
  expect(part("glance")).toBe("First-look triage: 42 alerts classified, median 7s, 2 escalated");

  await button("View as text").click();
  expect(part("plain-text")).toBe(digest.plainText);
  await button("72h").click();
  await vi.waitFor(() => expect(digestWindows).toEqual(["24", "72"]));
  await button("View as text").click();

  // Asking adds to what the person had already typed, opens the chat and sends nothing.
  useComposerDraftStore.getState().setPrompt(ref, "Also check the backlog.\n");
  await button("Ask Factory Manager: Faster pickup").click();
  await at(app, manager.id);
  const first = readComposerDraftPrompt(ref)!;
  expect(first).toMatch(/^Also check the backlog\.\n\nLet's discuss this item[^]*Faster pickup/);
  expect(dispatchedCommands().filter(({ type }) => type.startsWith("message"))).toEqual([]);

  // A link to a task takes the page back from the digest.
  const panel = page.getByRole("region", { name: "Daily report", exact: true });
  await openGraph();
  await button("Reports (1 alert)").click();
  await expect.element(panel).toBeVisible();
  await app.router.navigate({ to: "/graph", search: { env: environmentId, node: "docs" } });
  await expect.element(panel).not.toBeInTheDocument();
});
