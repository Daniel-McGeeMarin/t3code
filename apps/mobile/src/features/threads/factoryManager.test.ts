import { selectChatThreads, type FocusServer } from "@t3tools/client-runtime/state/focus";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FactoryGraphNode } from "@t3tools/contracts/factory";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import {
  FACTORY_MANAGER_MENU_ID,
  factoryManagerMenuItems,
  factoryManagerRowAction,
  resolveFactoryManagerThread,
} from "./factoryManager";

const environmentId = EnvironmentId.make("environment-1");
const chat = makeThreadShellFixture({ environmentId, id: ThreadId.make("chat"), title: "Chat" });
const other = makeThreadShellFixture({ environmentId, id: ThreadId.make("other"), title: "Other" });
const task = makeThreadShellFixture({
  environmentId,
  id: ThreadId.make("task"),
  title: "Task",
  isFactory: true,
});
/** A Factory chat whose row predates its flag: only the board knows it. */
const boardTask = makeThreadShellFixture({ environmentId, id: ThreadId.make("board-task") });
const servers = [
  { environmentId, status: "live", board: { environmentId, factoryThreadIds: [boardTask.id] } },
] as unknown as readonly FocusServer[];
const context = { rosterEnvId: environmentId, servers, tasks: new Map() };
const slot = (thread: { readonly id: ThreadId }) => ({ environmentId, threadId: thread.id });

describe("the Chats list and the Factory Manager slot", () => {
  const ids = (managerThread: ReturnType<typeof slot> | null) =>
    selectChatThreads([chat, other, task, boardTask], servers, managerThread).map(
      (thread) => thread.id,
    );

  it("hides the slotted chat and returns it when the slot clears or moves", () => {
    expect(ids(null)).toEqual(["chat", "other"]);
    expect(ids(slot(chat))).toEqual(["other"]);
    // Swapped: the old chat is back and the new one leaves.
    expect(ids(slot(other))).toEqual(["chat"]);
    expect(ids(null)).toEqual(["chat", "other"]);
  });

  it("hides only the slot's own environment's thread", () => {
    const elsewhere = { environmentId: EnvironmentId.make("environment-2"), threadId: chat.id };
    expect(selectChatThreads([chat, other], servers, elsewhere).map((t) => t.id)).toEqual([
      "chat",
      "other",
    ]);
  });
});

describe("resolveFactoryManagerThread", () => {
  it("fills the slot with a normal chat", () => {
    expect(resolveFactoryManagerThread(chat, context)).toBe(chat);
  });

  it("leaves the slot empty for a deleted, archived or Factory thread", () => {
    expect(resolveFactoryManagerThread(null, context)).toBeNull();
    expect(
      resolveFactoryManagerThread({ ...chat, archivedAt: "2026-01-01T00:00:00.000Z" }, context),
    ).toBeNull();
    expect(resolveFactoryManagerThread(task, context)).toBeNull();
    expect(resolveFactoryManagerThread(boardTask, context)).toBeNull();
  });
});

describe("factoryManagerRowAction", () => {
  const action = (
    thread: typeof chat,
    managerThread: ReturnType<typeof slot> | null,
    supported = true,
  ) => factoryManagerRowAction({ supported, thread, context, managerThread });

  it("offers the slot to a normal chat, and removal to the chat that holds it", () => {
    expect(action(chat, null)).toBe("set");
    expect(action(chat, slot(other))).toBe("set");
    expect(action(chat, slot(chat))).toBe("remove");
  });

  it("rejects other machines, side chats, subagents and past Factory turns", () => {
    expect(
      action({ ...chat, environmentId: EnvironmentId.make("elsewhere") }, null),
    ).toBeUndefined();
    expect(action({ ...chat, lineage: { ...chat.lineage, sideChat: true } }, null)).toBeUndefined();
    expect(
      action({ ...chat, lineage: { ...chat.lineage, relationshipToParent: "subagent" } }, null),
    ).toBeUndefined();
    expect(
      resolveFactoryManagerThread(chat, {
        ...context,
        tasks: new Map([
          [scopedThreadKey(slot(chat)), { environmentId, task: {} as FactoryGraphNode }],
        ]),
      }),
    ).toBeNull();
  });

  it("offers nothing on a Factory task thread", () => {
    expect(action(task, null)).toBeUndefined();
    expect(action(boardTask, null)).toBeUndefined();
    // Not even removal, should a stale setting name one.
    expect(action(task, slot(task))).toBeUndefined();
  });

  it("offers nothing while the Factory is unreachable", () => {
    expect(action(chat, null, false)).toBeUndefined();
    expect(action(chat, slot(chat), false)).toBeUndefined();
  });
});

describe("factoryManagerMenuItems", () => {
  it("names the action the row can take", () => {
    expect(factoryManagerMenuItems("set")).toMatchObject([
      { id: FACTORY_MANAGER_MENU_ID, title: "Set as Factory Manager" },
    ]);
    expect(factoryManagerMenuItems("remove")).toMatchObject([
      { id: FACTORY_MANAGER_MENU_ID, title: "Remove from Factory Manager" },
    ]);
    expect(factoryManagerMenuItems(undefined)).toEqual([]);
  });
});
