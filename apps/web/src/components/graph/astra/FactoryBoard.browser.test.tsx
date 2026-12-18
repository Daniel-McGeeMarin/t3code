import { graphIndex, type Task } from "@t3tools/client-runtime/state/task-graph";
import {
  EnvironmentId,
  type FactoryGraphAction,
  type FactoryGraphResponse,
  type FactoryHealth,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { SharedTooltipProvider } from "../../ui/shared-tooltip";
import type { GraphCommands } from "../GraphControls";
import { FilterBar, TrashBin } from "./Controls";
import type { AstraGraphViewProps } from "./AstraGraphView";
import { factoryStats } from "./factory";
import { AutonomyToggle, FactoryMeta, GateCard } from "./FactoryControls";
import { FactoryStrip } from "./FactoryStrip";
import { buildFlow, type AstraFilter } from "./flow";
import { DeadlineClock, Timeline } from "./Timeline";

const stamp = "2026-12-14T16:00:00Z";
const environmentId = EnvironmentId.make("machine");
const fresh = { status: "fresh", asOf: stamp } as const;

function task(id: string, patch: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    domain: "factory",
    priority: "p1",
    effectivePriority: "p1",
    mode: "probe",
    kind: "task",
    triageState: "placed",
    status: "ready",
    description: "",
    icon: null,
    activeSlot: null,
    parentId: null,
    project: null,
    acceptance: null,
    starterPrompt: null,
    contextPacket: null,
    reportSummary: null,
    reportRef: null,
    proposedPrereqs: [],
    execution: null,
    threadId: null,
    environmentId: null,
    threadStatus: null,
    updatedAt: stamp,
    revision: 7,
    doneAt: null,
    deadlineAt: null,
    unlocksIds: [],
    unlocksCount: 0,
    blockedBy: [],
    ...patch,
  };
}

function graph(nodes: Task[], factoryHealth?: FactoryHealth): FactoryGraphResponse {
  return {
    environmentId,
    updatedAt: stamp,
    intakeCount: 0,
    activeSlots: { used: 0, cap: 4 },
    sources: {
      threads: fresh,
      checkin: fresh,
      handoffs: fresh,
      pager: fresh,
      outgoing: fresh,
      workflows: fresh,
    },
    completedNodes: [],
    nodes,
    leverageRanking: [],
    edges: [],
    ...(factoryHealth ? { factoryHealth } : {}),
  };
}

const andon = {
  kind: "andon",
  question: "Tests fail on main. Retry or hand over?",
  raisedAt: stamp,
  options: [
    { id: "park", label: "park", effect: "park" },
    { id: "retry_once", label: "retry_once", effect: "resume", recommended: true },
  ],
} as const;

const health: FactoryHealth = {
  connected: true,
  unlaunchableCount: 2,
  runningCount: 3,
  queuedCount: 5,
  escalatedCount: 1,
  shippedCount: 2,
  doomLoopWarnings: 1,
  longAutoWarnings: 0,
  lanes: [
    { lane: "product", active: 1, cap: 4, queued: 1 },
    { lane: "repair", active: 2, cap: 2, queued: 3 },
  ],
  items: [
    {
      key: "doom_loop:raised",
      severity: "warn",
      title: "Repeated failures",
      summary: "This attempt is repeating the same failing action.",
      taskId: "raised",
    },
  ],
};

function commands(readOnly = false) {
  const submit = vi.fn(async (_input: FactoryGraphAction) => ({ environmentId, nodeId: "raised" }));
  const graphCommands: GraphCommands = { environmentId, busy: false, readOnly, submit };
  return { submit, commands: graphCommands };
}

it("restores a task from the graph recycle bin", async () => {
  const { submit, commands: graphCommands } = commands();
  const data = graph([]);
  const trashed = task("old", { title: "Old task", status: "trashed" });
  const withTrash = { ...data, trashedNodes: [trashed] };
  const graphProps = {
    data: withTrash,
    index: graphIndex(withTrash),
    selected: null,
    readOnly: false,
    commands: graphCommands,
    lineup: {} as AstraGraphViewProps["lineup"],
    onPick: vi.fn(),
    onOpenChat: vi.fn(),
    onOpenManager: vi.fn(),
    onClose: vi.fn(),
  } satisfies Pick<AstraGraphViewProps, "data" | "index" | "readOnly" | "commands"> &
    Partial<AstraGraphViewProps>;
  await using screen = await render(<TrashBin graph={graphProps as AstraGraphViewProps} />);

  await userEvent.click(screen.getByRole("button", { name: "Trash (1)" }));
  const popup = page.getByRole("dialog", { name: "Trash" });
  await expect.element(popup.getByText("Old task")).toBeVisible();
  await userEvent.click(popup.getByRole("button", { name: "Restore" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    taskId: "old",
    expectedRevision: 7,
    action: "restore",
  });
});

const raised = task("raised", {
  title: "Fix flaky deploy test",
  autonomy: "auto",
  escalated: true,
  gate: andon,
  lane: "repair",
  attemptNum: 3,
  deliveryStage: "evicted",
});

it("resolves a gate with the chosen option and the note typed beside it", async () => {
  const { submit, commands: graphCommands } = commands();
  await using screen = await render(<GateCard node={raised} commands={graphCommands} />);

  await expect.element(screen.getByText("Tests fail on main. Retry or hand over?")).toBeVisible();
  await expect.element(screen.getByText("Andon cord")).toBeVisible();
  // The recommended answer leads and reads as the primary action.
  const options = screen.getByRole("button").elements();
  expect(options.map((option) => option.getAttribute("data-gate-option"))).toEqual([
    "retry_once",
    "park",
  ]);
  expect(options[0]?.hasAttribute("data-recommended")).toBe(true);

  await userEvent.fill(screen.getByRole("textbox", { name: "Note for the agent" }), "rebase first");
  await userEvent.click(screen.getByRole("button", { name: /^Retry once/ }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    taskId: "raised",
    expectedRevision: 7,
    action: "resolve_gate",
    optionId: "retry_once",
    note: "rebase first",
  });
  await expect.element(screen.getByRole("textbox", { name: "Note for the agent" })).toHaveValue("");
});

it("shows a gate without letting a read-only viewer answer it", async () => {
  const { submit, commands: graphCommands } = commands(true);
  await using screen = await render(<GateCard node={raised} commands={graphCommands} />);

  await expect.element(screen.getByRole("button", { name: "Park" })).toBeDisabled();
  await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
});

it("hands a task to a person from the Auto and Human toggle", async () => {
  const { submit, commands: graphCommands } = commands();
  await using screen = await render(
    <div className="flex items-center gap-2">
      <AutonomyToggle node={task("t1", { autonomy: "auto" })} commands={graphCommands} />
      <FactoryMeta node={raised} />
    </div>,
  );

  await expect
    .element(screen.getByRole("button", { name: /^Auto/ }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.click(screen.getByRole("button", { name: /^Human/ }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    taskId: "t1",
    expectedRevision: 7,
    action: "set_autonomy",
    autonomy: "human",
  });
  await expect.element(screen.getByText("Repair lane")).toBeVisible();
  await expect.element(screen.getByText("Attempt 3")).toBeVisible();
  await expect.element(screen.getByText("Evicted from queue")).toBeVisible();
});

it("lights the Factory strip red for unlaunchable work and opens its health", async () => {
  const data = graph([raised], health);
  const index = graphIndex(data);
  const onPick = vi.fn();
  const onEscalated = vi.fn();
  await using screen = await render(
    <div className="@container/bar w-[1100px] p-4">
      <FactoryStrip
        stats={factoryStats(data, index)}
        index={index}
        onPick={onPick}
        onEscalated={onEscalated}
      />
    </div>,
  );

  const strip = screen.getByRole("button", {
    name: "Factory health. Auto: 3 running, 5 queued, 1 escalated, 2 unlaunchable",
  });
  await expect.element(strip).toHaveAttribute("data-factory-strip", "critical");
  // The owner filter beside the strip already counts escalations, so the strip leaves them to its panel.
  expect(strip.element().textContent).toBe("Auto3 running·5 queued·2 unlaunchable");
  await userEvent.click(strip);

  const repair = page.getByRole("meter", { name: "Repair lane in use" });
  await expect.element(repair).toHaveAttribute("aria-valuenow", "2");
  await expect.element(repair).toHaveAttribute("aria-valuemax", "2");
  // Repair leads whatever order the Factory reported its lanes in.
  expect(
    page
      .getByRole("meter")
      .elements()
      .map((meter) => meter.getAttribute("aria-label")),
  ).toEqual(["Repair lane in use", "Product lane in use"]);
  const panel = page.getByRole("dialog", { name: "Factory health" });
  await expect.element(panel.getByText("2 unlaunchable")).toBeVisible();
  await expect.element(panel.getByText("Repeated failures")).toBeVisible();

  await userEvent.click(panel.getByRole("button", { name: "Fix flaky deploy test" }));
  expect(onPick).toHaveBeenCalledExactlyOnceWith("raised");

  // The escalated count is the way from the panel to the escalated tasks.
  await userEvent.click(strip);
  await userEvent.click(panel.getByRole("button", { name: "Show 1 escalated task" }));
  expect(onEscalated).toHaveBeenCalledOnce();
  await expect.element(panel).not.toBeInTheDocument();
});

it("leaves unlaunchable off the strip while only Check-In can be counted", async () => {
  const data = graph([task("robot", { mode: "ship", threadStatus: "running" })]);
  const index = graphIndex(data);
  await using screen = await render(
    <div className="@container/bar w-[1100px] p-4">
      <FactoryStrip stats={factoryStats(data, index)} index={index} onPick={vi.fn()} />
    </div>,
  );

  await expect
    .element(
      screen.getByRole("button", {
        name: "Factory health. Auto: 1 running, 0 queued, 0 escalated",
      }),
    )
    .toHaveAttribute("data-factory-strip", "ok");
});

it("separates Needs you from Factory running and filters by owner", async () => {
  const data = graph(
    [
      raised,
      task("mine", { title: "Decide the pricing page", autonomy: "human", lane: "product" }),
      task("robot", {
        title: "Bump the runner image",
        autonomy: "auto",
        lane: "repair",
        threadStatus: "running",
      }),
    ],
    health,
  );
  const index = graphIndex(data);
  const change = vi.fn<(next: AstraFilter) => void>();
  const filter: AstraFilter = {
    allOwners: false,
    coreOnly: false,
    includeParked: true,
    domainScope: "factory",
  };
  const flow = buildFlow(data, index, filter, Date.parse(stamp));
  await using screen = await render(
    <div className="flex h-[720px] w-[1300px] flex-col">
      <FilterBar flow={flow} filter={filter} change={change} />
      <SharedTooltipProvider>
        <DeadlineClock value={stamp}>
          <Timeline
            flow={flow}
            selected={null}
            pick={vi.fn()}
            chat={vi.fn()}
            roster={{ size: 4, filled: 0, emptySlots: 4, keys: new Set(), offKeys: new Set() }}
            toggleLineup={vi.fn()}
            readOnly={false}
            busy={false}
            reset={vi.fn()}
            filter={filter}
          />
        </DeadlineClock>
      </SharedTooltipProvider>
    </div>,
  );

  const needsYou = screen.getByRole("group", { name: /^Needs you/ });
  const running = screen.getByRole("group", { name: /^Factory running/ });
  await expect.element(needsYou.getByText("1 escalated")).toBeVisible();
  await expect.element(running.getByText("1 running")).toBeVisible();
  // The escalation leads Needs you, and carries the gate's question on the card.
  expect(
    needsYou
      .getByRole("article")
      .elements()
      .map((card) => card.getAttribute("data-task-card")),
  ).toEqual(["raised", "mine"]);
  await expect.element(needsYou.getByText("Tests fail on main. Retry or hand over?")).toBeVisible();
  expect(
    running
      .getByRole("article")
      .elements()
      .map((card) => card.getAttribute("data-task-owner")),
  ).toEqual(["auto"]);
  // An autonomous task takes no lineup seat once the Factory launches it.
  await expect.element(running.getByRole("button", { name: /lineup/i })).not.toBeInTheDocument();
  await expect
    .element(needsYou.getByRole("button", { name: "Add Decide the pricing page to the lineup" }))
    .toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: /^Escalated\s*1$/ }));
  expect(change).toHaveBeenLastCalledWith({ ...filter, owner: "escalated" });
  await userEvent.click(screen.getByRole("button", { name: /^Repair\s*2$/ }));
  expect(change).toHaveBeenLastCalledWith({ ...filter, lane: "repair" });
});
