// oxlint-disable t3code/no-mock-soup-in-tests -- The hook's stores and commands are native-backed; the test drives them through real atoms.
import { RegistryContext } from "@effect/atom-react";
import { FocusRequestError } from "@t3tools/client-runtime/state/factory";
import type { FocusServer } from "@t3tools/client-runtime/state/focus";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { MAX_FACTORY_ROSTER_SIZE } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type AnyAtom = Atom.Writable<any>;
const { store, commands, lineupController } = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  const { createFactoryLineupController } = await import("@t3tools/client-runtime/state/factory");
  const atoms = new Map<string, unknown>();
  return {
    /** One writable atom per key, shared by the mocked stores and the test. */
    store: {
      atom(key: string, initial: unknown = null) {
        if (!atoms.has(key)) atoms.set(key, Atom.make(initial).pipe(Atom.keepAlive));
        return atoms.get(key);
      },
    },
    commands: { graphAction: { run: vi.fn() }, updateSettings: { run: vi.fn() } },
    lineupController: createFactoryLineupController(),
  };
});

vi.mock("../../state/focus", () => ({
  defaultGraphEnvironmentAtom: store.atom("preferred"),
  focusEnvironment: {
    servers: store.atom("servers", []),
    graphAction: commands.graphAction,
    lineup: lineupController,
    refreshBoardAndGraph: vi.fn(),
  },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    settingsValueAtom: (id: string) => store.atom(`settings:${id}`),
    updateSettings: commands.updateSettings,
  },
}));
vi.mock("../../state/threads", () => ({ steadyFocusThreadShellsAtom: store.atom("threads", []) }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (target: { run: (value: unknown) => unknown }) => (value: unknown) =>
    target.run(value),
}));

import { LINEUP_FULL_MESSAGE, useFactoryRoster } from "./useFactoryRoster";

const rosterEnv = EnvironmentId.make("roster");
const factoryEnv = EnvironmentId.make("factory");
const atom = (key: string) => store.atom(key) as AnyAtom;
const success = AsyncResult.success(undefined);
const refused = (message: string) =>
  AsyncResult.failure(Cause.fail(new FocusRequestError({ status: 409, message })));

let registry: AtomRegistry.AtomRegistry;
let latest: ReturnType<typeof useFactoryRoster>;
let unmount: () => void;

function Probe() {
  const value = useFactoryRoster(null);
  useLayoutEffect(() => {
    latest = value;
  });
  return null;
}

/** Mounts the hook over a lineup of these tasks, on a board that owns the seats, pins, and size. */
async function mount(lineup: readonly string[], size = 4, queuePinned: readonly string[] = []) {
  lineupController.reset(registry, rosterEnv);
  registry.set(atom("servers"), [
    {
      environmentId: rosterEnv,
      status: "live",
      board: {
        environmentId: rosterEnv,
        factoryBoard: { lineup, queuePinned, lineupSize: size },
      },
    },
  ] as unknown as readonly FocusServer[]);
  registry.set(atom(`settings:${rosterEnv}`), {
    factoryRoster: { size: 4, locked: [], queuePinned: ["node:stale"], benched: [], emptySlots: 0 },
  });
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

const sent = () => commands.graphAction.run.mock.calls.map(([call]) => call);
const readd = async (...args: Parameters<typeof latest.readd>) => {
  let result!: Awaited<ReturnType<typeof latest.readd>>;
  await act(async () => {
    result = await latest.readd(...args);
  });
  return result;
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  registry = AtomRegistry.make();
  registry.set(atom("preferred"), rosterEnv);
  for (const mock of Object.values(commands)) {
    mock.run.mockReset();
    mock.run.mockResolvedValue(success);
  }
});
afterEach(() => {
  unmount();
  registry.dispose();
  vi.unstubAllGlobals();
});

it("reports success only after the server has saved the lineup", async () => {
  await mount(["kept"]);
  let reply!: (result: AsyncResult.AsyncResult<unknown, unknown>) => void;
  commands.graphAction.run.mockReturnValueOnce(
    new Promise((resolve) => {
      reply = resolve;
    }),
  );
  let result: Awaited<ReturnType<typeof latest.readd>> | undefined;
  await act(async () => {
    void latest.readd("task-1").then((value) => {
      result = value;
    });
  });
  // The seat shows at once, but the caller is still waiting on the server.
  expect(latest.settings.locked).toEqual(["node:kept", "node:task-1"]);
  expect(result).toBeUndefined();
  expect(sent()).toEqual([
    {
      environmentId: rosterEnv,
      input: {
        environmentId: rosterEnv,
        action: "set_lineup",
        before: ["kept"],
        after: ["kept", "task-1"],
      },
    },
  ]);
  await act(async () => reply(success));
  expect(result).toEqual({ ok: true });
  expect(commands.updateSettings.run).not.toHaveBeenCalled();
});

it("has nothing to do for a task that already holds a seat", async () => {
  await mount(["kept"]);
  expect(await readd("kept", { state: "parked", environmentId: factoryEnv })).toEqual({ ok: true });
  expect(sent()).toEqual([]);
});

it("grows a full lineup by one seat, and refuses once it is at its largest", async () => {
  await mount(["kept"], 1);
  expect(await readd("task-1")).toEqual({ ok: true });
  expect(sent()[0].input).toMatchObject({ action: "set_lineup", size: 2 });
  unmount();

  commands.graphAction.run.mockClear();
  await mount(
    Array.from({ length: MAX_FACTORY_ROSTER_SIZE }, (_, index) => `task-${index}`),
    MAX_FACTORY_ROSTER_SIZE,
  );
  expect(await readd("one-more", { state: "trashed" })).toEqual({
    ok: false,
    message: LINEUP_FULL_MESSAGE,
  });
  expect(LINEUP_FULL_MESSAGE).toContain(`full at ${MAX_FACTORY_ROSTER_SIZE} tasks`);
  expect(sent()).toEqual([]);
});

it("revives a trashed or parked task on its own Factory before seating it", async () => {
  await mount(["kept"]);
  const options = { environmentId: factoryEnv, revision: 7 };
  expect(await readd("task-1", { ...options, state: "trashed" })).toEqual({ ok: true });
  // Only the first step can name the revision the row showed; it changes the task.
  const revive = (step: object) => ({
    environmentId: factoryEnv,
    input: { environmentId: factoryEnv, nodeId: "task-1", ...step },
  });
  expect(sent()).toEqual([
    revive({ action: "restore", expectedRevision: 7 }),
    revive({ action: "unpark" }),
    { environmentId: rosterEnv, input: expect.objectContaining({ action: "set_lineup" }) },
  ]);
  unmount();

  commands.graphAction.run.mockClear();
  await mount(["kept"]);
  // A revision that is not a number cannot be a precondition.
  await readd("task-1", { ...options, revision: "r7", state: "parked" });
  expect(sent().slice(0, -1)).toEqual([revive({ action: "unpark" })]);
});

it("stops at a refused revival, with the server's reason and the lineup untouched", async () => {
  await mount(["kept"]);
  commands.graphAction.run.mockResolvedValueOnce(refused("Task changed. Refresh and retry."));
  expect(await readd("task-1", { state: "trashed", environmentId: factoryEnv })).toEqual({
    ok: false,
    message: "Task changed. Refresh and retry.",
  });
  expect(sent()).toHaveLength(1);
  expect(latest.settings.locked).toEqual(["node:kept"]);
});

it("syncs queue pins and lineup size through Factory instead of local settings", async () => {
  await mount(["kept"], 5, ["pin-a"]);
  expect(latest.settings.size).toBe(5);
  expect(latest.settings.queuePinned).toEqual(["node:pin-a"]);
  await act(async () => {
    latest.pinToQueue("node:pin-b");
  });
  expect(sent().at(-1)).toEqual({
    environmentId: rosterEnv,
    input: {
      environmentId: rosterEnv,
      action: "set_lineup",
      before: ["kept"],
      after: ["kept"],
      queuePinnedBefore: ["pin-a"],
      queuePinnedAfter: ["pin-b", "pin-a"],
    },
  });
  await act(async () => {
    latest.resize(1);
  });
  expect(sent().at(-1)).toEqual({
    environmentId: rosterEnv,
    input: {
      environmentId: rosterEnv,
      action: "set_lineup",
      size: 6,
      before: ["kept"],
      after: ["kept"],
    },
  });
  expect(commands.updateSettings.run).not.toHaveBeenCalled();
});

it("takes the seat back when the lineup save fails, and says what to do next", async () => {
  await mount(["kept"]);
  commands.graphAction.run.mockResolvedValueOnce(refused("The lineup changed elsewhere."));
  expect(await readd("task-1")).toEqual({ ok: false, message: "The lineup changed elsewhere." });
  expect(latest.settings.locked).toEqual(["node:kept"]);

  // A failure that carries no message of its own, such as a dropped connection.
  commands.graphAction.run.mockResolvedValueOnce(AsyncResult.failure(Cause.interrupt()));
  expect(await readd("task-1")).toEqual({
    ok: false,
    message: "Refresh Factory and try again.",
  });
  expect(latest.settings.locked).toEqual(["node:kept"]);
});

it("keeps optimistic lineup state steady across a stale board poll and coalesces rapid edits", async () => {
  await mount(["kept", "second"], 4);
  const gates: Array<
    ReturnType<typeof Promise.withResolvers<AsyncResult.AsyncResult<unknown, unknown>>>
  > = [];
  commands.graphAction.run.mockImplementation(() => {
    const gate = Promise.withResolvers<AsyncResult.AsyncResult<unknown, unknown>>();
    gates.push(gate);
    return gate.promise;
  });

  // Start a stale poll snapshot BEFORE the user edits.
  const stalePoll = lineupController.beginBoardPoll(registry, rosterEnv);

  await act(async () => {
    latest.resize(1);
    latest.resize(1);
    latest.remove("node:kept");
  });
  expect(latest.settings.size).toBe(6);
  expect(latest.settings.locked).toEqual(["node:second"]);
  // Only the first write is in flight; subsequent edits coalesce behind it.
  expect(sent()).toEqual([
    {
      environmentId: rosterEnv,
      input: {
        environmentId: rosterEnv,
        action: "set_lineup",
        size: 5,
        before: ["kept", "second"],
        after: ["kept", "second"],
      },
    },
  ]);

  // Simulate an in-flight stale board poll resolving with pre-mutation state (size 4, both tasks).
  await act(async () => {
    const staleBoard = {
      environmentId: rosterEnv,
      factoryBoard: { lineup: ["kept", "second"], queuePinned: [], lineupSize: 4 },
    };
    const fenced = lineupController.finishBoardPoll(
      registry,
      rosterEnv,
      stalePoll,
      staleBoard as unknown as Parameters<typeof lineupController.finishBoardPoll>[3],
    ).board;
    registry.set(atom("servers"), [
      { environmentId: rosterEnv, status: "live", board: fenced },
    ] as unknown as readonly FocusServer[]);
  });
  expect(latest.settings.size).toBe(6);
  expect(latest.settings.locked).toEqual(["node:second"]);

  // Resolve write #1 -> write #2 fires with exact coalesced diff and zero bounce.
  await act(async () => {
    gates[0]!.resolve(
      AsyncResult.success({
        environmentId: rosterEnv,
        nodeId: null,
        lineup: { lineup: ["kept", "second"], queuePinned: [], lineupSize: 5 },
      }),
    );
  });
  expect(latest.settings.size).toBe(6);
  expect(latest.settings.locked).toEqual(["node:second"]);
  expect(sent()).toHaveLength(2);
  expect(sent()[1]).toEqual({
    environmentId: rosterEnv,
    input: {
      environmentId: rosterEnv,
      action: "set_lineup",
      size: 6,
      before: ["kept", "second"],
      after: ["second"],
    },
  });

  await act(async () => {
    gates[1]!.resolve(
      AsyncResult.success({
        environmentId: rosterEnv,
        nodeId: null,
        lineup: { lineup: ["second"], queuePinned: [], lineupSize: 6 },
      }),
    );
  });
  expect(latest.settings.size).toBe(6);
  expect(latest.settings.locked).toEqual(["node:second"]);
});
