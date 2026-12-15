import { useAtomValue } from "@effect/atom-react";
import {
  addToRoster,
  fillEmptyRosterSlots,
  removeFromRoster,
  resizeRoster,
  type FocusRoster,
} from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  DEFAULT_FACTORY_ROSTER_SETTINGS,
  type FactoryRosterSettings,
} from "@t3tools/contracts/settings";
import { Atom } from "effect/reactivity";
import { useState } from "react";

import { focusEnvironment } from "../../state/focus";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

const noSettings = Atom.make(null);

/**
 * The synced Factory lineup, read from one server and saved to every live one.
 * An edit shows at once and falls back if a save fails.
 */
export function useFactoryRoster(environmentId: EnvironmentId | null) {
  const servers = useAtomValue(focusEnvironment.servers);
  const saved =
    useAtomValue(environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettings)
      ?.factoryRoster ?? DEFAULT_FACTORY_ROSTER_SETTINGS;
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "factory lineup update",
    reportFailure: true,
  });
  const [draft, setDraft] = useState<{
    readonly base: FactoryRosterSettings;
    readonly next: FactoryRosterSettings;
  } | null>(null);
  const settings = draft?.base === saved ? draft.next : saved;
  const write = (next: FactoryRosterSettings) => {
    setDraft({ base: saved, next });
    const targets = new Set(
      servers.filter((server) => server.status === "live").map((server) => server.environmentId),
    );
    if (environmentId) targets.add(environmentId);
    void Promise.all(
      [...targets].map((target) =>
        update({ environmentId: target, input: { patch: { factoryRoster: next } } }),
      ),
    ).then((results) => {
      if (results.some((result) => result._tag === "Failure")) setDraft(null);
    });
  };
  return {
    settings,
    add: (key: string) => write(addToRoster(settings, key)),
    remove: (key: string) => write(removeFromRoster(settings, key)),
    /** Shrinking a full lineup benches its trailing members, so pass the live one. */
    resize: (delta: 1 | -1, roster: FocusRoster | null) =>
      write(resizeRoster(settings, delta, roster ? [...roster.keys] : [])),
    fill: () => write(fillEmptyRosterSlots(settings)),
  };
}
export type FactoryRosterControls = ReturnType<typeof useFactoryRoster>;
