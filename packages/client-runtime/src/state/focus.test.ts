import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type FactoryOpsStrip,
  type FocusItem,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import { previewThreads } from "../threadRowPreviewThreads.ts";
import { readFocusServer, FocusRequestError } from "./factory.ts";
import {
  selectFocus,
  supportsFocus,
  focusCountdown,
  createFocusInterruptTracker,
  pendingDecisions,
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
    options: [],
    recommendation: "Review",
    consequenceOfDelay: "",
    incidentId: null,
    deadlineAt: null,
  };
}
const fresh = { status: "fresh", asOf: now } as const;
function board(environmentId = a, needsYou: readonly FocusItem[] = []): FactoryOpsStrip {
  return {
    environmentId,
    needsYou,
    updatedAt: now,
    incidents: [],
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
  it("keeps a combined view and falls back to All when filtering to an older server", () => {
    expect(supportsFocus([])).toBe(false);
    expect(supportsFocus([live(), live(board(b))])).toBe(true);
    expect(supportsFocus([live()], b)).toBe(false);
    expect(supportsFocus([live()], a)).toBe(true);
  });
  it("merges machines, preserving scoped identities, priority and one row per thread", () => {
    const requests = [
      item("choice", "decision"),
      item("agent", "needs_human"),
      item("old", "deadline"),
      item("shared", "incident"),
    ];
    const threads = [
      shell("choice"),
      shell("shared", b),
      { ...shell("input"), hasPendingUserInput: true },
      shell("old"),
      shell("agent"),
      { ...shell("shared"), hasPendingApprovals: true },
    ];
    const servers = [live(board(a, requests)), live(board(b, [item("shared", "needs_human", b)]))];
    const view = selectFocus({ threads, servers, now });
    expect(view.shelves.needs.rows.map((r) => r.thread.environmentId + ":" + r.thread.id)).toEqual([
      "one:shared",
      "one:old",
      "two:shared",
      "one:agent",
      "one:input",
      "one:choice",
    ]);
    expect(pendingDecisions(servers, b, ThreadId.make("shared"))[0]?.item.kind).toBe("needs_human");
    expect(
      selectFocus({ servers, threads: [], allThreads: threads, scopedProjectKeys: new Set(), now })
        .empty,
    ).toBe(true);
    expect(selectFocus({ servers, threads: [], now }).shelves.needs.status).toBe("partial");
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
    expect(selectFocus({ ...input, scopedProjectKeys: scope }).shelves.needs.rows[0]?.thread).toBe(
      child,
    );
    expect(selectFocus({ ...input, environmentId: b }).empty).toBe(true);
    expect(selectFocus({ ...input, scopedProjectKeys: new Set(["one:other"]) }).empty).toBe(true);
    expect(
      selectFocus({ ...input, allThreads: [{ ...child, archivedAt: now }] }).shelves.needs.status,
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
      expect(view.shelves.needs.status).toEqual(server.status);
    }
    const partial = live({
      ...ready,
      sources: { ...ready.sources, pager: { status: "offline", asOf: null } },
    });
    const view = selectFocus({ servers: [partial], threads: [], now });
    expect(view.empty).toBe(false);
    expect(view.shelves.needs.status).toBe("partial");
    expect(view.shelves.now.status).toBe("live");
    expect(selectFocus({ servers: [live()], threads: [], now }).empty).toBe(true);
  });
  it("recedes only decisions whose incident evidence has expired", () => {
    const stale = {
      ...item("old", "decision"),
      source: "workflows" as const,
      staleEvidence: true as const,
    };
    const current = { ...item("new", "decision"), source: "workflows" as const };
    const servers = [live(board(a, [stale, current]))];
    const { shelves } = selectFocus({ servers, threads: [shell("old"), shell("new")], now });
    expect(shelves.needs.status).toBe("partial");
    expect(shelves.needs.rows.map((r) => r.receded)).toEqual([true, false]);
    expect(pendingDecisions(servers, a, stale.threadId)[0]?.fresh).toBe(false);
    expect(pendingDecisions(servers, a, current.threadId)[0]?.fresh).toBe(true);
  });
  it("counts only over capacity, joins waiting rows and labels absolute Pacific times", () => {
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
    expect(shelves.now.over).toBe(1);
    expect(shelves.waiting.rows[0]?.thread.id).toBe("waiting");
    expect(
      selectFocus({ servers, threads: threads.slice(0, 2), allThreads: threads, now }).shelves.now
        .over,
    ).toBe(0);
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
    expect(tracker([live(board(a, [ask, item("new", "incident")]))]).map((v) => v.id)).toEqual([
      "new",
    ]);
  });
});
