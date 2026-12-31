import type { FocusLineupHistoryRow } from "@t3tools/client-runtime/state/focus";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryGraphNode,
  type FactoryTaskSearchMatch,
  type FactoryTurn,
} from "@t3tools/contracts/factory";
import { splitSearchText } from "@t3tools/shared/paletteSearch";
import { describe, expect, it } from "vite-plus/test";

import {
  factoryLogDestination,
  factoryLogSearchHint,
  factorySearchExcerpt,
  filterLineupHistory,
  HISTORY_FILTER_THRESHOLD,
  lineupHistoryDestination,
  searchLineupHistory,
} from "./factoryHistory";

const factory = EnvironmentId.make("factory");
const laptop = EnvironmentId.make("laptop");
const threadId = ThreadId.make("thread-1");
const AT = "2026-06-02T00:00:00.000Z";
const NOW = Date.parse(AT);
/** The words a search set apart in a line of text. */
const marked = (text: string, ranges: Parameters<typeof splitSearchText>[1]) =>
  splitSearchText(text, ranges)
    .filter((part) => part.highlighted)
    .map((part) => part.text);

const row = (nodeId: string, overrides: Partial<FocusLineupHistoryRow> = {}) =>
  ({
    nodeId,
    title: `Task ${nodeId}`,
    state: "ready",
    factoryEnvironmentId: factory,
    firstAddedAt: AT,
    lastAddedAt: AT,
    lastRemovedAt: AT,
    lastReason: "removed",
    lastActivityAt: AT,
    updatedAt: AT,
    revision: 1,
    ...overrides,
  }) satisfies FocusLineupHistoryRow;

describe("filterLineupHistory", () => {
  const short = Array.from({ length: HISTORY_FILTER_THRESHOLD }, (_, index) => row(`${index}`));
  const long = [...short, row("flaky", { title: "Fix the flaky test", landmark: "Flaky suite" })];

  it("lists a short history whole, whatever was typed before it shrank", () => {
    expect(filterLineupHistory(short, "nothing matches this")).toBe(short);
  });

  it("matches a longer history on title or landmark, ignoring case and outer spaces", () => {
    expect(filterLineupHistory(long, "")).toBe(long);
    expect(filterLineupHistory(long, "  FLAKY TEST ").map((entry) => entry.nodeId)).toEqual([
      "flaky",
    ]);
    expect(filterLineupHistory(long, "suite").map((entry) => entry.nodeId)).toEqual(["flaky"]);
    expect(filterLineupHistory(long, "no such task")).toEqual([]);
  });
});

describe("searchLineupHistory", () => {
  const filler = Array.from({ length: HISTORY_FILTER_THRESHOLD }, (_, index) => row(`${index}`));
  const rows = [
    ...filler,
    row("cache", {
      title: "Warm the build cache",
      landmark: "Cache warmup",
      project: "Runner speed",
      lane: "repair",
      state: "waiting_human",
      starterPrompt: "Measure the cold start before changing the snapshot loader.",
    }),
    row("flaky", { title: "Fix the flaky login test", state: "done", doneOutcome: "merged" }),
  ];
  const ids = (query: string) => searchLineupHistory(rows, query, NOW).map(({ row }) => row.nodeId);

  it("lists everything unranked until there is a query and a history long enough to search", () => {
    expect(ids("")).toEqual(rows.map((entry) => entry.nodeId));
    expect(searchLineupHistory(filler, "nothing matches this", NOW)).toHaveLength(filler.length);
  });

  it("finds several words in any order, and forgives a typo", () => {
    expect(ids("test flaky")).toEqual(["flaky"]);
    expect(ids("login fix")).toEqual(["flaky"]);
    expect(ids("flakey login")).toEqual(["flaky"]);
    expect(ids("cahce warmup")).toEqual(["cache"]);
  });

  it("marks the matched words of the title", () => {
    const [hit] = searchLineupHistory(rows, "cache warm", NOW);
    expect(hit?.row.nodeId).toBe("cache");
    expect(marked("Cache warmup", hit!.ranges).join(" ").toLowerCase()).toContain("cache");
    expect(hit?.hint).toBeUndefined();
  });

  it("searches the fields a row does not show, and says which one matched", () => {
    expect(ids("snapshot loader")).toEqual(["cache"]);
    const [prompt] = searchLineupHistory(rows, "snapshot loader", NOW);
    expect(prompt?.ranges).toEqual([]);
    expect(prompt?.hint).toMatchObject({ source: "field", field: "starterPrompt" });
    expect(marked(prompt!.hint!.text, prompt!.hint!.ranges)).toEqual(["snapshot", "loader"]);

    expect(searchLineupHistory(rows, "runner speed", NOW)[0]?.hint).toMatchObject({
      label: "Cluster",
      text: "Runner speed",
    });
    expect(ids("repair")).toEqual(["cache"]);
    expect(ids("needs you")).toEqual(["cache"]);
    expect(ids("merged")).toEqual(["flaky"]);
    expect(ids("cache")[0]).toBe("cache");
  });
});

const node = (id: string, overrides: Partial<FactoryGraphNode> = {}) =>
  ({
    id,
    title: `Log ${id}`,
    status: "running",
    state: "running",
    triageState: "placed",
    description: "",
    threadId: null,
    environmentId: null,
    doneAt: null,
    updatedAt: AT,
    ...overrides,
  }) as unknown as FactoryGraphNode;

describe("factory search excerpts", () => {
  const hint = { field: "user", label: "You", text: "retry the upload", ranges: [] };
  const match = (source: FactoryTaskSearchMatch["source"], label?: string) =>
    ({ source, snippet: hint.text, ...(label ? { label } : {}) }) satisfies FactoryTaskSearchMatch;

  it("names who said a chat hit, and the kind of a ledger entry", () => {
    expect(factorySearchExcerpt(undefined)).toBeUndefined();
    expect(factorySearchExcerpt(hint, match("user", "You"))).toMatchObject({
      source: "user",
      label: "You",
    });
    expect(
      factorySearchExcerpt({ ...hint, field: "assistant" }, match("assistant", "Assistant")),
    ).toMatchObject({ source: "assistant", label: "Agent" });
    expect(
      factorySearchExcerpt({ ...hint, field: "ledger" }, match("ledger", "Constraint")),
    ).toMatchObject({ source: "ledger", label: "Constraint" });
    expect(factorySearchExcerpt({ ...hint, field: "ledger" }, match("ledger"))).toMatchObject({
      source: "ledger",
      label: "Decision",
    });
  });

  it("keeps a field's own label, even beside a chat hit on the same task", () => {
    const brief = { field: "description", label: "Brief", text: "Retry the upload", ranges: [] };
    expect(factorySearchExcerpt(brief)).toEqual({ ...brief, source: "field" });
    expect(factorySearchExcerpt(brief, match("user"))).toEqual({ ...brief, source: "field" });
  });
});

describe("factoryLogSearchHint", () => {
  it("marks a title match and adds no excerpt", () => {
    const match = factoryLogSearchHint(
      node("a", { title: "Fix flaky upload" }),
      "flaky",
      undefined,
      NOW,
    );
    expect(marked("Fix flaky upload", match.ranges)).toEqual(["flaky"]);
    expect(match.hint).toBeUndefined();
    expect(factoryLogSearchHint(node("a"), "  ", undefined, NOW)).toEqual({
      ranges: [],
      hint: undefined,
    });
  });

  it("quotes the brief when the match is there", () => {
    const match = factoryLogSearchHint(
      node("a", { description: "Retry the **upload** when the socket resets." }),
      "socket resets",
      undefined,
      NOW,
    );
    expect(match.ranges).toEqual([]);
    expect(match.hint).toMatchObject({ source: "field", label: "Brief" });
    expect(marked(match.hint!.text, match.hint!.ranges)).toEqual(["socket", "resets"]);
  });

  it("names the chat when the search matched its title alone", () => {
    const task = node("a", { title: "Fix login", threadTitle: "Auth cleanup" });
    expect(factoryLogSearchHint(task, " AUTH ", undefined, NOW).hint).toMatchObject({
      label: "Chat",
      text: "Auth cleanup",
    });
    expect(factoryLogSearchHint(task, "login", undefined, NOW).hint).toBeUndefined();
  });

  it("quotes the chat message or ledger entry the server found", () => {
    const said = (source: FactoryTaskSearchMatch["source"], label: string) =>
      factoryLogSearchHint(
        node("a"),
        "quota",
        { source, label, snippet: "raise the quota before the rerun", threadId },
        NOW,
      ).hint;
    expect(said("user", "You")).toMatchObject({ source: "user", label: "You" });
    expect(said("assistant", "Assistant")).toMatchObject({ source: "assistant", label: "Agent" });
    const decision = said("ledger", "Decision");
    expect(decision).toMatchObject({ source: "ledger", label: "Decision" });
    expect(marked(decision!.text, decision!.ranges)).toEqual(["quota"]);
  });

  it("shows the field the server matched on a row this client holds only in summary", () => {
    expect(
      factoryLogSearchHint(
        node("a"),
        "rollback",
        {
          source: "field",
          field: "acceptance",
          label: "Acceptance",
          snippet: "A rollback is one command.",
        },
        NOW,
      ).hint,
    ).toMatchObject({ source: "field", label: "Acceptance", text: "A rollback is one command." });
  });
});

describe("history row destinations", () => {
  it("opens a lineup task's chat where it lives, and its Factory page when it has none", () => {
    expect(lineupHistoryDestination(row("a", { threadId, environmentId: laptop }), null)).toEqual({
      kind: "thread",
      environmentId: laptop,
      threadId,
    });
    expect(lineupHistoryDestination(row("a", { threadId }), laptop)).toEqual({
      kind: "thread",
      environmentId: laptop,
      threadId,
    });
    const inFactory = { kind: "task", environmentId: factory, nodeId: "a" };
    expect(lineupHistoryDestination(row("a"), laptop)).toEqual(inFactory);
    // A chat this client cannot place is not opened on a guess.
    expect(lineupHistoryDestination(row("a", { threadId }), null)).toEqual(inFactory);
  });

  it("opens a log row's chat on its own machine, else on the Factory's", () => {
    const node = { id: "n", threadId, environmentId: laptop };
    expect(factoryLogDestination(node, factory)).toEqual({
      kind: "thread",
      environmentId: laptop,
      threadId,
    });
    expect(factoryLogDestination({ ...node, environmentId: null }, factory)).toEqual({
      kind: "thread",
      environmentId: factory,
      threadId,
    });
    expect(factoryLogDestination({ ...node, threadId: null }, factory)).toEqual({
      kind: "task",
      environmentId: factory,
      nodeId: "n",
    });
    // The linked chat was the review of the work, so the row leads to the work.
    const turn = (turnSeq: number, role: "execute" | "review", chat: ThreadId) =>
      ({ id: `${turnSeq}`, turnSeq, role, threadId: chat, environmentId: laptop }) as FactoryTurn;
    const work = ThreadId.make("thread-work");
    const turns = [turn(1, "execute", work), turn(2, "review", threadId)];
    expect(factoryLogDestination({ ...node, turns }, factory)).toEqual({
      kind: "thread",
      environmentId: laptop,
      threadId: work,
    });
  });

  it("opens the chat a search matched, on the machine that holds it", () => {
    const matched = ThreadId.make("thread-earlier-turn");
    const task = { id: "n", threadId, environmentId: laptop };
    expect(factoryLogDestination(task, factory, { threadId: matched })).toEqual({
      kind: "thread",
      environmentId: factory,
      threadId: matched,
    });
    expect(
      factoryLogDestination({ ...task, threadId: null }, factory, {
        threadId: matched,
        environmentId: laptop,
      }),
    ).toEqual({ kind: "thread", environmentId: laptop, threadId: matched });
    // A field match names no chat, so the row goes where it always did.
    expect(factoryLogDestination(task, factory, {})).toEqual({
      kind: "thread",
      environmentId: laptop,
      threadId,
    });
  });
});
