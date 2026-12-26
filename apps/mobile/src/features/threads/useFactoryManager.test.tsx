// oxlint-disable t3code/no-mock-soup-in-tests -- The hook's stores and commands are native-backed; the test drives them through real atoms.
import { RegistryContext } from "@effect/atom-react";
import type { FocusServer } from "@t3tools/client-runtime/state/focus";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";

type AnyAtom = Atom.Writable<any>;
const { store, commands } = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  const atoms = new Map<string, unknown>();
  const command = () => ({ run: vi.fn() });
  return {
    /** One writable atom per key, shared by the mocked stores and the test. */
    store: {
      atom(key: string, initial: unknown = null) {
        // Kept alive: the app's stores hold their rows whether or not the hook reads them.
        if (!atoms.has(key)) atoms.set(key, Atom.make(initial).pipe(Atom.keepAlive));
        return atoms.get(key);
      },
    },
    commands: {
      updateSettings: command(),
      openScratch: command(),
      create: command(),
      delete: command(),
    },
  };
});

vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../lib/uuid", () => {
  let next = 0;
  return { uuidv4: () => `id-${++next}` };
});
vi.mock("../../state/focus", () => ({
  defaultGraphEnvironmentAtom: store.atom("preferred"),
  focusEnvironment: {
    servers: store.atom("servers", []),
    graph: () => store.atom("graph", AsyncResult.initial()),
  },
}));
vi.mock("../../state/projects", () => ({
  projectEnvironment: { openScratch: commands.openScratch },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    settingsValueAtom: (id: string) => store.atom(`settings:${id}`),
    configValueAtom: (id: string) => store.atom(`config:${id}`),
    updateSettings: commands.updateSettings,
  },
}));
vi.mock("../../state/threads", () => {
  const shell = (ref: { environmentId: string; threadId: string }) =>
    store.atom(`shell:${ref.environmentId}:${ref.threadId}`);
  return {
    environmentThreadShells: { quietThreadShellAtom: shell, threadShellAtom: shell },
    threadEnvironment: { create: commands.create, delete: commands.delete },
    threadFamilies: {
      mountAtom: (environmentId: string, threadId: string) =>
        store.atom(`mount:${environmentId}:${threadId}`),
      familyAtom: (environmentId: string, threadId: string) =>
        store.atom(`family:${environmentId}:${threadId}`),
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (target: { run: (value: unknown) => unknown }) => (value: unknown) =>
    target.run(value),
}));
vi.mock("@t3tools/client-runtime/scheduled-task-model", () => ({
  scheduledTaskDefaultModel: () => ({ instanceId: "codex", model: "model-1" }),
}));

import { FACTORY_MANAGER_TITLE, useFactoryManager } from "./useFactoryManager";

const environmentId = EnvironmentId.make("environment-1");
const managerId = ThreadId.make("manager");
const chat = makeThreadShellFixture({ environmentId, id: managerId, title: "Ops desk" });
const scratch = { id: ProjectId.make("scratch"), environmentId, workspaceRoot: "/scratch" };
const atom = (key: string) => store.atom(key) as AnyAtom;
const settingsAtom = atom(`settings:${environmentId}`);
const shellAtom = (threadId: string) => atom(`shell:${environmentId}:${threadId}`);
const familyAtom = (threadId: string) => atom(`family:${environmentId}:${threadId}`);
const slotted = (threadId: ThreadId | null) => ({
  ...DEFAULT_SERVER_SETTINGS,
  factoryManagerThread: threadId === null ? null : { environmentId, threadId },
});

let registry: AtomRegistry.AtomRegistry;
let latest: ReturnType<typeof useFactoryManager>;
let unmount: () => void;

function Probe() {
  const value = useFactoryManager(null);
  useLayoutEffect(() => {
    latest = value;
  });
  return null;
}

async function mount() {
  const root = createRoot(document.createElement("div"));
  unmount = () => act(() => root.unmount());
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <Probe />
      </RegistryContext>,
    ),
  );
}

/** A command whose reply the test sends. */
function held<A>(target: { run: ReturnType<typeof vi.fn> }) {
  let reply!: (result: AsyncResult.AsyncResult<A, unknown>) => void;
  target.run.mockReturnValueOnce(
    new Promise((resolve) => {
      reply = resolve;
    }),
  );
  return (result: AsyncResult.AsyncResult<A, unknown>) => act(async () => reply(result));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  registry = AtomRegistry.make();
  registry.set(atom("preferred"), environmentId);
  registry.set(atom("servers"), [
    { environmentId, status: "live", board: null },
  ] as unknown as readonly FocusServer[]);
  registry.set(settingsAtom, slotted(null));
  for (const mock of Object.values(commands)) {
    mock.run.mockReset();
    mock.run.mockResolvedValue(AsyncResult.success(undefined));
  }
  commands.openScratch.run.mockResolvedValue(AsyncResult.success(scratch));
});
afterEach(() => {
  unmount();
  registry.dispose();
  vi.unstubAllGlobals();
});

it("fills the slot only with a live, normal chat", async () => {
  await mount();
  expect(latest.slot).toEqual({ state: "empty" });

  const set = (thread: EnvironmentThreadShell | null) =>
    act(async () => {
      registry.set(shellAtom(managerId), thread);
      registry.set(settingsAtom, slotted(managerId));
    });
  await set(chat);
  expect(latest.slot).toEqual({ state: "occupied", thread: chat });
  expect(latest.setting).toEqual({ environmentId, threadId: managerId });

  await set({ ...chat, archivedAt: "2026-01-01T00:00:00.000Z" });
  expect(latest.slot).toEqual({ state: "empty" });
  await set({ ...chat, isFactory: true });
  expect(latest.slot).toEqual({ state: "empty" });
});

it("holds the slot while its chat is unread, and empties it once the chat is known gone", async () => {
  registry.set(settingsAtom, slotted(managerId));
  registry.set(familyAtom(managerId), AsyncResult.initial());
  await mount();
  // Not yet loaded is not deleted: no new chat may replace it.
  expect(latest.slot).toEqual({ state: "loading" });

  await act(async () => registry.set(familyAtom(managerId), AsyncResult.success({ threads: [] })));
  expect(latest.slot).toEqual({ state: "empty" });

  await act(async () => registry.set(shellAtom(managerId), chat));
  expect(latest.slot).toEqual({ state: "occupied", thread: chat });
});

it("creates a normal chat, slots it and opens it, once per tap", async () => {
  await mount();
  const onOpen = vi.fn();
  const scratchReady = held(commands.openScratch);
  let first!: Promise<boolean>;
  await act(async () => {
    first = latest.createAndSlotFactoryManager(onOpen);
  });
  expect(latest.busy).toBe(true);
  // A second tap, on this surface or another, starts nothing.
  await expect(latest.createAndSlotFactoryManager(onOpen)).resolves.toBe(false);
  expect(commands.openScratch.run).toHaveBeenCalledOnce();

  await scratchReady(AsyncResult.success(scratch));
  await act(async () => {
    await expect(first).resolves.toBe(true);
  });
  expect(commands.create.run).toHaveBeenCalledOnce();
  const created = commands.create.run.mock.calls[0]![0];
  expect(created).toMatchObject({
    environmentId,
    input: {
      projectId: scratch.id,
      title: FACTORY_MANAGER_TITLE,
      creationSource: "mobile",
      branch: null,
      worktreePath: null,
    },
  });
  // A normal chat, never a Factory task thread.
  expect(created.input).not.toHaveProperty("isFactory");
  const threadId = created.input.threadId;
  expect(commands.updateSettings.run).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { patch: { factoryManagerThread: { environmentId, threadId } } },
  });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith({ environmentId, threadId });
  expect(latest.busy).toBe(false);
  // The slot shows the new chat before the server's settings echo it.
  expect(latest.setting).toEqual({ environmentId, threadId });
});

it("drops the unused chat when it cannot be slotted", async () => {
  await mount();
  commands.updateSettings.run.mockResolvedValue(AsyncResult.fail(new Error("offline")));
  const onOpen = vi.fn();
  await act(async () => {
    await expect(latest.createAndSlotFactoryManager(onOpen)).resolves.toBe(false);
  });
  const { threadId } = commands.create.run.mock.calls[0]![0].input;
  expect(commands.delete.run).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { threadId, onlyIfUnused: true },
  });
  expect(onOpen).not.toHaveBeenCalled();
  expect(latest.setting).toBeNull();
  expect(latest.busy).toBe(false);
});

it("sets and clears the slot on the Factory server, and refuses a Factory thread", async () => {
  await mount();
  const taskId = ThreadId.make("task");
  registry.set(shellAtom(taskId), { ...chat, id: taskId, isFactory: true });
  act(() => latest.setFactoryManager({ environmentId, threadId: taskId }));
  const other = EnvironmentId.make("other");
  registry.set(atom(`shell:${other}:${managerId}`), { ...chat, environmentId: other });
  act(() => latest.setFactoryManager({ environmentId: other, threadId: managerId }));
  registry.set(shellAtom(managerId), { ...chat, lineage: { ...chat.lineage, sideChat: true } });
  act(() => latest.setFactoryManager({ environmentId, threadId: managerId }));
  registry.set(shellAtom(managerId), chat);
  expect(commands.updateSettings.run).not.toHaveBeenCalled();

  const saved = held(commands.updateSettings);
  await act(async () => latest.setFactoryManager({ environmentId, threadId: managerId }));
  expect(commands.updateSettings.run).toHaveBeenLastCalledWith({
    environmentId,
    input: { patch: { factoryManagerThread: { environmentId, threadId: managerId } } },
  });
  // Shown at once, then replaced by the server's own settings.
  expect(latest.setting).toEqual({ environmentId, threadId: managerId });
  await saved(AsyncResult.success(undefined));
  await act(async () => registry.set(settingsAtom, slotted(managerId)));
  expect(latest.setting).toEqual({ environmentId, threadId: managerId });

  await act(async () => latest.clearFactoryManager());
  expect(commands.updateSettings.run).toHaveBeenLastCalledWith({
    environmentId,
    input: { patch: { factoryManagerThread: null } },
  });
  expect(latest.setting).toBeNull();
});

it("returns to the saved slot when a change fails", async () => {
  registry.set(settingsAtom, slotted(managerId));
  registry.set(shellAtom(managerId), chat);
  await mount();
  const saved = held(commands.updateSettings);
  await act(async () => latest.clearFactoryManager());
  expect(latest.slot).toEqual({ state: "empty" });
  await saved(AsyncResult.fail(new Error("offline")));
  expect(latest.slot).toEqual({ state: "occupied", thread: chat });
});
