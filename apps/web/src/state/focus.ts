import { createFocusEnvironmentAtoms } from "@t3tools/client-runtime/state/factory";
import { preferredGraphEnvironment } from "@t3tools/client-runtime/state/focus";
import { createTaskLinkAtoms } from "@t3tools/client-runtime/state/taskLinks";
import { Atom } from "effect/reactivity";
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

export const taskLinks = createTaskLinkAtoms(focusEnvironment, defaultGraphEnvironmentAtom);
