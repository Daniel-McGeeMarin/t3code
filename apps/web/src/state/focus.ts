import { createFocusEnvironmentAtoms } from "@t3tools/client-runtime/state/factory";
import { buildEmergencyThreadDisplayIndex } from "@t3tools/client-runtime/state/factory-board";
import {
  createFactoryTasksAtom,
  preferredGraphEnvironment,
} from "@t3tools/client-runtime/state/focus";
import { createTaskLinkAtoms } from "@t3tools/client-runtime/state/taskLinks";
import * as Atom from "effect/reactivity/Atom";
import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { threadFamilies } from "./threads";
import { environmentSnapshotAtom } from "./shell";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";
import { environmentServerConfigsAtom } from "./server";

export const focusEnvironment = createFocusEnvironmentAtoms(
  connectionAtomRuntime,
  environmentServerConfigsAtom,
  environmentSummaries.connectedEnvironmentIdsAtom,
  environmentSnapshotAtom,
  threadFamilies.mountAtom,
);

const graphSettingsAtom = Atom.make((get) => {
  get.addFinalizer(subscribeClientSettings(() => get.setSelf(getClientSettings())));
  return getClientSettings();
});

export const defaultGraphEnvironmentAtom = Atom.make((get) =>
  preferredGraphEnvironment(
    get(focusEnvironment.servers),
    get(primaryEnvironmentIdAtom),
    get(graphSettingsAtom),
    get(environmentServerConfigsAtom),
  ),
);

export const factoryTasksAtom = createFactoryTasksAtom(
  focusEnvironment,
  defaultGraphEnvironmentAtom,
);

/** What to call every chat working an emergency, by `threadKey`. One pass per update serves all rows. */
export const emergencyThreadDisplaysAtom = Atom.make((get) =>
  buildEmergencyThreadDisplayIndex(get(focusEnvironment.servers), get(factoryTasksAtom)),
).pipe(Atom.withLabel("web-emergency-thread-displays"));

export const taskLinks = createTaskLinkAtoms(focusEnvironment, defaultGraphEnvironmentAtom);
