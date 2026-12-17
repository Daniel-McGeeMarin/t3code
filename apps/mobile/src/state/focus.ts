import { createTaskLinkAtoms } from "@t3tools/client-runtime/state/taskLinks";
import { AsyncResult, Atom } from "effect/reactivity";
import { preferredGraphEnvironment } from "@t3tools/client-runtime/state/focus";
import { mobilePreferencesAtom } from "./preferences";
import { createFocusEnvironmentAtoms } from "@t3tools/client-runtime/state/factory";
import { threadFamilies } from "./threads";
import { environmentSnapshotAtom } from "./shell";
import { connectionAtomRuntime } from "../connection/runtime";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { environmentServerConfigsAtom } from "./server";

export const focusEnvironment = createFocusEnvironmentAtoms(
  connectionAtomRuntime,
  environmentServerConfigsAtom,
  connectedEnvironmentIdsAtom,
  environmentSnapshotAtom,
  threadFamilies.mountAtom,
);

export const defaultGraphEnvironmentAtom = Atom.make((get) => {
  const servers = get(focusEnvironment.servers);
  const configs = get(environmentServerConfigsAtom);
  const result = get(mobilePreferencesAtom);
  const preferences = AsyncResult.isSuccess(result) ? result.value : undefined;
  return preferredGraphEnvironment(
    servers,
    null,
    {
      loadBalancingEnabled: preferences?.loadBalancingEnabled ?? true,
      loadBalancingWeights: preferences?.loadBalancingWeights ?? {},
    },
    configs,
  );
});

export const taskLinks = createTaskLinkAtoms(focusEnvironment, defaultGraphEnvironmentAtom);
