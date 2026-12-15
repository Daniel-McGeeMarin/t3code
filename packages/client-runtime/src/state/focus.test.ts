import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type FactoryOpsStrip,
  type FocusItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import { previewThreads } from "../threadRowPreviewThreads.ts";
import { readFocusServer, FocusRequestError } from "./factory.ts";
import {
  selectFocus,
  focusRowLabel,
  taskPriorityTag,
  supportsFocus,
  focusCountdown,
  createFocusInterruptTracker,
  createWatchTransitionTracker,
  selectCustomerWatch,
  selectCustomerWatchHistory,
  preferredGraphEnvironment,
  defaultFocusExpansion,
  visibleFocusRows,
  pendingDecisions,
  threadActions,
  type FocusServer,
} from "./focus.ts";

const now = "2026-12-14T10:23:00.000Z";
const a = EnvironmentId.make("one"),
  b = EnvironmentId.make("two");
const sample = previewThreads({
  environmentId: a,
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(now),
  random: null,
})[0]!.thread;
const shell = (id: string, environmentId = a) => ({
  ...sample,
  environmentId,
  id: ThreadId.make(id),
  runtime: null,
  pinnedAt: null,
  latestRun: null,
  latestUserAuthoredMessageAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  snoozedUntil: null,
});
function item(id: string, kind: FocusItem["kind"], environmentId = a): FocusItem {
  return {
    id,
    kind,
    environmentId,
    source: kind === "incident" ? "pager" : "threads",
    threadId: ThreadId.make(id),
    title: id,
    revision: "1",
    options:
      kind === "incident"
        ? [{ id: "undo", label: "Undo", recommended: false, requireReason: true }]
        : [],
    recommendation: "Review",
    consequenceOfDelay: "",
    incidentId: kind === "incident" ? id : null,
    deadlineAt: null,
  };
}
const fresh = { status: "fresh", asOf: now } as const;
function board(environmentId = a, needsYou: readonly FocusItem[] = []): FactoryOpsStrip {
  return {
    environmentId,
    needsYou,
    updatedAt: now,
    incidents: needsYou
      .filter((item) => item.incidentId)
      .map((item) => ({
        id: item.id,
        title: item.title,
        whatBroke: item.title,
        generation: item.id,
        priority: "p0",
        evidenceRev: 1,
        startedAt: now,
        closedAt: null,
        state: "OPEN",
        mitigations: [],
      })),
    activeSlots: { items: [], used: 0, cap: 2 },
    sources: {
      pager: fresh,
      checkin: fresh,
      threads: fresh,
      workflows: fresh,
      handoffs: fresh,
      outgoing: fresh,
    },
  };
}
const live = (data = board()): FocusServer => ({
  environmentId: data.environmentId,
  status: "live",
  board: data,
});

describe("Focus", () => {
  it("routes the graph to the highest-weighted live host and honors primary fallback", () => {
    const local = live();
    const cloud = live(board(b));
    const policy = { loadBalancingEnabled: true, loadBalancingWeights: { [a]: 0, [b]: 100 } };
    expect(preferredGraphEnvironment([local, cloud], a, policy)).toBe(b);
    expect(preferredGraphEnvironment([{ ...cloud, status: "offline" }, local], a, policy)).toBe(a);
    expect(
      preferredGraphEnvironment([cloud, local], a, { ...policy, loadBalancingEnabled: false }),
    ).toBe(a);
    expect(
      preferredGraphEnvironment([cloud, local], a, { ...policy, loadBalancingWeights: {} }),
    ).toBe(a);
    expect(
      preferredGraphEnvironment([cloud, local], a, {
        ...policy,
        loadBalancingWeights: { [a]: 0, [b]: 0 },
      }),
    ).toBe(a);
  });
  it("keeps a combined view and falls back to All when filtering to an older server", () => {
    expect(supportsFocus([])).toBe(false);
    expect(supportsFocus([live(), live(board(b))])).toBe(true);
    expect(supportsFocus([live()], b)).toBe(false);
    expect(supportsFocus([live()], a)).toBe(true);
  });
  it("keeps genuine requests, including overflow, and ignores passive alerts", () => {
    const decision = { ...item("choice", "decision"), options: item("action", "incident").options };
    const requests = [
      decision,
      item("agent", "needs_human"),
      item("old", "deadline"),
      item("advice", "decision"),
      item("passive", "handoff"),
    ];
    const threads = [
      ...requests.map((i) => shell(i.id)),
      { ...shell("input"), hasPendingUserInput: true },
      { ...shell("approval"), hasPendingApprovals: true },
      { ...shell("guest"), pendingGuestMessageCount: 1 },
    ];
    const servers = [live(board(a, requests)), live(board(b, [item("agent", "needs_human", b)]))];
    const view = selectFocus({ threads: [...threads, shell("agent", b)], servers, now });
    expect(
      view.shelves.blocked.rows.map((r) => r.thread.environmentId + ":" + r.thread.id),
    ).toEqual(["one:agent", "two:agent"]);
    expect(
      visibleFocusRows(view, "blocked", { ...defaultFocusExpansion, extraBlocked: true }).map(
        (r) => r.thread.id,
      ),
    ).toEqual(["agent", "agent", "approval", "choice", "input", "guest"]);
    expect(view.shelves.working.rows).toEqual([]);
    expect(pendingDecisions(servers, b, ThreadId.make("agent"))[0]?.item.kind).toBe("needs_human");
    expect(selectFocus({ servers, threads: [], now }).shelves.blocked.status).toBe("partial");
  });
  it.each(["review_budget", "send_to_work", "decision"] as const)(
    "shows %s before Clear request",
    (kind) => {
      const clear = {
        ...item("one", "needs_human"),
        options: [
          { id: "clear", label: "Clear request", recommended: false, requireReason: false },
        ],
      };
      const card = {
        ...item("one", kind),
        id: "answer",
        options: item("choice", "incident").options,
      };
      const servers = [live(board(a, [clear, card]))];
      expect(threadActions(servers, clear, null).current?.item).toEqual(card);
      expect(threadActions(servers, clear, clear.id).index).toBe(1);
    },
  );
  it("keeps internal workflow steps out of Focus unless explicitly staged, linked or asking for help", () => {
    const internal = shell("workflow:summary");
    const running = {
      ...shell("step"),
      runtime: sample.runtime,
      workflowRun: { environmentId: a, runId: "r", workflow: "check", step: "run" },
    };
    const staged = shell("workflow:staged");
    const linked = shell("workflow:linked");
    const blocked = shell("workflow:blocked");
    const servers = [
      live({
        ...board(a, [item(blocked.id, "needs_human")]),
        stages: [{ threadId: staged.id, stage: "plan", updatedAt: now, runId: null }],
        taskLinks: [
          { threadId: linked.id, nodeId: "task", mode: "ship", phase: "ready_for_review" },
        ],
        reviews: [
          {
            threadId: internal.id,
            runId: null,
            goal: "Check",
            whatChanged: "Verified the release package.",
            verifiedStatus: "Passed",
            sharpestRisk: "None",
            safeToClose: null,
          },
        ],
      }),
    ];
    const { shelves } = selectFocus({
      servers,
      threads: [
        internal,
        running,
        { ...internal, id: ThreadId.make("workflow:pin"), pinnedAt: now },
        staged,
        linked,
        blocked,
      ],
      now,
    });
    expect(shelves.now.rows.map((r) => r.thread.id)).toEqual([staged.id]);
    expect(shelves.review.rows.map((r) => r.thread.id)).toEqual([linked.id]);
    expect(shelves.working.rows).toEqual([]);
    expect(shelves.blocked.rows.map((r) => r.thread.id)).toEqual([blocked.id]);
  });
  it("surfaces new approvals after settlement while respecting a snoozed question", () => {
    const view = selectFocus({
      threads: [
        { ...shell("approval"), settledAt: now, hasPendingApprovals: true },
        { ...shell("settled"), settledAt: now, pinnedAt: now },
        {
          ...shell("later"),
          hasPendingUserInput: true,
          pendingUserInputAt: now,
          snoozedAt: now,
          snoozedUntil: "2026-12-15T00:00:00Z",
        },
      ],
      servers: [live()],
      now,
    });
    expect(view.shelves.blocked.rows.map((r) => r.thread.id)).toEqual(["approval"]);
    expect(view.shelves.now.rows).toEqual([]);
  });
  it("separates every live customer generation from personal slots and ignores closed or unauthorized evidence", () => {
    const notices = Array.from({ length: 7 }, (_, i) => item("issue" + i, "incident"));
    const source = board(a, notices);
    const incidents = source.incidents.map((v, i) => ({
      ...v,
      state: ["OPEN", "OWNED", "CONTAINED", "PROVED", "FIX_VERIFIED", "ESCALATED", "CLOSED"][i]!,
      threadId: notices[i]!.threadId,
      ...(i === 2 ? { hotpatch: { active: true, summary: "Moved traffic" } } : {}),
    }));
    const servers = [
      live({ ...source, incidents }),
      live({ ...board(b), incidents: incidents.map((i) => ({ ...i, evidenceRev: 0 })) }),
    ];
    const view = selectFocus({
      servers,
      threads: notices.map((n) => ({ ...shell(n.id), pinnedAt: now })),
      now,
    });
    expect(view.watch.map((i) => i.tone)).toEqual(["red", "amber", "amber", "green"]);
    expect(view.watch[0]?.thread?.environmentId).toBe(a);
    expect(selectCustomerWatchHistory(servers)).toHaveLength(7);
    expect(view.shelves.now.rows).toHaveLength(1);
    expect(view.shelves.blocked.rows).toEqual([]);
    expect(selectCustomerWatch([{ ...servers[0]!, status: "unauthorized" }])).toEqual([]);
  });
  it("keeps cleared alarms and non-escalated workflow requests out of the red strip", () => {
    const notice = { ...item("issue", "incident"), source: "workflows" as const };
    const source = board(a, [notice]);
    const incident = {
      ...source.incidents[0]!,
      needsDecision: true,
      verdict: "needs_human" as const,
      activeAlarms: 0,
      state: "ESCALATED",
    };
    const cleared = [live({ ...source, incidents: [incident] })];
    expect(selectCustomerWatch(cleared)).toEqual([]);
    expect(selectCustomerWatchHistory(cleared)[0]?.verdict).toBe("resolved");
    const open = [
      live({ ...source, incidents: [{ ...incident, activeAlarms: 1, state: "OPEN" }] }),
    ];
    expect(selectCustomerWatch(open)[0]?.tone).toBe("amber");
  });
  it("reports safe and escalated transitions once across refreshes and replicas, never from stale snapshots", () => {
    const changes = createWatchTransitionTracker();
    const source = board(a, [item("incident", "incident")]);
    const state = (value: string) =>
      live({ ...source, incidents: source.incidents.map((i) => ({ ...i, state: value })) });
    expect(changes([state("OWNED")])).toEqual([]);
    expect(changes([{ ...state("CONTAINED"), status: "stale" }])).toEqual([]);
    expect(changes([state("CONTAINED"), state("CONTAINED")]).map((i) => i.tone)).toEqual(["green"]);
    expect(changes([state("FIX_VERIFIED")])).toEqual([]);
    expect(changes([state("ESCALATED")]).map((i) => i.tone)).toEqual(["red"]);
    expect(changes([state("ESCALATED")])).toEqual([]);
    expect(createWatchTransitionTracker()([state("PROVED")])).toEqual([]);
  });
  it("joins a newer pager revision to the linked machine without replaying older transitions", () => {
    const incident = board(a, [item("incident", "incident")]).incidents[0]!;
    const chat = { environmentId: a, threadId: ThreadId.make("diagnosis") };
    const first = live({ ...board(a), incidents: [{ ...incident, ...chat }] });
    const fresh = live({
      ...board(b),
      incidents: [{ ...incident, state: "FIX_VERIFIED", evidenceRev: 2 }],
    });
    const changes = createWatchTransitionTracker();
    expect(changes([first])).toEqual([]);
    expect(changes([first, fresh])).toMatchObject([{ thread: chat, tone: "green" }]);
    expect(selectCustomerWatchHistory([fresh, first])).toMatchObject([
      { thread: chat, tone: "green", replicas: [b] },
    ]);
    expect(changes([first])).toEqual([]);
    expect(changes([first, fresh])).toEqual([]);
    expect(
      selectCustomerWatchHistory([{ ...first, status: "unauthorized" }, fresh])[0]?.thread,
    ).toBeNull();
    const ask = live({ ...board(b), incidents: [{ ...incident, needsDecision: true }] });
    expect(selectCustomerWatch([ask, first])[0]?.tone).toBe("red");
    expect(selectCustomerWatch([first, ask])[0]?.tone).toBe("red");
  });
  it("clears fires into recent history once, even when a replica still reports an escalation", () => {
    const initial = board(a, [item("incident", "incident")]).incidents[0]!;
    const fire = live({ ...board(), incidents: [{ ...initial, state: "ESCALATED" }] });
    const changes = createWatchTransitionTracker();
    expect(changes([fire])).toEqual([]);
    expect(changes([{ ...fire, status: "offline" }])).toEqual([]);
    const closed = { ...initial, state: "NOT_OURS", closedAt: now };
    const recent = live({ ...board(b), customerWatchHistory: [closed] });
    expect(changes([recent, fire])).toMatchObject([{ verdict: "false_alarm", tone: "green" }]);
    expect(selectCustomerWatch([fire, recent])).toEqual([]);
    expect(changes([fire])).toEqual([]);
    expect(changes([recent])).toEqual([]);
    expect(
      selectCustomerWatchHistory([
        live({ ...recent.board!, updatedAt: "2026-12-15T10:24:00.000Z" }),
      ]),
    ).toEqual([]);
  });
  it("labels routine errands without hiding urgent priorities", () => {
    expect(taskPriorityTag("p0", true)).toBe("p0");
    expect(taskPriorityTag("p1", true)).toBe("p1");
    expect(taskPriorityTag("p2", true)).toBe("errand");
    expect(taskPriorityTag("p3", false)).toBe("p3");
    expect(taskPriorityTag(undefined, undefined)).toBeUndefined();
  });
  it("orders scheduled waits by their absolute check time across time zones", () => {
    const threads = [shell("later"), shell("first")];
    const stages = threads.map(({ id }, i) => ({
      threadId: id,
      stage: "waiting" as const,
      runId: null,
      updatedAt: now,
      waitingOn: "Checks",
      checkAfter: i ? "2026-12-14T11:00:00Z" : "2026-12-14T08:00:00-08:00",
    }));
    const { shelves } = selectFocus({ servers: [live({ ...board(), stages })], threads, now });
    expect(shelves.working.rows.map((r) => r.thread.id)).toEqual(["first", "later"]);
    expect(shelves.working.rows[0]?.deadlineAt).toBe(stages[1]?.checkAfter);
  });
  it("keeps active errands in Working and requires evidence for review after completion", () => {
    const active = {
      ...shell("manual"),
      latestUserAuthoredMessageAt: now,
      runtime: sample.runtime,
    };
    const tagged = { ...active, source: { ...active.source, tags: ["errand"] } };
    const triaged = { ...active, id: ThreadId.make("triaged") };
    const servers = [
      live({
        ...board(),
        taskLinks: [
          {
            threadId: triaged.id,
            nodeId: "linked",
            mode: "ship",
            phase: null,
            priority: "P3",
            errand: true,
          },
        ],
      }),
    ];
    const threads = [tagged, triaged];
    const view = selectFocus({ servers, threads, now });
    expect(view.shelves.now.rows).toEqual([]);
    expect(view.shelves.working.rows.map((r) => r.thread.id)).toEqual(["manual", "triaged"]);
    expect(view.shelves.working.rows[1]).toMatchObject({ priority: "p3", errand: true });
    const completed = threads.map((t) => ({
      ...t,
      runtime: null,
      latestRun: {
        runId: RunId.make("done"),
        status: "completed" as const,
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        assistantMessageId: null,
      },
    }));
    expect(
      selectFocus({ servers, threads: completed, now }).shelves.review.rows.map((r) => r.thread.id),
    ).toEqual([]);
  });
  it("shares four slots across plans and reviews and promotes the next review on release", () => {
    const pins = [2, 4].map((activeSlot) => ({
      ...item("pin" + activeSlot, "decision"),
      source: "checkin" as const,
      lane: "now" as const,
      activeSlot,
    }));
    const reviews = Array.from({ length: 10 }, (_, i) => shell("review" + i));
    const threads = [
      { ...shell("chat"), pinnedAt: now },
      shell("start"),
      ...pins.map((p) => shell(p.id)),
      ...reviews,
      shell("approval"),
    ];
    const data: FactoryOpsStrip = {
      ...board(a, [item("approval", "needs_human")]),
      activeSlots: { items: pins, used: 2, cap: 4 },
      taskLinks: [
        {
          threadId: ThreadId.make("start"),
          nodeId: "lever",
          mode: "ship",
          phase: "idle",
          planReady: true,
          priority: "p0",
        },
        ...reviews.map((r, i) => ({
          threadId: r.id,
          nodeId: r.id,
          mode: "ship" as const,
          phase: "ready_for_review" as const,
          priority: i === 9 || i === 7 ? "P0" : i === 8 ? "p1" : "p2",
        })),
      ],
    };
    const view = selectFocus({ servers: [live(data)], threads, now });
    expect(view.shelves.blocked.rows.map((r) => r.thread.id)).toEqual(["approval"]);
    expect(view.shelves.now.rows.map((r) => r.slot)).toEqual([2, 4]);
    expect(view.shelves.review.rows.map((r) => [r.slot, r.thread.id])).toEqual([
      [1, "review7"],
      [3, "review9"],
    ]);
    expect(visibleFocusRows(view, "waiting", defaultFocusExpansion)).toEqual([]);
    const waiting = visibleFocusRows(view, "waiting", { ...defaultFocusExpansion, waiting: true });
    expect(waiting).toHaveLength(8);
    expect(waiting.every((row) => row.slot === undefined)).toBe(true);
    expect(waiting[0]?.thread.id).toBe("review8");
    const next = selectFocus({
      servers: [live({ ...data, shipping: [reviews[7]!.id] })],
      threads: threads.map((t) =>
        t.id === "review9" ? { ...t, snoozedUntil: "2026-12-15T00:00:00Z" } : t,
      ),
      now,
    });
    expect(next.shelves.working.rows.map((r) => r.thread.id)).toEqual(["review7"]);
    expect(next.shelves.now.rows.map((r) => r.thread.id)).toEqual(["start", "pin2", "pin4"]);
    expect(next.shelves.review.rows.map((r) => [r.thread.id, r.slot])).toEqual([["review8", 3]]);
  });
  it("ranks both lanes by queue order, priority, unlocks and lever before recency", () => {
    const tasks = [
      { id: "ordinary", priority: "p2", unlocksCount: 90 },
      { id: "recent", priority: "p0", unlocksCount: 0 },
      { id: "important", priority: "p1", unlocksCount: 30 },
      { id: "lever", priority: "p0", unlocksCount: 0 },
      { id: "plan", priority: "p0", unlocksCount: 8 },
      { id: "review", priority: "p0", unlocksCount: 5 },
    ];
    const data: FactoryOpsStrip = {
      ...board(),
      taskLinks: tasks.map(({ id, priority, unlocksCount }) => ({
        threadId: ThreadId.make(id),
        nodeId: id,
        mode: "ship",
        priority,
        unlocksCount,
        coreLever: id === "lever",
        phase: id === "review" ? "ready_for_review" : "idle",
        planReady: true,
      })),
    };
    const threads = tasks.map(({ id }, i) => ({
      ...shell(id),
      updatedAt: DateTime.formatIso(DateTime.makeUnsafe(Date.parse(now) - i * 60000)),
    }));
    const { shelves } = selectFocus({ servers: [live(data)], threads, now });
    expect(shelves.now.rows.map((row) => [row.slot, row.thread.id])).toEqual([
      [1, "plan"],
      [3, "lever"],
      [4, "recent"],
    ]);
    expect(shelves.review.rows.map((row) => [row.slot, row.thread.id])).toEqual([[2, "review"]]);
    const boosted = data.taskLinks!.map((link, i) =>
      i < 2 ? { ...link, queueTopAt: i === 0 ? now : "2026-12-14T09:00:00Z" } : link,
    );
    const next = selectFocus({ servers: [live({ ...data, taskLinks: boosted })], threads, now });
    expect(next.shelves.now.rows.map((row) => row.thread.id)).toEqual([
      "ordinary",
      "recent",
      "plan",
    ]);
    expect(next.shelves.review.rows[0]?.slot).toBe(4);
  });

  it("drains crammed plans and reviews before filling the next vacancy", () => {
    const pins = [1, 2, 3, 4].map((activeSlot) => ({
      ...item("pin" + activeSlot, "decision"),
      source: "checkin" as const,
      lane: "now" as const,
      activeSlot,
    }));
    const taskLinks: FactoryOpsStrip["taskLinks"] = ["extra", "review", "next", "later"].map(
      (id) => ({
        threadId: ThreadId.make(id),
        nodeId: id,
        mode: "ship",
        priority: id === "later" ? "p0" : "p3",
        phase: id === "review" ? "ready_for_review" : "idle",
        planReady: true,
        ...(id === "next" ? { queueTopAt: now } : { cram: id !== "later" }),
      }),
    );
    const data = { ...board(), activeSlots: { items: pins, used: 4, cap: 4 }, taskLinks };
    const inspect = (...done: string[]) => {
      const threads = [...pins, ...taskLinks].map(({ threadId }) => ({
        ...shell(threadId),
        settledAt: done.includes(threadId) ? now : null,
      }));
      const { shelves } = selectFocus({ servers: [live(data)], threads, now });
      const rows = [...shelves.now.rows, ...shelves.review.rows].toSorted(
        (a, b) => a.slot! - b.slot!,
      );
      expect(shelves.now.over).toBe(Math.max(0, rows.length - 4));
      return rows.map((row) => row.thread.id);
    };
    expect(inspect("review")).toEqual(["pin1", "pin2", "pin3", "pin4", "extra"]);
    expect(inspect("review", "pin4")).toEqual(["pin1", "pin2", "pin3", "extra"]);
    expect(inspect("review", "extra")).toEqual(["pin1", "pin2", "pin3", "pin4"]);
    expect(inspect()).toHaveLength(6);
    expect(inspect("pin4")).toHaveLength(5);
    expect(inspect("pin4", "pin3")).not.toContain("next");
    expect(inspect("pin4", "pin3", "pin2")).toEqual(["pin1", "review", "extra", "next"]);
  });
  it("keeps a pinned review in its numbered slot through Replan, including exhausted review budgets", () => {
    const request = {
      ...item("review", "review_budget"),
      options: item("choice", "incident").options,
    };
    const pin = { ...request, lane: "now" as const, source: "checkin" as const, activeSlot: 3 };
    const data = { ...board(), activeSlots: { items: [pin], used: 1, cap: 4 } };
    const threads = [
      shell("review"),
      ...Array.from({ length: 6 }, (_, i) => ({
        ...shell("other" + i),
        hasActionableProposedPlan: true,
      })),
    ];
    const before = selectFocus({ servers: [live({ ...data, needsYou: [request] })], threads, now });
    expect(before.shelves.blocked.rows).toEqual([]);
    expect(before.shelves.review.rows[2]).toMatchObject({ slot: 3, thread: { id: "review" } });
    const after = selectFocus({
      servers: [live({ ...data, planning: [request.threadId] })],
      threads: threads.map((thread) => ({ ...thread, hasActionableProposedPlan: true })),
      now,
    });
    expect(after.shelves.now.rows).toMatchObject([{ slot: 3, thread: { id: "review" } }]);
    expect(after.shelves.review.rows.map((r) => r.slot)).toEqual([1, 2, 4]);
    expect(after.shelves.waiting.rows).toHaveLength(3);
  });
  it("frees pinned slots on long turns and keeps explicit work off the attention shelves after completion", () => {
    const old = DateTime.formatIso(DateTime.makeUnsafe(Date.parse(now) - 25 * 60_000));
    const active = {
      ...shell("active"),
      runtime: sample.runtime,
      latestUserAuthoredMessageAt: old,
      pinnedAt: old,
    };
    const stage = (name: "waiting" | "working" | "shipping" | "review" | "plan") => ({
      threadId: ThreadId.make(name),
      stage: name,
      runId: null,
      updatedAt: now,
    });
    const packet = {
      ...stage("review"),
      verdict: "Ready to ship",
      whatChanged: "Rebuilt the cache",
      risk: "Cold starts",
    };
    const overview = {
      ...packet,
      goal: "Build cache",
      safeToClose: null,
      verifiedStatus: "Passed",
      sharpestRisk: packet.risk,
    };
    const stages = [
      stage("working"),
      { ...stage("waiting"), waitingOn: "CI checks" },
      stage("shipping"),
      stage("plan"),
      packet,
    ];
    const slots = [active, ...stages.slice(0, 3).map((s) => shell(s.threadId))].map((t, i) => ({
      ...item(t.id, "decision"),
      source: "checkin" as const,
      lane: "now" as const,
      activeSlot: i + 1,
    }));
    const servers = [
      live({
        ...board(),
        stages,
        activeSlots: { items: slots, used: 4, cap: 4 },
        taskLinks: stages.slice(0, 3).map((s) => ({
          threadId: s.threadId,
          nodeId: s.threadId,
          mode: "probe" as const,
          phase: "ready_for_review" as const,
        })),
        reviews: [overview],
      }),
    ];
    const plan = { ...active, id: ThreadId.make("plan"), latestUserAuthoredMessageAt: now };
    const threads = [
      active,
      plan,
      shell("working"),
      { ...shell("waiting"), hasActionableProposedPlan: true },
      shell("shipping"),
      shell("review"),
    ];
    const { shelves } = selectFocus({ servers, threads, now });
    expect(shelves.now.rows.map((r) => r.thread.id)).toEqual(["plan"]);
    expect(shelves.working.rows.map((r) => r.thread.id)).toEqual([
      "active",
      "working",
      "waiting",
      "shipping",
    ]);
    expect(focusRowLabel(shelves.working.rows[1]!)).toBe("Working");
    expect(focusRowLabel(shelves.working.rows[2]!)).toBe("Waiting · CI checks");
    const longPlan = {
      ...plan,
      latestRun: {
        runId: RunId.make("long-plan"),
        startedAt: old,
        requestedAt: old,
        completedAt: null,
        status: "running" as const,
        assistantMessageId: null,
      },
    };
    expect(
      selectFocus({ servers, threads: [longPlan], now }).shelves.working.rows[0]?.thread.id,
    ).toBe("plan");
    expect(shelves.review.rows.map((r) => r.overview)).toEqual([overview]);
    const later = selectFocus({
      servers,
      threads: [
        { ...plan, latestUserAuthoredMessageAt: old },
        { ...shell("working"), hasPendingApprovals: true },
      ],
      now,
    });
    expect(later.shelves.now.rows).toEqual([]);
    expect(later.shelves.blocked.rows[0]?.thread.id).toBe("working");
    expect(later.shelves.working.rows[0]?.thread.id).toBe("plan");
  });
  it("uses four priority slots and keeps quiet agents in collapsed Working", () => {
    const slots = Array.from({ length: 4 }, (_, i) => ({
      ...item("slot" + i, "decision"),
      source: "checkin" as const,
      lane: "now" as const,
      activeSlot: i + 1,
    }));
    const threads = [
      { ...shell("extra"), pinnedAt: now, runtime: sample.runtime },
      ...slots.map((s) => shell(s.id)),
      { ...shell("steering"), latestUserAuthoredMessageAt: now },
    ];
    const servers = [live({ ...board(), activeSlots: { items: slots, used: 4, cap: 4 } })];
    const view = selectFocus({ servers, threads, now });
    expect(view.shelves.now.rows.map((r) => r.thread.id)).toEqual(slots.map((s) => s.threadId));
    expect(view.shelves.working.rows.map((r) => r.thread.id)).toEqual(["extra"]);
    expect(visibleFocusRows(view, "working", defaultFocusExpansion)).toEqual([]);
    expect(
      selectFocus({ servers: [live()], threads, now }).shelves.now.rows.map((r) => r.thread.id),
    ).toEqual(["steering"]);
  });
  it("puts a fresh plan in Now ahead of an old brief and queues it when four slots are taken", () => {
    const task = shell("plan");
    const plan = {
      ...board(),
      planning: [task.id],
      taskLinks: [
        {
          threadId: task.id,
          nodeId: "1",
          mode: "probe" as const,
          phase: "ready_for_review" as const,
        },
      ],
    };
    const view = selectFocus({ servers: [live(plan)], threads: [task], now });
    expect(view.shelves.now.rows[0]?.thread.id).toBe(task.id);
    expect(view.shelves.review.rows).toEqual([]);
    const slots = Array.from({ length: 4 }, (_, i) => ({
      ...item("slot" + i, "decision"),
      source: "checkin" as const,
      lane: "now" as const,
      activeSlot: i + 1,
    }));
    const full = selectFocus({
      servers: [live({ ...plan, activeSlots: { items: slots, used: 4, cap: 4 } })],
      threads: [task, ...slots.map((s) => shell(s.id))],
      now,
    });
    expect(full.shelves.now.rows).toHaveLength(4);
    expect(full.shelves.working.rows[0]?.thread.id).toBe(task.id);
  });
  it("requires a current, substantive overview or an explicit review signal regardless of duration and author", () => {
    const finished = (id: string, seconds: number) => ({
      ...shell(id),
      latestRun: {
        runId: RunId.make(id),
        status: "completed" as const,
        requestedAt: now,
        startedAt: DateTime.formatIso(DateTime.makeUnsafe(Date.parse(now) - seconds * 1000)),
        completedAt: now,
        assistantMessageId: null,
      },
    });
    const probe = finished("probe", 45);
    const pending = shell("pending");
    const threads = [
      finished("fast", 119),
      finished("slow", 120),
      probe,
      pending,
      { ...finished("child", 1), source: { ...sample.source, createdBy: "agent" as const } },
      { ...finished("settled", 130), settledAt: now },
      { ...finished("snooze", 130), snoozedUntil: "2026-12-15T00:00:00Z" },
    ];
    const brief = {
      goal: "Release",
      whatChanged: "Built and verified the new release package.",
      verifiedStatus: "Green",
      sharpestRisk: "Nothing recorded",
      safeToClose: null,
      threadId: probe.id,
      runId: "probe",
    };
    const servers = [
      live({
        ...board(),
        reviews: [
          brief,
          { ...brief, threadId: ThreadId.make("fast"), runId: "old" },
          {
            ...brief,
            threadId: ThreadId.make("slow"),
            runId: "slow",
            whatChanged: "No change summary recorded.",
          },
          { ...brief, threadId: ThreadId.make("child"), runId: "child", whatChanged: "Copy that." },
        ],
        taskLinks: [
          { threadId: probe.id, nodeId: "1", mode: "probe", phase: null },
          { threadId: pending.id, nodeId: "2", mode: "ship", phase: "ready_for_review" },
        ],
      }),
    ];
    const view = selectFocus({ servers, threads, now });
    expect(view.shelves.review.rows.map((r) => r.thread.id)).toEqual(["probe", "pending"]);
    expect(view.shelves.review.rows[0]?.overview).toEqual(brief);
  });
  it("opens a direct child request in its real thread while respecting project and machine scope", () => {
    const child = shell("child");
    const servers = [live(board(a, [item("child", "needs_human")])), live(board(b))];
    const input = {
      servers,
      threads: [shell("parent")],
      allThreads: [child, shell("parent")],
      now,
    };
    const scope = new Set([a + ":" + child.projectId]);
    expect(
      selectFocus({ ...input, scopedProjectKeys: scope }).shelves.blocked.rows[0]?.thread,
    ).toBe(child);
    expect(selectFocus({ ...input, environmentId: b }).empty).toBe(true);
    expect(selectFocus({ ...input, scopedProjectKeys: new Set(["one:other"]) }).empty).toBe(true);
    expect(
      selectFocus({ ...input, allThreads: [{ ...child, archivedAt: now }] }).shelves.blocked.status,
    ).toBe("partial");
  });
  it("has no counts during loading, cached failure, 401 or partial data and never verifies a false empty", () => {
    const ready = board();
    expect(readFocusServer(a, AsyncResult.initial(), true)?.status).toBe("loading");
    expect(readFocusServer(a, AsyncResult.success(ready), false)?.status).toBe("stale");
    expect(readFocusServer(a, AsyncResult.success(board(b)), true)?.status).toBe("offline");
    const fail = (status: number) =>
      AsyncResult.failure<FactoryOpsStrip, FocusRequestError>(
        Cause.fail(new FocusRequestError({ status, message: "error" })),
      );
    expect(readFocusServer(a, fail(503), true)?.status).toBe("offline");
    expect(readFocusServer(a, fail(401), true)?.status).toBe("unauthorized");
    expect(readFocusServer(a, fail(404), true)).toBeNull();
    const stale = readFocusServer(
      a,
      AsyncResult.failure(Cause.fail("offline"), {
        previousSuccess: Option.some(AsyncResult.success(ready)),
      }),
      true,
    )!;
    expect(stale).toMatchObject({ board: ready, status: "stale" });
    for (const server of [
      stale,
      readFocusServer(a, fail(503), true)!,
      readFocusServer(a, fail(401), true)!,
    ]) {
      const view = selectFocus({ servers: [server], threads: [], now });
      expect(view.empty).toBe(false);
      expect(view.shelves.blocked.status).toEqual(server.status);
    }
    const partial = live({
      ...ready,
      sources: { ...ready.sources, pager: { status: "offline", asOf: null } },
    });
    const view = selectFocus({ servers: [partial], threads: [], now });
    expect(view.empty).toBe(false);
    expect(view.shelves.blocked.status).toBe("partial");
    expect(view.shelves.now.status).toBe("live");
    expect(selectFocus({ servers: [live()], threads: [], now }).empty).toBe(true);
  });
  it("never surfaces stale or read-only decisions as human blockers", () => {
    const stale = {
      ...item("old", "decision"),
      source: "workflows" as const,
      staleEvidence: true as const,
    };
    const current = { ...item("new", "decision"), source: "workflows" as const };
    const servers = [live(board(a, [stale, current]))];
    const { shelves } = selectFocus({ servers, threads: [shell("old"), shell("new")], now });
    expect(shelves.blocked.status).toBe("partial");
    expect(shelves.blocked.rows).toEqual([]);
    expect(shelves.working.rows).toEqual([]);
    expect(pendingDecisions(servers, a, stale.threadId)[0]?.fresh).toBe(false);
    expect(pendingDecisions(servers, a, current.threadId)[0]?.fresh).toBe(true);
  });
  it("uses four natural slots independent of the source cap and labels absolute Pacific times", () => {
    const slots = ["a", "b", "c", "waiting"].map((id) => ({
      id,
      threadId: ThreadId.make(id),
      title: id,
      environmentId: a,
      source: "checkin" as const,
      deadlineAt: null,
      lane: id === "waiting" ? ("waiting" as const) : ("now" as const),
    }));
    const threads = slots.map((i) => shell(i.id));
    const servers = [live({ ...board(), activeSlots: { used: 3, cap: 2, items: slots } })];
    const { shelves } = selectFocus({ servers, threads, now });
    expect(shelves.now.over).toBe(0);
    expect(shelves.working.rows[0]?.thread.id).toBe("waiting");
    expect(selectFocus({ servers, threads: threads.slice(0, 2), now }).shelves.now.over).toBe(0);
    expect(focusCountdown("2026-12-14T13:23:00.000Z", now)).toMatchObject({
      text: "in 3h",
      title: expect.stringContaining("5:23 AM PT"),
    });
    expect(focusCountdown("2026-12-14T10:11:00.000Z", now)?.text).toBe("12m late");
  });
  it("never repeats an interrupt for a refresh, changed wording, or reconnect", () => {
    const tracker = createFocusInterruptTracker();
    const ask = item("agent", "needs_human");
    const next = live(board(a, [ask, item("late", "deadline")]));
    expect(tracker([live()])).toEqual([]);
    expect(tracker([next])).toEqual([ask]);
    expect(tracker([{ ...next, status: "offline", board: null }])).toEqual([]);
    expect(tracker([live(board(a, [{ ...ask, revision: "2" }]))])).toEqual([]);
    expect(tracker([live(board(a, [ask, item("new", "incident")]))]).map((v) => v.id)).toEqual([]);
  });
});
