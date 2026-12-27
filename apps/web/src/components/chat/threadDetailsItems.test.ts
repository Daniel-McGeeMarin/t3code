import { describe, expect, it } from "vite-plus/test";

import {
  isDefaultThreadDetailsOrder,
  isDefaultThreadDetailsVisibility,
  moveThreadDetailsBlock,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  setThreadDetailsItem,
  THREAD_DETAILS_BLOCKS,
  THREAD_DETAILS_ITEMS,
} from "./threadDetailsItems";

const DEFAULT_ORDER = [
  "environment",
  "servers",
  "automations",
  "relationships",
  "tasks",
  "usage",
  "context",
  "machineLoad",
];

describe("thread details items", () => {
  it("offers the environment and no workspace or git items", () => {
    expect(THREAD_DETAILS_ITEMS.map((item) => item.id)).toEqual([
      "environment",
      "servers",
      "automations",
      "lineage",
      "sideChats",
      "tasks",
      "usage",
      "context",
      "machineLoad",
    ]);
    expect(THREAD_DETAILS_BLOCKS.map((block) => block.id)).toEqual(DEFAULT_ORDER);
  });

  it.each([
    { legacy: true, items: { usage: false }, usage: false, context: true },
    { legacy: false, items: { usage: true, retired: false }, usage: true, context: false },
  ])("resolves Usage and Context from overrides and the retired Labs flag: %o", (row) => {
    const visibility = resolveThreadDetailsVisibility({
      threadDetailsItems: row.items,
      threadDetailsUsageEnabled: row.legacy,
    });
    expect(visibility.usage).toBe(row.usage);
    expect(visibility.context).toBe(row.context);
    expect(visibility.servers).toBe(true);
  });

  it("ignores saved choices for the removed workspace and git items", () => {
    const settings = {
      threadDetailsItems: {
        workspace: false,
        openIn: false,
        scripts: false,
        branch: false,
        gitActions: true,
        repositories: false,
        changes: false,
      },
      threadDetailsUsageEnabled: false,
    };
    const visibility = resolveThreadDetailsVisibility(settings);
    expect(Object.keys(visibility)).toEqual(THREAD_DETAILS_ITEMS.map((item) => item.id));
    expect(isDefaultThreadDetailsVisibility(visibility)).toBe(true);

    const order = resolveThreadDetailsOrder({
      threadDetailsOrder: ["workspace", "openIn", "scripts", "branch", "git", "repositories"],
    });
    expect(isDefaultThreadDetailsOrder(order)).toBe(true);
  });

  it("stores a choice only while it differs from the default", () => {
    const environment = THREAD_DETAILS_ITEMS.find((item) => item.id === "environment")!;
    const settings = { threadDetailsItems: {}, threadDetailsUsageEnabled: false };
    const hidden = setThreadDetailsItem(settings, environment, false);
    expect(hidden).toEqual({ environment: false });
    expect(
      setThreadDetailsItem({ ...settings, threadDetailsItems: hidden }, environment, true),
    ).toEqual({});
  });

  it("orders blocks from the saved list, keeping unknown ids out and missing ones near their default neighbor", () => {
    expect(
      resolveThreadDetailsOrder({
        threadDetailsOrder: ["relationships", "branch", "retired", "environment", "relationships"],
      }),
    ).toEqual([
      "relationships",
      "tasks",
      "usage",
      "context",
      "machineLoad",
      "environment",
      "servers",
      "automations",
    ]);
  });

  it("saves an order equal to the default as empty", () => {
    const order = resolveThreadDetailsOrder({ threadDetailsOrder: [] });
    const moved = moveThreadDetailsBlock(order, "usage", "environment");
    expect(order).toEqual(DEFAULT_ORDER);
    expect(moved[0]).toBe("usage");
    expect(
      moveThreadDetailsBlock(
        resolveThreadDetailsOrder({ threadDetailsOrder: moved }),
        "usage",
        "tasks",
      ),
    ).toEqual([]);
    expect(moveThreadDetailsBlock(order, "environment", "servers").slice(0, 2)).toEqual([
      "servers",
      "environment",
    ]);
  });
});
