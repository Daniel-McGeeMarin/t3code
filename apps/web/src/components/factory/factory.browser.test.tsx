import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import type { FactoryResult, OpsAction, ThreadCapsule } from "../../lib/factoryApi";
import { AmbientCommandStripView } from "./AmbientCommandStrip";
import { DecisionRecallView, type RecallTarget } from "./DecisionRecallModal";
import {
  HEALTHY_SNAPSHOT,
  INCIDENT_SNAPSHOT,
  LINEAGE,
  NOW_MS,
  RECALL,
} from "./factory.test-fixtures";
import { deriveStripPills, type OpsTab } from "./factory.logic";
import { LineageTreeDrawerView } from "./LineageTreeDrawer";
import { type OpsActionOutcome, OpsCommandDrawerView } from "./OpsCommandDrawer";

const CAPSULE: FactoryResult<ThreadCapsule> = {
  status: "ok",
  data: {
    charterVersion: 3,
    latestCharter: "Make dependency restore O(1).",
    bindingConstraints: [{ id: "1", text: "Never share a depdisk across tenants." }],
    advisoryItems: [],
    artifacts: [],
    openLoops: [],
    humanSpineCount: 2,
  },
};

const find = <E extends Element = HTMLElement>(selector: string) =>
  vi.waitFor(() => {
    const element = document.querySelector<E>(selector);
    expect(element, selector).not.toBeNull();
    return element!;
  });
const buttonNamed = (text: string) =>
  vi.waitFor(() => {
    const button = [...document.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === text,
    );
    expect(button, text).toBeDefined();
    return button!;
  });
const click = (element: Element) => act(() => (element as HTMLElement).click());

describe("AmbientCommandStrip", () => {
  const strip = (
    snapshot: typeof HEALTHY_SNAPSHOT,
    handlers: { onOpenTab?: (tab: OpsTab) => void; onOpenLineage?: () => void } = {},
    staleReason: string | null = null,
  ) => (
    <AmbientCommandStripView
      pills={deriveStripPills(snapshot, NOW_MS)}
      staleReason={staleReason}
      onOpenTab={handlers.onOpenTab ?? (() => {})}
      onOpenLineage={handlers.onOpenLineage ?? (() => {})}
    />
  );
  const pill = (container: HTMLElement, name: string) =>
    container.querySelector<HTMLElement>(`[data-factory-pill="${name}"]`);

  it("is a row of quiet glyphs while healthy", async () => {
    await using screen = await render(strip(HEALTHY_SNAPSHOT));
    const root = screen.container.querySelector("[data-factory-strip]")!;
    expect(root.getAttribute("data-factory-strip")).toBe("healthy");
    expect(pill(screen.container, "incidents")!.dataset.tone).toBe("clear");
    // Only the counts that carry information are spelled out.
    expect(root.textContent).toBe("02/4Lineage");
    expect(pill(screen.container, "degraded")).toBeNull();
  });

  it("names what fired and opens the matching drawer tab", async () => {
    const onOpenTab = vi.fn();
    const onOpenLineage = vi.fn();
    await using screen = await render(strip(INCIDENT_SNAPSHOT, { onOpenTab, onOpenLineage }));
    expect(
      screen.container.querySelector("[data-factory-strip]")!.getAttribute("data-factory-strip"),
    ).toBe("incident");
    // Contained by a hot patch, permanent fix still owed: amber, not red.
    expect(pill(screen.container, "incidents")!.dataset.tone).toBe("warning");
    expect(pill(screen.container, "incidents")!.textContent).toBe("Incidents1");
    // A pill with nothing to report stays a bare glyph even while others fire.
    expect(pill(screen.container, "health")!.textContent).toBe("");
    expect(pill(screen.container, "needs-you")!.textContent).toBe("Needs you2");
    expect(pill(screen.container, "ben")!.dataset.tone).toBe("warning");
    expect(pill(screen.container, "slots")!.textContent).toBe("Slots4/4");

    await click(pill(screen.container, "incidents")!);
    await click(pill(screen.container, "slots")!);
    await click(pill(screen.container, "lineage")!);
    expect(onOpenTab.mock.calls).toEqual([["incidents"], ["handoffs"]]);
    expect(onOpenLineage).toHaveBeenCalledOnce();
  });

  it("says so when a source is missing or the snapshot is stale", async () => {
    await using screen = await render(
      strip({ ...HEALTHY_SNAPSHOT, degradedSources: ["customer-health"] }),
    );
    expect(
      screen.container.querySelector("[data-factory-strip]")!.getAttribute("data-factory-strip"),
    ).toBe("degraded");
    expect(pill(screen.container, "degraded")!.getAttribute("aria-label")).toBe(
      "Partial data. No answer from: customer-health",
    );
    await screen.rerender(strip(HEALTHY_SNAPSHOT, {}, "timeout"));
    expect(pill(screen.container, "degraded")!.getAttribute("aria-label")).toBe(
      "Showing the last good snapshot. The newest update failed: timeout",
    );
  });
});

describe("OpsCommandDrawer", () => {
  const drawer = (
    tab: OpsTab,
    onAction: (action: OpsAction) => Promise<OpsActionOutcome>,
    onOpenThread: (threadId: string) => void = () => {},
  ) => (
    <OpsCommandDrawerView
      tab={tab}
      snapshot={INCIDENT_SNAPSHOT}
      staleReason={null}
      nowMs={NOW_MS}
      onTabChange={() => {}}
      onClose={() => {}}
      onAction={onAction}
      onOpenThread={onOpenThread}
    />
  );
  const ok = (threadId: string | null = null) =>
    vi.fn(async (_action: OpsAction): Promise<OpsActionOutcome> => ({
      ok: true,
      result: { threadId },
    }));

  it("undoes a hot patch only after an inline confirm", async () => {
    const onAction = ok();
    await using _screen = await render(drawer("incidents", onAction));
    const row = await find('[data-ledger-row="led-1"]');
    expect(row.querySelector("[data-countdown]")!.textContent).toBe("2d 22h left");

    await click(await buttonNamed("Undo"));
    await buttonNamed("Undo it");
    expect(onAction).not.toHaveBeenCalled();
    await click(await buttonNamed("Keep"));
    expect(onAction).not.toHaveBeenCalled();

    await click(await buttonNamed("Undo"));
    await click(await buttonNamed("Undo it"));
    expect(onAction.mock.calls).toEqual([
      [{ action: "ledger_revert", payload: { ledgerId: "led-1" } }],
    ]);
  });

  it("opens the Wave-2 permanent fix thread for an incident the hot patch already healed", async () => {
    const onAction = ok("thread-neon");
    const onOpenThread = vi.fn();
    await using _screen = await render(drawer("incidents", onAction, onOpenThread));
    await click(await find('[data-open-wave2="inc-1"]'));
    await vi.waitFor(() => expect(onOpenThread).toHaveBeenCalledWith("thread-neon"));
    expect(onAction.mock.calls).toEqual([
      [{ action: "open_wave2_neon_thread", payload: { incidentId: "inc-1", ledgerId: "led-1" } }],
    ]);
  });

  it("shows why an action did not go through and leaves the patch in place", async () => {
    const onAction = vi.fn(async (): Promise<OpsActionOutcome> => ({
      ok: false,
      message: "ledger locked",
    }));
    await using _screen = await render(drawer("incidents", onAction));
    await click(await buttonNamed("Undo"));
    await click(await buttonNamed("Undo it"));
    const alert = await find('[role="alert"]');
    expect(alert.textContent).toBe("That did not go through: ledger locked");
    // The confirm stays open for another try.
    await buttonNamed("Undo it");
  });

  it("collects a required reason without interpreting the text as decision shortcuts", async () => {
    const onAction = ok();
    await using _screen = await render(drawer("needsYou", onAction));
    await click(await find('[data-needs-you="need-1"] [data-option="ship"]'));
    const input = await find('input[name="reason"]');
    await act(() => input.focus());
    await userEvent.keyboard("  {Enter}");
    expect(onAction).not.toHaveBeenCalled();
    await userEvent.keyboard("job 1 checked{Enter}");
    await vi.waitFor(() =>
      expect(onAction.mock.calls).toEqual([
        [
          {
            action: "workflow_answer",
            payload: { id: "need-1", optionId: "ship", reason: "job 1 checked" },
          },
        ],
      ]),
    );
  });

  it("answers decisions from the keyboard: J/K to move, a digit to pick, Enter to send", async () => {
    const onAction = ok();
    await using _screen = await render(drawer("needsYou", onAction));
    const list = await find("[data-needs-you-list]");
    await act(() => list.focus());
    await userEvent.keyboard("{Enter}");
    expect(onAction).not.toHaveBeenCalled();
    await userEvent.keyboard("2");
    await find('[data-needs-you="need-1"] [data-option="hold"][data-armed]');
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("j1{Enter}");
    await vi.waitFor(() =>
      expect(onAction.mock.calls).toEqual([
        [{ action: "workflow_answer", payload: { id: "need-1", optionId: "hold" } }],
        [{ action: "review_budget_decide", payload: { id: "need-2", optionId: "more" } }],
      ]),
    );
  });

  it("lists slots by lane with their blocking contract and acks a handoff in one click", async () => {
    const onAction = ok();
    await using _screen = await render(drawer("handoffs", onAction));
    expect((await find("[data-slots-used]")).textContent).toBe("4/4Incidents 1 · reserved 2");
    const waiting = await find('[data-slot-lane="waiting"] [data-slot-thread="thread-wait"]');
    expect(waiting.textContent).toBe("Cache migrationon Ben2h 0m leftunblocks 3");
    await click(await buttonNamed("Ack"));
    await click(await buttonNamed("Delegate to an agent"));
    expect(onAction.mock.calls).toEqual([
      [{ action: "handoff_ack", payload: { handoffId: "hand-1" } }],
      [{ action: "handoff_delegate", payload: { handoffId: "hand-1" } }],
    ]);
  });
});

describe("LineageTreeDrawer", () => {
  const tree = (
    currentThreadId: string | null,
    handlers: {
      onOpenThread?: (threadId: string) => void;
      loadCapsule?: (threadId: string) => Promise<FactoryResult<ThreadCapsule>>;
    } = {},
  ) => (
    <LineageTreeDrawerView
      open
      result={{ status: "ok", data: LINEAGE }}
      currentThreadId={currentThreadId}
      loadCapsule={handlers.loadCapsule ?? (async () => CAPSULE)}
      onClose={() => {}}
      onOpenThread={handlers.onOpenThread ?? (() => {})}
    />
  );
  const nodeIds = () =>
    [...document.querySelectorAll("[data-lineage-node]")].map((node) =>
      node.getAttribute("data-lineage-node"),
    );

  it("expands and collapses families across open and settled roots", async () => {
    await using _screen = await render(tree(null));
    await find('[data-lineage-node="depdisk"]');
    // The settled family is one line until asked for.
    expect(nodeIds()).toEqual([
      "depdisk",
      "depdisk-detour",
      "depdisk-deep",
      "depdisk-spinoff",
      "old-root",
    ]);
    expect(document.querySelector('[data-lineage-node="depdisk-detour"]')!.textContent).toContain(
      "blocks parent",
    );
    expect(
      document.querySelector('[data-lineage-node="depdisk-deep"] [data-depth]')!.textContent,
    ).toBe("depth 2");
    expect(document.querySelector('[data-lineage-node="depdisk-spinoff"]')!.textContent).toContain(
      "side-quest",
    );

    await click(await find('[data-lineage-toggle="old-root"]'));
    expect(nodeIds()).toContain("old-fork");
    await click(await find('[data-lineage-toggle="depdisk"]'));
    expect(nodeIds()).toEqual(["depdisk", "old-root", "old-fork"]);
    await click(await find('[data-lineage-toggle="depdisk"]'));
    expect(nodeIds()).toContain("depdisk-deep");
  });

  it("marks the current thread and jumps to an open one", async () => {
    const onOpenThread = vi.fn();
    await using _screen = await render(tree("depdisk-deep", { onOpenThread }));
    const current = await find('[aria-current="true"]');
    expect(current.getAttribute("data-lineage-node")).toBe("depdisk-deep");
    expect(current.querySelector("[data-current-marker]")!.textContent).toBe("Current thread");
    await click(await find('[data-lineage-open="depdisk-detour"]'));
    expect(onOpenThread.mock.calls).toEqual([["depdisk-detour"]]);
  });

  it("peeks at a settled thread from its capsule without opening it", async () => {
    const onOpenThread = vi.fn();
    const loadCapsule = vi.fn(async (_threadId: string) => CAPSULE);
    await using _screen = await render(tree(null, { onOpenThread, loadCapsule }));
    await click(await find('[data-lineage-open="depdisk-spinoff"]'));
    const peek = await find('[data-lineage-peek="depdisk-spinoff"]');
    await vi.waitFor(() =>
      expect(peek.textContent).toContain("Never share a depdisk across tenants."),
    );
    expect(loadCapsule.mock.calls[0]![0]).toBe("depdisk-spinoff");
    expect(onOpenThread).not.toHaveBeenCalled();
    // Opening it for real stays one explicit click away.
    await click(await buttonNamed("Open thread"));
    expect(onOpenThread.mock.calls).toEqual([["depdisk-spinoff"]]);
  });
});

describe("DecisionRecall", () => {
  async function openRecall(stack: AsyncDisposableStack) {
    const handlers = {
      search: vi.fn(async (_query: string) => ({ status: "ok", data: RECALL }) as const),
      loadCapsule: vi.fn(async (_threadId: string) => CAPSULE),
      onOpenThread: vi.fn(),
      onContinue: vi.fn((_target: RecallTarget) => {}),
      onInsert: vi.fn((_target: RecallTarget) => {}),
    };
    const screen = stack.use(
      await render(
        <div className="h-105">
          <DecisionRecallView initialQuery="" {...handlers} />
        </div>,
      ),
    );
    await userEvent.type(screen.getByRole("combobox"), "depdisk");
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[data-recall-row="group"]')).toHaveLength(2),
    );
    return handlers;
  }
  const rows = (kind: "group" | "branch") =>
    [...document.querySelectorAll(`[data-recall-row="${kind}"]`)].map(
      (row) => row.getAttribute("data-recall-root") ?? "",
    );

  it("collapses every matching thread of one lineage into one card that expands in place", async () => {
    await using stack = new AsyncDisposableStack();
    const { search } = await openRecall(stack);
    expect(search.mock.calls.at(-1)![0]).toBe("depdisk");
    expect(rows("group")).toEqual(["depdisk", "billing"]);
    expect(rows("branch")).toEqual([]);
    expect(document.querySelector("[data-recall-branches]")!.textContent).toBe(
      "4 matching threads",
    );
    expect(document.querySelector("[data-recall-summary]")!.textContent).toBe(
      "5 threads in 2 lineages, 41ms",
    );

    await userEvent.keyboard("{ArrowRight}");
    expect(rows("branch")).toEqual(["depdisk", "depdisk", "depdisk", "depdisk"]);
    await userEvent.keyboard("{ArrowLeft}");
    expect(rows("branch")).toEqual([]);
  });

  it("peeks on Enter without opening the thread", async () => {
    await using stack = new AsyncDisposableStack();
    const { loadCapsule, onOpenThread, onContinue, onInsert } = await openRecall(stack);
    await userEvent.keyboard("{Enter}");
    const peek = await find('[data-recall-peek="depdisk-detour"]');
    expect(peek.textContent).toContain("Keep the dependency disk as an overlay snapshot.");
    await vi.waitFor(() => expect(peek.textContent).toContain("Living Charterv3"));
    expect(loadCapsule.mock.calls[0]![0]).toBe("depdisk-detour");
    expect(onOpenThread).not.toHaveBeenCalled();
    expect(onContinue).not.toHaveBeenCalled();
    expect(onInsert).not.toHaveBeenCalled();
    // The arrows page through decisions without leaving the peek.
    await userEvent.keyboard("{ArrowDown}");
    await find('[data-recall-peek="billing"]');
    // Escape leaves the peek, not the search.
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(document.querySelector("[data-recall-peek]")).toBeNull());
    expect(rows("group")).toEqual(["depdisk", "billing"]);
  });

  it("continues on Shift+Enter and inserts a pointer on Alt+Enter, for the row under the cursor", async () => {
    await using stack = new AsyncDisposableStack();
    const { onContinue, onInsert, onOpenThread } = await openRecall(stack);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(onContinue.mock.calls[0]![0].hit.threadId).toBe("depdisk-detour");

    // Down one row inside the expanded family: the branch, not the card, is the target.
    await userEvent.keyboard("{ArrowRight}{ArrowDown}{ArrowDown}");
    await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
    expect(onInsert.mock.calls[0]![0]).toMatchObject({
      hit: { threadId: "depdisk", turn: 3 },
      group: { rootThreadId: "depdisk" },
    });
    expect(onOpenThread).not.toHaveBeenCalled();
    expect(document.querySelector("[data-recall-peek]")).toBeNull();
  });
});
