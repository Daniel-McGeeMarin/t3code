import {
  DEFAULT_FACTORY_ROSTER_SETTINGS,
  type FactoryRosterSettings,
} from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FactoryGraphActionResult, type FactoryOpsStrip } from "@t3tools/contracts/factory";
import {
  addToRoster,
  pinToQueueTop,
  removeFromRoster,
  taskRosterKey,
} from "@t3tools/shared/factoryRoster";
import * as Cause from "effect/Cause";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { FocusRequestError } from "./factory.ts";
import {
  applyLineupOverlayToBoard,
  createFactoryLineupController,
  type FactoryFencedBoard,
  type FactoryLineupActionInput,
} from "./factoryLineup.ts";
import { boardRoster, resizeRoster } from "./focus.ts";
import type { AtomCommandResult } from "./runtime.ts";

const envId = EnvironmentId.make("env-lineup");

function makeBoard(
  lineup: readonly string[],
  lineupSize = 4,
  queuePinned: readonly string[] = [],
  updatedAt = "2026-12-22T00:00:00.000Z",
): FactoryOpsStrip {
  const fresh = { status: "fresh" as const, asOf: updatedAt };
  return {
    environmentId: envId,
    updatedAt,
    incidents: [],
    needsYou: [],
    activeSlots: { used: 0, cap: 4, items: [] },
    sources: {
      pager: fresh,
      checkin: fresh,
      handoffs: fresh,
      outgoing: fresh,
      workflows: fresh,
      threads: fresh,
    },
    factoryBoard: {
      needsYou: [],
      running: [],
      lineup: [...lineup],
      queuePinned: [...queuePinned],
      lineupSize,
    },
  };
}

describe("factoryLineup controller", () => {
  let registry: AtomRegistry.AtomRegistry;

  beforeEach(() => {
    registry = AtomRegistry.make();
  });

  afterEach(() => {
    registry.dispose();
  });

  it("fences stale polls without writing optimistic edits into the query cache and supersedes via acceptedEpoch", async () => {
    const controller = createFactoryLineupController();
    let cached: FactoryFencedBoard = { board: makeBoard(["a"], 4), acceptedEpoch: 0 };
    const readBase = () => boardRoster(DEFAULT_FACTORY_ROSTER_SETTINGS, cached.board);
    const refreshSpy = vi.fn();

    const stalePoll1 = controller.beginBoardPoll(registry, envId);
    const write1 = Promise.withResolvers<AtomCommandResult<FactoryGraphActionResult, unknown>>();
    const sent: FactoryLineupActionInput[] = [];

    const editPromise = controller.edit(registry, {
      environmentId: envId,
      readBase,
      transform: (cur) => resizeRoster(cur, 1),
      writeLineup: (input) => {
        sent.push(input);
        return write1.promise;
      },
      writeSettings: () => Promise.resolve(AsyncResult.success(undefined)),
      onBoardRefresh: refreshSpy,
    });

    expect(registry.get(controller.overlayAtom(envId))).toMatchObject({
      lineup: ["a"],
      lineupSize: 5,
    });

    const midFlightPoll = controller.beginBoardPoll(registry, envId);

    // Stale poll resolves mid-mutation: cached board stays server-confirmed (size 4),
    // while derived view with overlay stays steady at size 5.
    cached = controller.finishBoardPoll(
      registry,
      envId,
      stalePoll1,
      makeBoard(["a"], 4, [], "2026-12-22T00:00:01.000Z"),
      cached,
    );
    expect(cached.board.factoryBoard?.lineupSize).toBe(4);
    expect(cached.acceptedEpoch).toBe(0);
    expect(
      applyLineupOverlayToBoard(cached.board, registry.get(controller.overlayAtom(envId)))
        .factoryBoard?.lineupSize,
    ).toBe(5);

    write1.resolve(
      AsyncResult.success({
        environmentId: envId,
        nodeId: null,
        lineup: { lineup: ["a"], queuePinned: [], lineupSize: 5 },
      }),
    );
    expect((await editPromise)._tag).toBe("Success");
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    // Mid-flight poll resolving AFTER settlement must still be fenced at confirmed size 5.
    cached = controller.finishBoardPoll(
      registry,
      envId,
      midFlightPoll,
      makeBoard(["a"], 4, [], "2026-12-22T00:00:02.000Z"),
      cached,
    );
    expect(cached.board.factoryBoard?.lineupSize).toBe(5);
    expect(cached.acceptedEpoch).toBe(0);

    // A fresh poll starting AFTER settlement carries acceptedEpoch >= overlay.epoch,
    // superseding the overlay atomically even if reuseUnchanged returns a different object.
    const freshPoll = controller.beginBoardPoll(registry, envId);
    const externalBoard = makeBoard(["a"], 6, [], "2026-12-22T00:00:05.000Z");
    cached = controller.finishBoardPoll(registry, envId, freshPoll, externalBoard, cached);
    expect(cached.board.factoryBoard?.lineupSize).toBe(6);
    const overlay = registry.get(controller.overlayAtom(envId))!;
    expect(cached.acceptedEpoch).toBe(overlay.epoch);
    controller.markBoardAccepted(registry, envId, cached.acceptedEpoch);
    await Promise.resolve();
    expect(registry.get(controller.overlayAtom(envId))).toBeNull();
  });

  it("never exposes rejected optimistic edits after a mid-flight poll and server rejection", async () => {
    const controller = createFactoryLineupController();
    let cached: FactoryFencedBoard = { board: makeBoard(["a"], 4), acceptedEpoch: 0 };
    const readBase = () => boardRoster(DEFAULT_FACTORY_ROSTER_SETTINGS, cached.board);
    const refreshSpy = vi.fn();
    const stalePoll = controller.beginBoardPoll(registry, envId);
    const gate = Promise.withResolvers<AtomCommandResult<FactoryGraphActionResult, unknown>>();

    const p1 = controller.edit(registry, {
      environmentId: envId,
      readBase,
      transform: (cur) => addToRoster(cur, taskRosterKey("b")),
      writeLineup: () => gate.promise,
      writeSettings: () => Promise.resolve(AsyncResult.success(undefined)),
      onBoardRefresh: refreshSpy,
    });

    cached = controller.finishBoardPoll(
      registry,
      envId,
      stalePoll,
      makeBoard(["a"], 4, [], "2026-12-22T00:00:01.000Z"),
      cached,
    );
    expect(cached.board.factoryBoard?.lineup).toEqual(["a"]);

    gate.resolve(
      AsyncResult.failure(
        Cause.fail(new FocusRequestError({ status: 409, message: "The lineup changed." })),
      ),
    );
    expect((await p1)._tag).toBe("Failure");
    expect(registry.get(controller.overlayAtom(envId))).toBeNull();
    expect(cached.board.factoryBoard?.lineup).toEqual(["a"]);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it("serializes, coalesces, and replays queued edits on top of the server receipt", async () => {
    const controller = createFactoryLineupController();
    const serverBoard = makeBoard(["a", "b"], 4);
    const readBase = () => boardRoster(DEFAULT_FACTORY_ROSTER_SETTINGS, serverBoard);
    const refreshSpy = vi.fn();

    const sent: FactoryLineupActionInput[] = [];
    const gates: Array<
      ReturnType<typeof Promise.withResolvers<AtomCommandResult<FactoryGraphActionResult, unknown>>>
    > = [];
    const writeLineup = (input: FactoryLineupActionInput) => {
      sent.push(input);
      const deferred =
        Promise.withResolvers<AtomCommandResult<FactoryGraphActionResult, unknown>>();
      gates.push(deferred);
      return deferred.promise;
    };
    const edit = (transform: (cur: FactoryRosterSettings) => FactoryRosterSettings) =>
      controller.edit(registry, {
        environmentId: envId,
        readBase,
        transform,
        writeLineup,
        writeSettings: () => Promise.resolve(AsyncResult.success(undefined)),
        onBoardRefresh: refreshSpy,
      });

    // Queue rapid remove, replace, resize, and pin edits while write #1 is in flight.
    const p1 = edit((cur) => removeFromRoster(cur, taskRosterKey("a")));
    const p2 = edit((cur) => removeFromRoster(cur, taskRosterKey("b")));
    const p3 = edit((cur) => addToRoster(cur, taskRosterKey("c")));
    const p4 = edit((cur) => resizeRoster(cur, 1));
    const p5 = edit((cur) => resizeRoster(cur, 1));
    const p6 = edit((cur) => pinToQueueTop(cur, taskRosterKey("d")));

    expect(sent).toEqual([
      { environmentId: envId, action: "set_lineup", before: ["a", "b"], after: ["b"] },
    ]);
    expect(registry.get(controller.overlayAtom(envId))).toMatchObject({
      lineup: ["c"],
      queuePinned: ["d"],
      lineupSize: 6,
    });
    expect(refreshSpy).not.toHaveBeenCalled();

    // Receipt includes another device's concurrent pin "remote-pin".
    gates[0]!.resolve(
      AsyncResult.success({
        environmentId: envId,
        nodeId: null,
        lineup: { lineup: ["b"], queuePinned: ["remote-pin"], lineupSize: 4 },
      }),
    );
    expect((await p1)._tag).toBe("Success");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({
      environmentId: envId,
      action: "set_lineup",
      before: ["b"],
      after: ["c"],
      size: 6,
      queuePinnedBefore: ["remote-pin"],
      queuePinnedAfter: ["d", "remote-pin"],
    });
    expect(registry.get(controller.overlayAtom(envId))).toMatchObject({
      lineup: ["c"],
      queuePinned: ["d", "remote-pin"],
      lineupSize: 6,
    });

    gates[1]!.resolve(
      AsyncResult.success({
        environmentId: envId,
        nodeId: null,
        lineup: { lineup: ["c"], queuePinned: ["d", "remote-pin"], lineupSize: 6 },
      }),
    );
    const rest = await Promise.all([p2, p3, p4, p5, p6]);
    expect(rest.every((r) => r._tag === "Success")).toBe(true);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it("holds duplicate in-flight removals until server confirmation and never strands waiters on throw", async () => {
    const controller = createFactoryLineupController();
    const serverBoard = makeBoard(["a"], 4);
    const readBase = () => boardRoster(DEFAULT_FACTORY_ROSTER_SETTINGS, serverBoard);
    const gate = Promise.withResolvers<AtomCommandResult<FactoryGraphActionResult, unknown>>();

    let firstResolved = false;
    let duplicateResolved = false;
    const p1 = controller
      .edit(registry, {
        environmentId: envId,
        readBase,
        transform: (cur) => removeFromRoster(cur, taskRosterKey("a")),
        writeLineup: () => gate.promise,
        writeSettings: () => Promise.resolve(AsyncResult.success(undefined)),
      })
      .then((res) => {
        firstResolved = true;
        return res;
      });
    const p2 = controller
      .edit(registry, {
        environmentId: envId,
        readBase,
        transform: (cur) => removeFromRoster(cur, taskRosterKey("a")),
        writeLineup: () => gate.promise,
        writeSettings: () => Promise.resolve(AsyncResult.success(undefined)),
      })
      .then((res) => {
        duplicateResolved = true;
        return res;
      });

    await Promise.resolve();
    expect(firstResolved).toBe(false);
    expect(duplicateResolved).toBe(false);

    gate.reject(new Error("transport crashed"));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1._tag).toBe("Failure");
    expect(r2._tag).toBe("Failure");
    expect(registry.get(controller.overlayAtom(envId))).toBeNull();

    // A transform throwing during drain must also resolve active waiters instead of stranding them.
    let calls = 0;
    const pThrow = controller.edit(registry, {
      environmentId: envId,
      readBase,
      transform: (cur) => {
        calls += 1;
        if (calls === 2) throw new Error("boom during drain");
        return removeFromRoster(cur, taskRosterKey("a"));
      },
      writeLineup: () => gate.promise,
      writeSettings: () => Promise.resolve(AsyncResult.success(undefined)),
    });
    expect((await pThrow)._tag).toBe("Failure");
  });

  it("serializes reopen_in_lineup with queued edits and never falsely confirms after failed reopen", async () => {
    const controller = createFactoryLineupController();
    const serverBoard = makeBoard(["a"], 4);
    const readBase = () => boardRoster(DEFAULT_FACTORY_ROSTER_SETTINGS, serverBoard);
    const sent: FactoryLineupActionInput[] = [];

    // Reopen fails without readBase; queued remove("a") must still send before: ["a"], after: [].
    const failedReopen =
      Promise.withResolvers<AtomCommandResult<FactoryGraphActionResult, unknown>>();
    const pReopenFail = controller.runExclusive(registry, {
      environmentId: envId,
      run: () => failedReopen.promise,
    });
    const pRemove = controller.edit(registry, {
      environmentId: envId,
      readBase,
      transform: (cur) => removeFromRoster(cur, taskRosterKey("a")),
      writeLineup: (input) => {
        sent.push(input);
        return Promise.resolve(
          AsyncResult.success({
            environmentId: envId,
            nodeId: null,
            lineup: { lineup: input.after, queuePinned: [], lineupSize: 4 },
          }),
        );
      },
      writeSettings: () => Promise.resolve(AsyncResult.success(undefined)),
    });

    failedReopen.resolve(
      AsyncResult.failure(Cause.fail(new FocusRequestError({ status: 409, message: "Not done." }))),
    );
    expect((await pReopenFail)._tag).toBe("Failure");
    expect((await pRemove)._tag).toBe("Success");
    expect(sent).toEqual([
      { environmentId: envId, action: "set_lineup", before: ["a"], after: [] },
    ]);
  });

  it("preserves prior confirmed receipt when a queued follow-up write fails so immediate re-add writes to server", async () => {
    const controller = createFactoryLineupController();
    const staleBoard = makeBoard(["a"], 4);
    const readBase = () => boardRoster(DEFAULT_FACTORY_ROSTER_SETTINGS, staleBoard);
    const refreshSpy = vi.fn();
    const sent: FactoryLineupActionInput[] = [];
    const gates: Array<
      ReturnType<typeof Promise.withResolvers<AtomCommandResult<FactoryGraphActionResult, unknown>>>
    > = [];
    const writeLineup = (input: FactoryLineupActionInput) => {
      sent.push(input);
      const gate = Promise.withResolvers<AtomCommandResult<FactoryGraphActionResult, unknown>>();
      gates.push(gate);
      return gate.promise;
    };

    const pRemove = controller.edit(registry, {
      environmentId: envId,
      readBase,
      transform: (cur) => removeFromRoster(cur, taskRosterKey("a")),
      writeLineup,
      writeSettings: () => Promise.resolve(AsyncResult.success(undefined)),
      onBoardRefresh: refreshSpy,
    });
    const pResize = controller.edit(registry, {
      environmentId: envId,
      readBase,
      transform: (cur) => resizeRoster(cur, 1),
      writeLineup,
      writeSettings: () => Promise.resolve(AsyncResult.success(undefined)),
      onBoardRefresh: refreshSpy,
    });

    // Write #1 (remove "a") succeeds; queued Write #2 (resize 4 -> 5) fails on the server.
    gates[0]!.resolve(
      AsyncResult.success({
        environmentId: envId,
        nodeId: null,
        lineup: { lineup: [], queuePinned: [], lineupSize: 4 },
      }),
    );
    expect((await pRemove)._tag).toBe("Success");
    expect(gates).toHaveLength(2);

    gates[1]!.resolve(
      AsyncResult.failure(
        Cause.fail(new FocusRequestError({ status: 409, message: "Resize rejected." })),
      ),
    );
    expect((await pResize)._tag).toBe("Failure");
    // Rollback must revert only the failed resize (back to size 4) while preserving removed "a".
    expect(registry.get(controller.overlayAtom(envId))).toMatchObject({
      lineup: [],
      lineupSize: 4,
    });

    // Immediate re-add of "a" before the refresh completes MUST send before: [], after: ["a"].
    const pReadd = controller.edit(registry, {
      environmentId: envId,
      readBase,
      transform: (cur) => addToRoster(cur, taskRosterKey("a")),
      writeLineup,
      writeSettings: () => Promise.resolve(AsyncResult.success(undefined)),
      onBoardRefresh: refreshSpy,
    });
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual({
      environmentId: envId,
      action: "set_lineup",
      before: [],
      after: ["a"],
    });
    gates[2]!.resolve(
      AsyncResult.success({
        environmentId: envId,
        nodeId: null,
        lineup: { lineup: ["a"], queuePinned: [], lineupSize: 4 },
      }),
    );
    expect((await pReadd)._tag).toBe("Success");
  });
});
