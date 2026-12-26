// oxlint-disable t3code/no-mock-soup-in-tests -- The native slot is exercised with the existing DOM test harness.
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import type { FactoryManagerControls, FactoryManagerSlot as Slot } from "./useFactoryManager";

const { Native, manager } = vi.hoisted(() => ({
  Native: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
    accessibilityState,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    accessibilityState?: { selected?: boolean };
  }) =>
    onPress ? (
      <button
        aria-label={accessibilityLabel}
        aria-pressed={accessibilityState?.selected === true}
        disabled={disabled}
        onClick={onPress}
      >
        {children}
      </button>
    ) : (
      <div aria-label={accessibilityLabel}>{children}</div>
    ),
  manager: { current: null as unknown },
}));

vi.mock("react-native", () => ({
  Pressable: Native,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: Native,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./thread-list-items", () => ({
  ThreadRowStatus: (props: { value: { label: { label: string } } }) => (
    <span data-status>{props.value.label.label}</span>
  ),
  threadRowStatusLabel: (status: string, options: { unread: boolean }) =>
    status === "working" ? { label: "Working" } : options.unread ? { label: "Done" } : undefined,
}));
vi.mock("./thread-list-row-appearance", () => ({
  selectedThreadRowColors: {
    foregroundClassName: "",
    mutedForegroundClassName: "",
    iconTintClassName: "",
  },
}));
vi.mock("./threadList", () => ({
  resolveThreadListRowStatus: (thread: { title: string }) =>
    thread.title === "Busy" ? "working" : "ready",
  threadHasUnseenCompletion: (thread: { title: string }) => thread.title === "Unseen",
}));
vi.mock("./useFactoryManager", () => ({ useFactoryManager: () => manager.current }));

import { FactoryManagerSlot } from "./FactoryManagerSlot";

const environmentId = EnvironmentId.make("environment-1");
const chat = (title: string) =>
  makeThreadShellFixture({ environmentId, id: ThreadId.make("manager"), title });

function controls(slot: Slot, busy = false) {
  const value = {
    environmentId,
    context: { rosterEnvId: environmentId, servers: [], tasks: new Map() },
    setting: slot.state === "empty" ? null : { environmentId, threadId: ThreadId.make("manager") },
    slot,
    busy,
    setFactoryManager: vi.fn(),
    clearFactoryManager: vi.fn(),
    createAndSlotFactoryManager: vi.fn(async () => true),
  } satisfies FactoryManagerControls;
  manager.current = value;
  return value;
}

let container: HTMLElement;
let unmount: () => void;

function render(options: { selectedThreadKey?: string; canOperate?: boolean } = {}) {
  const onOpen = vi.fn();
  const root = createRoot(container);
  unmount = () => act(() => root.unmount());
  act(() =>
    root.render(
      <FactoryManagerSlot
        environmentId={environmentId}
        selectedThreadKey={options.selectedThreadKey ?? null}
        pane="sidebar"
        onOpen={onOpen}
        canOperate={() => options.canOperate ?? true}
      />,
    ),
  );
  return onOpen;
}

const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
});
afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

it("offers a new chat when the slot is empty", () => {
  const manager = controls({ state: "empty" });
  const onOpen = render();
  const create = button("New Factory Manager chat")!;
  expect(create.textContent).toContain("Factory Manager");
  expect(create.disabled).toBe(false);
  expect(button("Remove from Factory Manager")).toBeNull();

  act(() => create.click());
  expect(manager.createAndSlotFactoryManager).toHaveBeenCalledExactlyOnceWith(onOpen);
});

it("refuses a second tap while the chat is being created", () => {
  const manager = controls({ state: "empty" }, true);
  render();
  const create = button("New Factory Manager chat")!;
  expect(create.disabled).toBe(true);
  act(() => create.click());
  expect(manager.createAndSlotFactoryManager).not.toHaveBeenCalled();
});

it("does not offer a chat this device may not create", () => {
  controls({ state: "empty" });
  render({ canOperate: false });
  expect(button("New Factory Manager chat")!.disabled).toBe(true);
});

it("shows the slotted chat, opens it and removes it without deleting it", () => {
  const manager = controls({ state: "occupied", thread: chat("Ops desk") });
  const onOpen = render();
  expect(button("New Factory Manager chat")).toBeNull();
  const row = button("Factory Manager, Ops desk")!;
  expect(row.textContent).toContain("Ops desk");
  expect(row.getAttribute("aria-pressed")).toBe("false");

  act(() => row.click());
  expect(onOpen).toHaveBeenCalledExactlyOnceWith({ environmentId, threadId: "manager" });

  act(() => button("Remove from Factory Manager")!.click());
  expect(manager.clearFactoryManager).toHaveBeenCalledOnce();
  expect(manager.createAndSlotFactoryManager).not.toHaveBeenCalled();
});

it("highlights the slotted chat while it is open", () => {
  controls({ state: "occupied", thread: chat("Ops desk") });
  render({ selectedThreadKey: `${environmentId}:manager` });
  expect(button("Factory Manager, Ops desk")!.getAttribute("aria-pressed")).toBe("true");
});

it("shows whether the slotted chat is working or has an unseen reply", () => {
  controls({ state: "occupied", thread: chat("Busy") });
  render();
  expect(container.querySelector("[data-status]")?.textContent).toBe("Working");
  unmount();

  controls({ state: "occupied", thread: chat("Unseen") });
  render();
  expect(container.querySelector("[data-status]")?.textContent).toBe("Done");
  unmount();

  controls({ state: "occupied", thread: chat("Quiet") });
  render();
  expect(container.querySelector("[data-status]")).toBeNull();
});

it("names a chat still called Factory Manager once", () => {
  controls({ state: "occupied", thread: chat("Factory Manager") });
  render();
  const row = button("Factory Manager")!;
  expect(row.textContent).toBe("Factory Manager");
});

it("holds the slot while its chat loads, and still lets it be removed", () => {
  const manager = controls({ state: "loading" });
  render();
  expect(button("New Factory Manager chat")).toBeNull();
  expect(container.querySelector('[aria-label="Loading the Factory Manager chat"]')).not.toBeNull();
  act(() => button("Remove from Factory Manager")!.click());
  expect(manager.clearFactoryManager).toHaveBeenCalledOnce();
});
