import { describe, expect, it } from "vite-plus/test";
import {
  matchesFactoryTaskQuery,
  rankFactoryClusters,
  rankFactoryTasks,
  rankLineupHistory,
  rankTaskPickerItems,
  scoreFactoryTask,
  splitFactoryTaskSearchResults,
} from "./factorySearch.ts";
import { foldSearchQuery, type SearchRange } from "./paletteSearch.ts";

const timestamp = "2026-09-30T00:00:00.000Z";
const now = Date.parse(timestamp);
const task = {
  id: "sample-abcdef12",
  title: "Refresh café’s Webhook",
  landmark: "  retryQueue_health-check  ",
  project: "Checkout",
  description: "Record payment notifications",
};
const highlights = (text: string, ranges: ReadonlyArray<SearchRange>) =>
  ranges.map(({ start, end }) => text.slice(start, end));

describe("Factory search", () => {
  it("allows reordered words across fields, optional filler and mixed word boundaries", () => {
    const name = task.landmark.trim();
    for (const query of [
      "queue health check",
      "check the health of queue",
      "retry checkout payment",
    ]) {
      const result = scoreFactoryTask(foldSearchQuery(query), task, now)!;
      expect(result.strong || query.includes("checkout")).toBe(true);
      expect(highlights(name, result.ranges)).toEqual(
        query.includes("retry") ? ["retry"] : ["Queue", "health", "check"],
      );
    }
    for (const query of ["checkout webhook", "webhook in checkout", "payment webhook", "cafe's"]) {
      expect(matchesFactoryTaskQuery(task, query)).toBe(true);
    }
    const hint = rankTaskPickerItems([task], "cafe's", now)[0]!.hint!;
    expect(hint.field).toBe("title");
    expect(highlights(hint.text, hint.ranges)).toEqual(["café’s"]);
  });

  it("requires a quoted phrase in order in one field", () => {
    const rows = [
      { id: "one", title: "Fix sidebar" },
      { id: "two", title: "Sidebar fix" },
      { id: "three", title: "Fix", description: "sidebar" },
      { id: "four", title: "Focus", acceptance: "Fix sidebar clipping" },
    ];
    expect(rankFactoryTasks(rows, "fix sidebar", now)).toHaveLength(4);
    for (const q of ['"fix sidebar"', "“fix sidebar”"]) {
      const ranked = rankFactoryTasks(rows, q, now);
      expect(ranked.map(({ item }) => item.id)).toEqual(["one", "four"]);
      expect(ranked[1]!.match.explain?.()?.ranges).toEqual([{ start: 0, end: 11 }]);
    }
  });

  it("tries a typo only without a strong result, including in hidden fields", () => {
    const near = { id: "near", title: "Calendar" };
    const exact = { id: "exact", title: "Calender" };
    expect(rankFactoryTasks([near], "calender", now)[0]?.match.strong).toBe(false);
    expect(rankFactoryTasks([near, exact], "calender", now).map(({ item }) => item)).toEqual([
      exact,
    ]);
    expect(matchesFactoryTaskQuery(near, "calender")).toBe(true);
    const result = rankTaskPickerItems([task], "webhoko", now)[0]!.hint!;
    expect(highlights(result.text, result.ranges)).toEqual(["Webhook"]);
    expect(rankFactoryTasks([near], '"calender"', now)).toEqual([]);
  });

  it("finds numeric references, task substrings, commit prefixes and incident keys", () => {
    const row = {
      ...task,
      title: "Resume #123",
      description: "See PR 234",
      reportSummary: "Pull 345",
      mergedSha: "12ab45cd7890",
      incidentKey: "outage-hot-path",
      origin: { prUrl: "https://example.invalid/repo/pull/456", incidentKey: "network-loss" },
      threadId: "thread-sample",
      deliveryIntentId: "intent-green",
    };
    for (const number of [123, 234, 345, 456]) {
      for (const query of [`pr ${number}`, `pull ${number}`, `#${number}`])
        expect(rankFactoryTasks([row], query, now), query).toHaveLength(1);
    }
    for (const query of [
      "sample-abc",
      "bcde",
      "12ab45c",
      "hot-path",
      "network-loss",
      "thread-sample",
      "intent-green",
    ])
      expect(matchesFactoryTaskQuery(row, query), query).toBe(true);
    expect(matchesFactoryTaskQuery(row, "#457")).toBe(false);
    expect(matchesFactoryTaskQuery(row, "12ab45")).toBe(false);
    expect(matchesFactoryTaskQuery(row, "12ab45d")).toBe(false);
  });

  it("explains rich text and human labels, including a match split over hidden fields", () => {
    const row = {
      ...task,
      lane: "repair",
      state: "waiting_human",
      autonomy: "auto",
      priority: "p0",
      kind: "incident",
      owner: "operator",
      turns: [{ role: "review", brief: "Reconcile invoices", turnSeq: 2 }],
      humanQuestion: "Proceed today?",
      humanRecommended: "Postpone",
      gate: { question: "Approve rollout?" },
      threadTitle: "Discussions",
      acceptance: "No duplicates",
      reportSummary: "Recovered",
      contextPacket: "Guidelines",
      sleepReason: "Cooldown",
      inactiveReason: "Paused",
      starterPrompt: "Bootstrap",
    };
    for (const [query, label] of [
      ["repair", "Lane"],
      ["needs you", "State"],
      ["autonomous", "Autonomy"],
      ["p0", "Priority"],
      ["incident", "Kind"],
      ["operator", "Owner"],
      ["reconcile", "Turn #2"],
      ["review", "Turn #2"],
      ["proceed", "Question"],
      ["postpone", "Recommendation"],
      ["approve", "Question"],
      ["discussions", "Chat"],
      ["duplicates", "Acceptance"],
      ["recovered", "Report"],
      ["guidelines", "Context"],
      ["cooldown", "Sleep reason"],
      ["paused", "Inactive reason"],
      ["bootstrap", "Starter prompt"],
      ["checkout", "Cluster"],
      ["payment", "Brief"],
    ] as const) {
      const hint = rankTaskPickerItems([row], query, now)[0]?.hint;
      expect(hint?.label, query).toBe(label);
      expect(hint?.ranges.length).toBeGreaterThan(0);
    }
    expect(rankTaskPickerItems([row], "checkout reconcile", now)[0]?.hint).toBeDefined();
    expect(
      matchesFactoryTaskQuery({ ...row, state: "waiting_release" }, "waiting on release"),
    ).toBe(true);
    expect(matchesFactoryTaskQuery({ ...row, doneOutcome: "merged" }, "shipped")).toBe(true);
    expect(matchesFactoryTaskQuery({ ...row, triageState: "parked" }, "parked")).toBe(true);
    expect(
      matchesFactoryTaskQuery(
        { id: "snapshot", title: "Import", brief: "Detailed design" },
        "design",
      ),
    ).toBe(true);
  });

  it("highlights within a trimmed, whitespace-collapsed snippet", () => {
    const description = "Preface ".repeat(40) + "**Restore**   \n `café` " + "suffix ".repeat(40);
    const hint = rankTaskPickerItems(
      [{ id: "example", title: "Tools", description }],
      "restore cafe",
      now,
    )[0]!.hint!;
    expect(hint.text.length).toBeLessThanOrEqual(162);
    expect(hint.text).toMatch(/^….*Restore café.*…$/);
    expect(highlights(hint.text, hint.ranges)).toEqual(["Restore", "café"]);
  });

  it("keeps exact completed titles ahead of newer incidental hits and breaks ties by activity", () => {
    const old = { id: "old", title: "Publish", state: "done", doneAt: "2025-01-01" };
    const recent = { id: "recent", title: "Publish", updatedAt: timestamp };
    const body = { ...recent, id: "body", title: "Cleanup", description: "Publish" };
    expect(
      rankFactoryTasks([body, old, recent], "publish", now).map(({ item }) => item.id),
    ).toEqual(["recent", "old", "body"]);
  });

  it("lists each direct match once and ranks content by quality, hits, source and age", () => {
    const message = { source: "assistant", snippet: "Find storage", quality: 1 } as const;
    const rows = ["title", "body", "user", "note", "answer", "many", "weak", "older", "other"].map(
      (id) => ({
        id,
        title: id === "title" ? "Storage" : id,
        description: id === "body" ? "Cold storage" : "",
      }),
    );
    const { directMatches, contentMatches } = splitFactoryTaskSearchResults(
      rows,
      "storage",
      {
        title: message,
        body: message,
        user: { ...message, source: "user" },
        note: { ...message, source: "ledger", label: "Decision" },
        answer: { ...message, messageCreatedAt: timestamp },
        many: { ...message, hits: 8 },
        weak: { ...message, quality: 0.3, hits: 30 },
        older: message,
      },
      now,
    );
    expect(directMatches.map(({ item }) => item.id)).toEqual(["title", "body"]);
    expect(directMatches[0]?.hint).toBeUndefined();
    expect(directMatches[1]?.hint?.field).toBe("description");
    expect(contentMatches.map(({ item }) => item.id)).toEqual([
      "many",
      "user",
      "note",
      "answer",
      "older",
      "weak",
    ]);
    expect(contentMatches[2]?.hint.label).toBe("Decision");
    expect(contentMatches[0]?.hint.ranges).toEqual([{ start: 5, end: 12 }]);
  });

  it("keeps picker identities and returns display ranges for history and clusters", () => {
    const row = {
      nodeId: "past-item",
      title: "Build",
      landmark: "Local backups",
      threadId: "session",
      project: "Archive",
      lane: "hardening",
      state: "done",
      doneOutcome: "merged",
      priority: "p1",
      starterPrompt: "Compress files",
    };
    expect(rankLineupHistory([row], "backups", now)[0]?.ranges).toEqual([{ start: 6, end: 13 }]);
    expect(
      rankLineupHistory([row], "archive hardening merged p1 done session past-item", now)[0]?.item,
    ).toBe(row);
    expect(rankLineupHistory([row], "compress", now)[0]?.hint?.field).toBe("starterPrompt");
    const clusters = [{ name: "ColdStorage" }, { name: "Warm storage" }];
    expect(rankFactoryClusters(clusters, "storage cold")[0]?.item).toBe(clusters[0]);
    expect(rankFactoryClusters(clusters, "stroage")[0]?.ranges.length).toBeGreaterThan(0);
    expect(rankFactoryClusters(clusters, "").map(({ item }) => item)).toEqual(clusters);
    expect(rankTaskPickerItems([task], "", now)[0]?.item).toBe(task);
  });
});
