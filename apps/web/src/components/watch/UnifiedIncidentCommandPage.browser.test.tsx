// oxlint-disable t3code/no-mock-soup-in-tests -- The socket is the only fake layer. The page, its atoms and the router are real.
import type {
  FactoryBoard,
  FactoryGraphAction,
  ProductionHealthSnapshot,
  UnifiedIncident,
  UnifiedIncidentChat,
  UnifiedIncidentFeed,
  UnifiedIncidentFix,
} from "@t3tools/contracts/factory";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import "~/index.css";
import { ENVIRONMENT_ID as environmentId, type FakeDriver } from "../../../test/fakeEnvironment";
import { data, focusTime, threads } from "../../../test/focusFixture";
import { graphApi } from "../../../test/graphFixture";
import { openFocus } from "../../../test/openFocus";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { focusEnvironment } from "../../state/focus";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const prUrl = "https://github.com/example/project/pull/748";
const at = (secondsAgo: number) =>
  new Date(Date.parse(focusTime) - secondsAgo * 1000).toISOString();

function chat(
  taskId: string,
  title: string,
  patch: Partial<UnifiedIncidentChat> = {},
): UnifiedIncidentChat {
  return {
    taskId,
    title,
    state: "done",
    active: false,
    model: { provider: "codex", model: "gpt-6.3-astra" },
    startedAt: at(800),
    endedAt: null,
    ...patch,
  };
}

const priority = { provider: "codex", model: "gpt-6.3-astra", serviceTier: "priority" };
const folded = Array.from({ length: 7 }, (_, index) =>
  chat(`folded-${index}`, `Folded signal ${index}`, {
    threadId: threads[index === 0 ? 4 : 5]!.id,
    environmentId,
  }),
);
const fix: UnifiedIncidentFix = {
  ...chat("fix", "Add the missing pickup index", {
    state: "running",
    active: true,
    threadId: threads[3]!.id,
    environmentId,
    model: priority,
  }),
  repo: "example/project",
  stage: "deploying",
  sev1FastPath: true,
  review: "post_hoc",
  delivery: { phase: "rolling_prod", prNumber: 748, prUrl },
  audit: chat("fix", "Audit the pickup index", { threadId: threads[6]!.id, environmentId }),
};

const production: ProductionHealthSnapshot = {
  status: "stalled",
  observedAt: at(12),
  runningVms: 0,
  queuedJobs: 572,
  oldestQueueWaitSeconds: 410,
  stalledRegions: ["region-one"],
  slowQueries: [
    { name: "claim_next_job", region: "region-one", durationSeconds: 28.4, count: 6 },
    { name: "count_waiting", durationSeconds: 9 },
  ],
  replicas: [
    { name: "replica-a", role: "leader", version: "v1.42.1", ready: true },
    { name: "replica-b", role: "standby", version: "v1.42.0", ready: true },
  ],
  stale: false,
  converged: false,
};
const healthy: ProductionHealthSnapshot = {
  ...production,
  status: "healthy",
  runningVms: 48,
  queuedJobs: 3,
  oldestQueueWaitSeconds: 4,
  stalledRegions: [],
  slowQueries: [],
  replicas: production.replicas.map((replica) => ({ ...replica, version: "v1.42.1" })),
  converged: true,
};

const detector = (name: string, status: string) => ({
  detector: name,
  region: "region-one",
  status,
  alertCount: 1,
  firstSeenAt: at(840),
  lastSeenAt: at(10),
});
const customer = (name: string, status: string, alertCount: number) => ({
  customer: name,
  status,
  alertCount,
  firstSeenAt: at(840),
  lastSeenAt: at(10),
  detectors: [detector("pickup_stall", status), detector("timeout_spike", status)],
});

const stalled: UnifiedIncident = {
  id: "commander",
  title: "Job pickup stalled in one region",
  incidentKey: "platform:pickup",
  generation: 1,
  platform: true,
  status: "stalled",
  stage: "deploying",
  openedAt: at(845),
  startedAt: at(845),
  containedAt: null,
  recoveredAt: null,
  downtimeSeconds: 845,
  alarmState: "firing",
  ringAt: at(30),
  emergencyDismissedAt: null,
  regions: ["region-one"],
  alertCount: 31,
  affectedCustomers: [
    customer("Org Gamma", "green", 2),
    customer("Org Beta", "recovering", 9),
    customer("Org Alpha", "stalled", 20),
  ],
  coordination: {
    commander: chat("commander", "Job pickup stalled in one region", {
      state: "running",
      active: true,
      role: "emergency",
      threadId: threads[2]!.id,
      environmentId,
      model: priority,
    }),
    supporting: folded,
    fixes: [fix],
    activeFixTaskId: "fix",
    edges: [],
  },
};
const recovered: UnifiedIncident = {
  ...stalled,
  id: "earlier",
  title: "Slow uploads",
  incidentKey: "platform:uploads",
  platform: false,
  status: "recovered",
  stage: "recovered",
  startedAt: at(7200),
  containedAt: at(6900),
  recoveredAt: at(6600),
  downtimeSeconds: 600,
  alarmState: "acked",
  alertCount: 4,
  affectedCustomers: [],
  coordination: {
    commander: chat("earlier", "Slow uploads"),
    supporting: [],
    fixes: [],
    activeFixTaskId: null,
    edges: [],
  },
};

const emergency = {
  id: "folded-6",
  title: "Folded signal 6",
  state: "running",
  isEmergency: true,
  incidentKey: null,
  emergencyDismissedAt: null,
  alarmState: "firing",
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
  turnsTotal: 1,
  turnsWarning: false,
  nonMergeStreak: 0,
  activeAgent: {
    threadId: threads[5]!.id,
    environmentId,
    turnId: "response",
    turnSeq: 1,
    role: "emergency",
  },
} as const satisfies FactoryBoard["emergencies"][number];

const feed = (
  incidents: readonly UnifiedIncident[],
  patch: Partial<UnifiedIncidentFeed> = {},
): UnifiedIncidentFeed => ({
  environmentId,
  serverTime: focusTime,
  production,
  incidents,
  ...patch,
});

/** A server with one Factory emergency. `feed: null` is one that predates unified incidents. */
function incidentServer(initial: UnifiedIncidentFeed | null) {
  const graph = graphApi();
  graph.state.board = {
    ...data(),
    board: {
      emergencies: [emergency],
      needsYou: [],
      running: [],
      sleeping: [],
      waitingRelease: [],
      ready: [],
      providers: [],
      founderOverrides: [],
      turnsWarnings: [],
    },
  };
  const state = {
    graph: graph.state,
    feed: initial,
    feedStatus: 200,
    lookup: null as UnifiedIncidentFeed | null,
    actions: [] as FactoryGraphAction[],
    reply: Promise.withResolvers<Response>(),
  };
  const missing = () => Response.json({ error: "Not found" }, { status: 404 });
  const focusApi = async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/incidents")) {
      if (state.feedStatus !== 200) {
        return Response.json({ error: "Unavailable" }, { status: state.feedStatus });
      }
      return state.feed ? Response.json(state.feed) : missing();
    }
    if (path.includes("/incidents/")) return state.lookup ? Response.json(state.lookup) : missing();
    if (path.endsWith("/graph/action")) {
      state.actions.push((await request.json()) as FactoryGraphAction);
      return state.reply.promise;
    }
    return graph.focusApi(request);
  };
  return { state, focusApi };
}

// An earlier test's answers are still cached for this server.
const refresh = () => {
  appAtomRegistry.refresh(focusEnvironment.board(environmentId));
  appAtomRegistry.refresh(focusEnvironment.incidents({ environmentId }));
};
type App = Awaited<ReturnType<typeof openFocus>>;
async function openRoom(app: App, incident?: string) {
  await app.router.navigate({ to: "/customer-watch", search: incident ? { incident } : {} });
  refresh();
}
const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const text = (app: App, selector: string) =>
  app.container.querySelector<HTMLElement>(selector)?.textContent;
const vital = (app: App, id: string) =>
  app.container.querySelector<HTMLElement>(`[data-vital="${id}"]`)!;

it("opens a folded HUD emergency's chat, and its parent incident with live vitals and a ticking outage", async () => {
  const { state, focusApi } = incidentServer(feed([stalled, recovered]));
  await using app = await openFocus(268, { focusApi });
  refresh();
  // The card is the way to its chat. The War Room is the button beside it.
  await button("Emergency: Folded signal 6. Open lead chat").click();
  const origin = `/${environmentId}/${threads[5]!.id}`;
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe(origin));
  await button("Open War Room").click();
  await vi.waitFor(() =>
    expect(app.container.querySelector("[data-unified-incident]")).toHaveAttribute(
      "data-unified-incident",
      "commander",
    ),
  );
  expect(app.router.state.location).toMatchObject({
    pathname: "/customer-watch",
    search: { incident: "folded-6" },
  });
  expect(text(app, "article [data-incident-status]")).toBe("STALLED");
  const banner = page.getByRole("article", { name: stalled.title, exact: true });
  await expect.element(banner.getByText("Platform", { exact: true })).toBeVisible();
  await expect.element(banner.getByText("31 alerts unified")).toBeVisible();

  const downtime = () => text(app, '[data-incident-clock="downtime"]');
  expect(downtime()).toBe("14:05");
  vi.setSystemTime(new Date(Date.parse(focusTime) + 5000));
  await vi.waitFor(() => expect(downtime()).toBe("14:10"));

  expect(vital(app, "status").textContent).toContain("STALLED");
  expect(vital(app, "status").textContent).toContain("Updated 17s ago");
  expect(vital(app, "running-vms").dataset.tone).toBe("critical");
  expect(vital(app, "queued-jobs").textContent).toContain("572");
  expect(vital(app, "queue-wait").textContent).toContain("6m 50s");
  expect(vital(app, "slow-queries").textContent).toContain("region-one stalled");
  await button("2 slow queries, 1 stalled region").click();
  await expect.element(page.getByRole("cell", { name: "claim_next_job" })).toBeVisible();
  expect(vital(app, "replicas").dataset.tone).toBe("critical");
  await button(/^Replica parity: Drifted/).click();
  await expect.element(page.getByRole("cell", { name: "v1.42.0" })).toBeVisible();

  const rows = [...app.container.querySelectorAll<HTMLElement>("[data-affected-customer]")];
  expect(rows.map((row) => row.dataset.affectedCustomer)).toEqual([
    "Org Alpha",
    "Org Beta",
    "Org Gamma",
  ]);
  expect(rows[0]!.textContent).toContain("Pickup Stallregion-one");
  expect(rows[0]!.textContent).toContain("Stalled");

  // Recovery freezes the clock at the outage's own length.
  state.feed = feed(
    [{ ...stalled, status: "recovered", containedAt: at(545), recoveredAt: at(245) }, recovered],
    { production: { ...healthy, stale: true } },
  );
  refresh();
  await vi.waitFor(() => expect(downtime()).toBe("10:00"));
  expect(text(app, '[data-incident-clock="contain"]')).toBe("05:00");
  expect(vital(app, "status").textContent).toContain("Stale report");
  expect(vital(app, "replicas").textContent).toContain("Converged · v1.42.1");
  expect(app.container.querySelector("[data-incident-alarm]")).not.toBeNull();
  await expect.element(button("Silence Alarm")).not.toBeInTheDocument();

  // Leaving the room lands on the chat it was opened over.
  await button("Close War Room").click();
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe(origin));
});

it("draws who is on the incident and opens each chat and pull request", async () => {
  const { state, focusApi } = incidentServer(feed([stalled]));
  await using app = await openFocus(208, { focusApi });
  const nodes = () =>
    [...app.container.querySelectorAll<HTMLElement>("[data-graph-node]")].map(
      (node) => node.dataset.graphNode!,
    );
  const visit = async (name: string, threadId: string) => {
    await openRoom(app);
    await button(name).click();
    await vi.waitFor(() =>
      expect(app.router.state.location.pathname).toBe(`/${environmentId}/${threadId}`),
    );
  };
  await visit(`Open Incident commander chat: ${stalled.title}`, threads[2]!.id);
  await visit("Open Active fix chat: Add the missing pickup index", threads[3]!.id);
  await visit("Open folded chat: Folded signal 0", threads[4]!.id);
  await visit("Open Post-hoc audit chat: Audit the pickup index", threads[6]!.id);
  await visit("Jump to Active Fix Chat", threads[3]!.id);
  await visit("Open Lead Chat", threads[2]!.id);

  await openRoom(app);
  await expect.element(page.getByRole("link", { name: "PR #748" })).toHaveAttribute("href", prUrl);
  expect(
    [...app.container.querySelectorAll<HTMLElement>("[data-fix-step]")].map(
      (step) => step.dataset.stepState,
    ),
  ).toEqual(["completed", "pending", "completed", "active", "pending"]);
  const chats = () => nodes().filter((id) => id.startsWith("chat:"));
  expect(chats()).toHaveLength(4);
  await button("+3 more folded chats").click();
  expect(chats()).toHaveLength(7);
  // One line per chat, the fold, the fix and its audit.
  await vi.waitFor(() =>
    expect(app.container.querySelectorAll("[data-graph-edge]")).toHaveLength(10),
  );
  await button("Show fewer chats").click();
  expect(chats()).toHaveLength(4);

  // The commander can ship its own fix. It stays one node.
  const { commander } = stalled.coordination;
  state.feed = feed([
    {
      ...stalled,
      coordination: {
        ...stalled.coordination,
        supporting: [],
        fixes: [{ ...fix, ...commander, audit: null }],
        activeFixTaskId: commander.taskId,
      },
    },
  ]);
  refresh();
  await vi.waitFor(() => expect(nodes()).toEqual(["commander"]));
  await expect.element(page.getByRole("link", { name: "PR #748" })).toBeVisible();
  await expect.element(button("Open Lead Chat")).not.toBeInTheDocument();

  // A chat that has not started says so instead of going nowhere.
  state.feed = feed([
    {
      ...stalled,
      coordination: {
        ...recovered.coordination,
        commander: chat("commander", "Waiting for an agent"),
      },
    },
  ]);
  refresh();
  await expect.element(page.getByText("No fix task spawned yet")).toBeVisible();
  await expect
    .element(button("Incident commander: Waiting for an agent. No chat yet"))
    .toHaveAttribute("aria-disabled", "true");
});

it("strips pager noise from every title in Incident Command and the War Room", async () => {
  const noisy = (title: string) => `Production incident: ${title} (pickup_stall)`;
  const { coordination } = stalled;
  const { state, focusApi } = incidentServer(
    feed([
      {
        ...stalled,
        title: noisy(stalled.title),
        coordination: {
          ...coordination,
          commander: { ...coordination.commander, title: noisy(stalled.title) },
          supporting: [{ ...folded[0]!, title: noisy("Folded signal 0") }],
          fixes: [
            {
              ...fix,
              title: noisy(fix.title),
              audit: { ...fix.audit!, title: noisy("Audit the pickup index") },
            },
          ],
        },
      },
      { ...recovered, title: noisy(recovered.title) },
    ]),
  );
  await using app = await openFocus(208, { focusApi });
  await openRoom(app);
  const labels = (root: Element) =>
    [root, ...root.querySelectorAll("[aria-label]")].map((node) => node.getAttribute("aria-label"));
  const expectClean = (root: Element) =>
    expect(`${root.textContent} ${labels(root).join(" ")}`).not.toMatch(
      /Production incident|pickup_stall/,
    );

  await button("All incidents (2)").click();
  const command = page.getByRole("region", { name: "Incident command" });
  await expect
    .element(command.getByRole("article", { name: stalled.title, exact: true }))
    .toBeVisible();
  for (const name of [
    `${stalled.title}, stalled`,
    `Open Incident commander chat: ${stalled.title}`,
    `Open Active fix chat: ${fix.title}`,
    "Open Post-hoc audit chat: Audit the pickup index",
    "Open folded chat: Folded signal 0",
  ])
    await expect.element(command.getByRole("button", { name, exact: true })).toBeVisible();
  // The detector names in the customer table are data, so only the titles' surfaces are checked.
  for (const surface of ["nav", "article header", "[data-incident-graph]"])
    expectClean(command.element().querySelector(surface)!);

  // A Factory without unified incidents lists its emergency tasks instead.
  state.feed = null;
  const { board } = state.graph.board;
  state.graph.board = {
    ...state.graph.board,
    board: { ...board!, emergencies: [{ ...emergency, title: noisy(emergency.title) }] },
  };
  await openRoom(app);
  const room = page.getByRole("region", { name: "Emergency command center" });
  await expect
    .element(room.getByRole("article", { name: emergency.title, exact: true }))
    .toBeVisible();
  await expect
    .element(room.getByRole("button", { name: `Open chat for ${emergency.title}`, exact: true }))
    .toBeVisible();
  expectClean(room.element());
});

it("shows alarm and HUD presses at once, keeps accepted ones and returns rejected ones", async () => {
  const { state, focusApi } = incidentServer(feed([stalled]));
  await using app = await openFocus(208, { focusApi });
  await openRoom(app);
  const alarm = () =>
    app.container.querySelector<HTMLElement>("[data-incident-alarm]")?.dataset.incidentAlarm;
  const answer = (status: number) => {
    const { resolve } = state.reply;
    state.reply = Promise.withResolvers();
    resolve(
      status === 200
        ? Response.json({ environmentId, nodeId: stalled.id })
        : Response.json({ error: "The pager is unreachable." }, { status }),
    );
  };
  await vi.waitFor(() => expect(alarm()).toBe("firing"));

  await button("Contain & silence").click();
  expect(state.actions).toHaveLength(0);
  await button("Confirm contain & silence").click();
  await vi.waitFor(() => expect(alarm()).toBe("cancelled"));
  expect(text(app, "article [data-incident-status]")).toBe("CONTAINED");
  // A poll that still carries the old state does not flash it.
  refresh();
  answer(503);
  await vi.waitFor(() => expect(alarm()).toBe("firing"));
  expect(text(app, "article [data-incident-status]")).toBe("STALLED");
  await expect.element(page.getByText("The pager is unreachable.")).toBeVisible();

  await button("Snooze 15m").click();
  await vi.waitFor(() => expect(alarm()).toBe("armed"));
  await expect.element(page.getByText("Alarm in 15:00")).toBeVisible();
  answer(200);
  await expect.element(button("Dismiss from HUD")).toBeEnabled();
  expect(alarm()).toBe("armed");
  // Once the server reports a change, its word wins.
  state.feed = feed([{ ...stalled, alarmState: "acked" }]);
  refresh();
  await vi.waitFor(() => expect(alarm()).toBe("acked"));

  await button("Dismiss from HUD").click();
  await expect.element(button("Pin to HUD")).toBeVisible();
  answer(503);
  await expect.element(button("Dismiss from HUD")).toBeEnabled();

  // Advancing to a new generation resets any open containment confirmation.
  state.feed = feed([stalled]);
  refresh();
  await vi.waitFor(() => expect(alarm()).toBe("firing"));
  await button("Contain & silence").click();
  await expect.element(button("Confirm contain & silence")).toBeVisible();
  state.feed = feed([{ ...stalled, generation: stalled.generation + 1 }]);
  refresh();
  await expect.element(button("Confirm contain & silence")).not.toBeInTheDocument();
  await expect.element(button("Contain & silence")).toBeVisible();

  // A failed poll keeps the last snapshot visible but pauses controls until reconnected.
  state.feedStatus = 503;
  refresh();
  await expect.element(page.getByText("Controls paused while reconnecting.")).toBeVisible();
  await expect.element(button("Snooze 15m")).toBeDisabled();
  await expect.element(button("Contain & silence")).toBeDisabled();
  await expect.element(button("Dismiss from HUD")).toBeDisabled();

  const target = {
    environmentId,
    taskId: stalled.id,
    expectedGeneration: stalled.generation,
  };
  expect(state.actions).toEqual([
    {
      ...target,
      action: "alarm_action",
      alarmAction: "cancel",
      reason: "Contained and silenced from Incident Command",
    },
    {
      ...target,
      action: "alarm_action",
      alarmAction: "snooze",
      minutes: 15,
      reason: "Snoozed 15m from Incident Command",
    },
    { ...target, action: "dismiss_emergency", dismissed: true },
  ]);
});

it("reports a healthy day, finds an older incident and falls back without a unified feed", async () => {
  const { state, focusApi } = incidentServer(feed([recovered], { production: healthy }));
  await using app = await openFocus(208, { focusApi });
  await openRoom(app);
  await expect
    .element(page.getByRole("heading", { name: "All clear. Production is healthy." }))
    .toBeVisible();
  await button(/Slow uploads/).click();
  await expect.element(page.getByRole("article", { name: "Slow uploads" })).toBeVisible();
  expect(app.router.state.location.search).toEqual({ incident: "earlier" });

  // A stale report is not proof of health.
  state.feed = feed([], { production: { ...healthy, stale: true } });
  await openRoom(app);
  await expect.element(page.getByRole("heading", { name: "No active incidents." })).toBeVisible();

  state.lookup = feed([{ ...recovered, id: "older", title: "Older outage" }]);
  await openRoom(app, "older-chat");
  await expect.element(page.getByRole("article", { name: "Older outage" })).toBeVisible();

  state.feed = null;
  await openRoom(app);
  await expect
    .element(page.getByRole("region", { name: "Emergency command center" }))
    .toBeVisible();
  await expect.element(page.getByRole("article", { name: "Folded signal 6" })).toBeVisible();
});
