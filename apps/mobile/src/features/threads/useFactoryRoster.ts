import { useAtomValue } from "@effect/atom-react";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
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
  rosterWrite,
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
import type { EnvironmentId } from "@t3tools/contracts";
import {
  DEFAULT_FACTORY_ROSTER_SETTINGS,
  MAX_FACTORY_ROSTER_SIZE,
  type FactoryRosterSettings,
} from "@t3tools/contracts/settings";
import { Atom } from "effect/reactivity";
import { useMemo, useState } from "react";

import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { serverEnvironment } from "../../state/server";
import { steadyFocusThreadShellsAtom } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

const noSettings = Atom.make(null);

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
  const preferred = useAtomValue(defaultGraphEnvironmentAtom) ?? fallback;
  const servers = useAtomValue(focusEnvironment.servers);
  const server = factoryRosterServer(servers, preferred);
  const environmentId = server?.environmentId ?? preferred;
  const local =
    useAtomValue(environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettings)
      ?.factoryRoster ?? DEFAULT_FACTORY_ROSTER_SETTINGS;
  const board = server?.board;
  const saved = useMemo(() => boardRoster(local, board), [local, board]);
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
  const [draft, setDraft] = useState<{
    readonly base: FactoryRosterSettings;
    readonly next: FactoryRosterSettings;
  } | null>(null);
  const settings = resolveFactoryRoster(draft?.base === saved ? draft.next : saved, servers);
  const write = (next: FactoryRosterSettings, onSaved?: () => void) => {
    if (!environmentId) return;
    setDraft({ base: saved, next });
    const settle = (result: { readonly _tag: string }) => {
      if (result._tag !== "Success") setDraft(null);
      else onSaved?.();
    };
    const target = rosterWrite(environmentId, settings, next);
    if (target.kind === "lineup") {
      void graphAction({ environmentId, input: target.input }).then(settle);
      return;
    }
    void update({ environmentId, input: { patch: target.patch } }).then(settle);
  };
  return {
    settings,
    add: (key: string) => write(addToRoster(settings, key)),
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
      if (settings.locked.includes(key)) return { ok: true };
      const next = readdToRoster(settings, key);
      if (next === settings) return { ok: false, message: LINEUP_FULL_MESSAGE };
      // The lineup is saved on the roster's server. The task is revived on the Factory that owns it.
      const rosterEnvId = environmentId;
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
      setDraft({ base: saved, next });
      const target = rosterWrite(rosterEnvId, settings, next);
      const result =
        target.kind === "settings"
          ? await quietUpdate({ environmentId: rosterEnvId, input: { patch: target.patch } })
          : await graphAction({ environmentId: rosterEnvId, input: target.input });
      if (result._tag === "Success") return { ok: true };
      setDraft(null);
      return readdFailure(result);
    },
    /** `onSaved` runs once the server confirms the change, such as settling an unlocked chat. */
    remove: (key: string, onSaved?: () => void) => write(removeFromRoster(settings, key), onSaved),
    pinToQueue: (key: string) => write(pinToQueueTop(settings, key)),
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
      if (settings.queuePinned?.includes(key)) write(unpinFromQueue(settings, key));
    },
    resize: (delta: 1 | -1) => write(resizeRoster(settings, delta)),
    fill: (queue: readonly FocusRow[]) => write(fillRoster(settings, queue)),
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
    canFill: roster.emptySlots > 0 && queue.length > 0,
    fill: () => controls.fill(queue),
  };
}
export type FactoryLineupControls = ReturnType<typeof useFactoryLineup>;
