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
