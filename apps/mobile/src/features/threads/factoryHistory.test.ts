import type { FocusLineupHistoryRow } from "@t3tools/client-runtime/state/focus";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  factoryLogChatNote,
  factoryLogDestination,
  filterLineupHistory,
  HISTORY_FILTER_THRESHOLD,
  lineupHistoryDestination,
} from "./factoryHistory";

const factory = EnvironmentId.make("factory");
const laptop = EnvironmentId.make("laptop");
const threadId = ThreadId.make("thread-1");
const AT = "2026-06-02T00:00:00.000Z";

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
  });

  it("names the chat only when the search matched its title alone", () => {
    const node = { title: "Fix login", threadTitle: "Auth cleanup" };
    expect(factoryLogChatNote(node, " AUTH ")).toBe("Auth cleanup");
    expect(factoryLogChatNote(node, "")).toBeUndefined();
    expect(factoryLogChatNote(node, "login")).toBeUndefined();
    expect(factoryLogChatNote({ title: "Fix login", threadTitle: "Fix login" }, "fix")).toBe(
      undefined,
    );
  });
});
