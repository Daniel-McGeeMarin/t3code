import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  applyLineupOverlayToRoster,
  isFocusRequestError,
  type FactoryLineupOverlay,
} from "@t3tools/client-runtime/state/factory";
import {
  addToRoster,
  boardRoster,
  factoryRosterServer,
  fillRoster,
  pinToQueueTop,
  readdToRoster,
  removeFromRoster,
  resizeRoster,
  resolveFactoryRoster,
  selectFocus,
  taskRosterKey,
  unpinFromQueue,
  type FocusLineupHistoryRow,
  type FocusRow,
} from "@t3tools/client-runtime/state/focus";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_FACTORY_ROSTER_SETTINGS,
  MAX_FACTORY_ROSTER_SIZE,
  type FactoryRosterSettings,
} from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useContext, useMemo, useState } from "react";

import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { serverEnvironment } from "../../state/server";
import { steadyFocusThreadShellsAtom } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

const noSettings = Atom.make(null);
const noOverlay = Atom.make<FactoryLineupOverlay | null>(null);

// Fork-specific Factory messages stay in English, so they skip the message catalog.
export const LINEUP_FULL_MESSAGE = `The lineup is full at ${MAX_FACTORY_ROSTER_SIZE} tasks. Remove one, then re-add this task.`;
const READD_RETRY_MESSAGE = "Refresh Factory and try again.";

/** Whether a task went back into the lineup, and what to tell the user when it did not. */
export type FactoryReaddResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/** The server's own words for a refusal. Anything else gets one plain next step. */
function readdFailure(result: AtomCommandResult<unknown, unknown>): FactoryReaddResult {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result))
    return { ok: false, message: READD_RETRY_MESSAGE };
  const failure = squashAtomCommandFailure(result);
  return {
    ok: false,
    message: isFocusRequestError(failure) ? failure.message : READD_RETRY_MESSAGE,
  };
}

export function useFactoryRoster(fallback: EnvironmentId | null) {
  const registry = useContext(RegistryContext);
  const preferred = useAtomValue(defaultGraphEnvironmentAtom) ?? fallback;
  const servers = useAtomValue(focusEnvironment.servers);
  const server = factoryRosterServer(servers, preferred);
  const environmentId = server?.environmentId ?? preferred;
  const local =
    useAtomValue(environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettings)
      ?.factoryRoster ?? DEFAULT_FACTORY_ROSTER_SETTINGS;
  const overlay = useAtomValue(
    environmentId ? focusEnvironment.lineup.overlayAtom(environmentId) : noOverlay,
  );
  const board = server?.board;
  const saved = useMemo(
    () => applyLineupOverlayToRoster(boardRoster(local, board), overlay),
    [local, board, overlay],
  );
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "factory lineup update",
    reportFailure: true,
  });
  const graphAction = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  // A re-add reports its own failure on the row that asked for it.
  const quietUpdate = useAtomCommand(serverEnvironment.updateSettings, {
    label: "factory lineup re-add",
    reportFailure: false,
  });
  const settings = resolveFactoryRoster(saved, servers);
  const readConfirmedSettings = (targetEnvId: EnvironmentId) => {
    const liveServers = registry.get(focusEnvironment.servers);
    const rawBoardAtom = focusEnvironment.board?.(targetEnvId);
    const rawBoard = rawBoardAtom
      ? Option.getOrNull(AsyncResult.value(registry.get(rawBoardAtom)))
      : factoryRosterServer(liveServers, targetEnvId)?.board;
    const liveLocal =
      registry.get(serverEnvironment.settingsValueAtom(targetEnvId))?.factoryRoster ??
      DEFAULT_FACTORY_ROSTER_SETTINGS;
    return resolveFactoryRoster(boardRoster(liveLocal, rawBoard), liveServers);
  };
  const readLiveSettings = (targetEnvId: EnvironmentId) => {
    const liveOverlay = registry.get(focusEnvironment.lineup.overlayAtom(targetEnvId));
    return applyLineupOverlayToRoster(readConfirmedSettings(targetEnvId), liveOverlay);
  };
  const edit = (
    transform: (current: FactoryRosterSettings) => FactoryRosterSettings,
    options?: { readonly quietSettings?: boolean; readonly onSaved?: () => void },
  ) => {
    if (!environmentId) return Promise.resolve(AsyncResult.success(undefined));
    const runUpdate = options?.quietSettings ? quietUpdate : update;
    return focusEnvironment.lineup
      .edit(registry, {
        environmentId,
        readBase: () => readConfirmedSettings(environmentId),
        transform,
        writeLineup: (input) => graphAction({ environmentId, input }),
        writeSettings: (patch) => runUpdate({ environmentId, input: { patch } }),
        onBoardRefresh: () => focusEnvironment.refreshBoardAndGraph?.(registry, environmentId),
      })
      .then((result) => {
        if (result._tag === "Success") options?.onSaved?.();
        return result;
      });
  };
  return {
    settings,
    add: (key: string) => {
      void edit((current) => addToRoster(current, key));
    },
    /**
     * Puts a task that left the lineup back in it, growing the lineup by one seat when it is
     * full. A parked or trashed task is brought back to the board first. Resolves only once the
     * server has answered, so a refusal is never reported as a success.
     */
    readd: async (
      nodeId: string,
      options?: {
        state?: FocusLineupHistoryRow["state"];
        environmentId?: EnvironmentId;
        revision?: number | string | null;
      },
    ): Promise<FactoryReaddResult> => {
      const key = taskRosterKey(nodeId);
      const rosterEnvId = environmentId;
      const initial = rosterEnvId ? readLiveSettings(rosterEnvId) : settings;
      const inFlight = rosterEnvId
        ? focusEnvironment.lineup.isInFlight(registry, rosterEnvId)
        : false;
      if (!inFlight && initial.locked.includes(key)) return { ok: true };
      if (!initial.locked.includes(key) && readdToRoster(initial, key) === initial) {
        return { ok: false, message: LINEUP_FULL_MESSAGE };
      }
      // The lineup is saved on the roster's server. The task is revived on the Factory that owns it.
      const reviveEnvId = options?.environmentId ?? rosterEnvId;
      if (!rosterEnvId || !reviveEnvId) return { ok: false, message: READD_RETRY_MESSAGE };
      const expectedRevision =
        typeof options?.revision === "number" ? { expectedRevision: options.revision } : {};
      // Trashed returns to Parked, and Parked returns to the board. The second step follows
      // the first one's new revision, so it sends none.
      const revive =
        options?.state === "trashed"
          ? ([{ action: "restore", ...expectedRevision }, { action: "unpark" }] as const)
          : options?.state === "parked"
            ? ([{ action: "unpark", ...expectedRevision }] as const)
            : [];
      for (const step of revive) {
        const result = await graphAction({
          environmentId: reviveEnvId,
          input: { environmentId: reviveEnvId, nodeId, ...step },
        });
        if (result._tag !== "Success") return readdFailure(result);
      }
      const liveAfterRevive = readLiveSettings(rosterEnvId);
      if (
        !focusEnvironment.lineup.isInFlight(registry, rosterEnvId) &&
        liveAfterRevive.locked.includes(key)
      ) {
        return { ok: true };
      }
      if (
        !liveAfterRevive.locked.includes(key) &&
        readdToRoster(liveAfterRevive, key) === liveAfterRevive
      ) {
        return { ok: false, message: LINEUP_FULL_MESSAGE };
      }
      const result = await edit((current) => readdToRoster(current, key), { quietSettings: true });
      if (result._tag === "Success") return { ok: true };
      return readdFailure(result);
    },
    /** `onSaved` runs once the server confirms the change, such as settling an unlocked chat. */
    remove: (key: string, onSaved?: () => void) => {
      void edit((current) => removeFromRoster(current, key), onSaved ? { onSaved } : undefined);
    },
    pinToQueue: (key: string) => {
      void edit((current) => pinToQueueTop(current, key));
    },
    /** A Check-In promotion also pins a task. Pass it to clear that pin at its source. */
    unpinFromQueue: async (
      key: string,
      promotion?: { environmentId: EnvironmentId; expectedRevision?: number },
    ) => {
      if (promotion) {
        const result = await graphAction({
          environmentId: promotion.environmentId,
          input: { ...promotion, action: "clear_queue", nodeId: key.slice("node:".length) },
        });
        if (result._tag !== "Success") return;
      }
      void edit((current) =>
        current.queuePinned?.includes(key) ? unpinFromQueue(current, key) : current,
      );
    },
    resize: (delta: 1 | -1) => {
      void edit((current) => resizeRoster(current, delta));
    },
    fill: (queue: readonly FocusRow[]) => {
      void edit((current) => fillRoster(current, queue));
    },
  };
}

/** The lineup across every Factory chat and task, for surfaces outside the thread list. */
export function useFactoryLineup(environmentId: EnvironmentId | null) {
  const controls = useFactoryRoster(environmentId);
  const servers = useAtomValue(focusEnvironment.servers);
  const threads = useAtomValue(steadyFocusThreadShellsAtom);
  // Only snooze wake-ups read the clock, and the thread list owns those.
  const [now] = useState(() => new Date().toISOString());
  const view = selectFocus({ servers, threads, roster: controls.settings, now });
  const { roster } = view;
  const rows = view.shelves.now.rows;
  // One entry per filled slot, in slot order. A member outside this client's reach has no row.
  const members = [...roster.keys].map((key) => ({
    key,
    row: rows.find((row) => row.rosterKey === key),
  }));
  const queue = view.shelves.waiting.rows;
  return {
    ...controls,
    roster,
    members,
    /** What has held a slot and left it, most recently active first. */
    history: view.lineupHistory,
    /** What would take the next free slot, pinned rows first. */
    queue,
    canFill: roster.emptySlots > 0 && queue.length > 0,
    fill: () => controls.fill(queue),
  };
}
export type FactoryLineupControls = ReturnType<typeof useFactoryLineup>;
