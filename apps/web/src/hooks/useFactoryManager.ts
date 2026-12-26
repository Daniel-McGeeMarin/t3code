import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isFactoryManagerThread,
  canManageFactory,
  type FactoryManagerCandidate,
  supportsFocus,
} from "@t3tools/client-runtime/state/focus";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FactoryManagerThreadSetting, ServerSettings } from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useRef, useState } from "react";

import { toastManager } from "../components/ui/toast";
import { newThreadId } from "../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  readProjects,
  readThreadShell,
  useThreadShell,
  waitForThreadShell,
} from "../state/entities";
import { focusEnvironment } from "../state/focus";
import { environmentServerConfigsAtom, primaryServerSettingsAtom } from "../state/server";
import { environmentSnapshotAtom } from "../state/shell";
import { environmentThreadShells, threadEnvironment, threadFamilies } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { DEFAULT_INTERACTION_MODE } from "../types";
import { factoryRosterServerAtom, factoryTasksAtom } from "./useFactoryRoster";
import { useScratchProject } from "./useScratchProject";
import { useUpdateEnvironmentSettings } from "./useSettings";

export const factoryManagerLabels = {
  name: "Factory Manager",
  role: "Manager",
  create: "New Factory Manager chat",
  creating: "Creating Factory Manager chat",
  set: "Set as Factory Manager",
  remove: "Remove from Factory Manager",
  createFailed: "Could not create Factory Manager chat",
  noProject: "Add a project on the Factory machine, then try again.",
  noModel: "No provider is ready on the Factory machine.",
  notDelivered: "The chat was created, but it did not reach this client.",
};

type FactoryManagerSlot = FactoryManagerThreadSetting | null;
// The Factory server keeps the slot and is the only one that gives its chat the manager's powers.
const rosterSettingsAtom = Atom.make((get): ServerSettings => {
  const { environmentId } = get(factoryRosterServerAtom);
  const config = environmentId ? get(environmentServerConfigsAtom).get(environmentId) : undefined;
  return config?.settings ?? get(primaryServerSettingsAtom);
}).pipe(Atom.withLabel("web-factory-manager-settings"));

// A write shows at once. It holds only for the settings it was made against, so the server's
// next word always wins and a rejected write cannot return.
const draftAtom = Atom.make<{
  readonly base: ServerSettings;
  readonly next: FactoryManagerSlot;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("web-factory-manager-draft"));

/** The chat in the Factory Manager slot, which the Chats list leaves out. */
export const factoryManagerThreadAtom = Atom.make((get): FactoryManagerSlot => {
  const settings = get(rosterSettingsAtom);
  const draft = get(draftAtom);
  const slot = draft?.base === settings ? draft.next : settings.factoryManagerThread;
  const rosterEnvId = get(factoryRosterServerAtom).environmentId;
  if (!slot || slot.environmentId !== rosterEnvId) return null;
  const thread = get(
    environmentThreadShells.quietThreadShellAtom(scopeThreadRef(slot.environmentId, slot.threadId)),
  );
  if (
    thread &&
    !canManageFactory(
      thread,
      rosterEnvId,
      get(focusEnvironment.servers),
      get(factoryTasksAtom).byThread,
    )
  )
    return null;
  return slot;
}).pipe(Atom.withLabel("web-factory-manager-thread"));

// A cold shell omits older settled chats. Fetch the slotted one without opening history.
export const factoryManagerThreadMountAtom = Atom.make((get) => {
  const slot = get(factoryManagerThreadAtom);
  if (!slot) return null;
  const shell = get(environmentSnapshotAtom(slot.environmentId));
  if (shell && !shell.threads.some((thread) => thread.id === slot.threadId))
    get(threadFamilies.mountAtom(slot.environmentId, slot.threadId, "focus"));
  return null;
}).pipe(Atom.setIdleTTL(0));

const slotLoadingAtom = Atom.make((get) => {
  const slot = get(factoryManagerThreadAtom);
  if (!slot) return false;
  const shell = get(environmentSnapshotAtom(slot.environmentId));
  if (!shell) return true;
  if (shell.threads.some((thread) => thread.id === slot.threadId)) return false;
  return (
    threadFamilyRead(get(threadFamilies.familyAtom(slot.environmentId, slot.threadId))) ===
    "pending"
  );
}).pipe(Atom.withLabel("web-factory-manager-loading"));

function canPromote(thread: FactoryManagerCandidate): boolean {
  return canManageFactory(
    thread,
    appAtomRegistry.get(factoryRosterServerAtom).environmentId,
    appAtomRegistry.get(focusEnvironment.servers),
    appAtomRegistry.get(factoryTasksAtom).byThread,
  );
}

export type FactoryManagerMenuAction = "factory-manager:set" | "factory-manager:remove";

/** The thread menu's Factory Manager entry: promote a chat, or empty the slot it holds. */
export function readFactoryManagerMenuItem(
  thread: FactoryManagerCandidate,
): { readonly id: FactoryManagerMenuAction; readonly label: string } | undefined {
  if (!supportsFocus(appAtomRegistry.get(focusEnvironment.servers))) return undefined;
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  if (isFactoryManagerThread(ref, appAtomRegistry.get(factoryManagerThreadAtom)))
    return { id: "factory-manager:remove", label: factoryManagerLabels.remove };
  return canPromote(thread)
    ? { id: "factory-manager:set", label: factoryManagerLabels.set }
    : undefined;
}

/** Fills and empties the slot. Either way the chat itself is left as it is. */
export function useFactoryManagerActions() {
  const { environmentId: rosterEnvId } = useAtomValue(factoryRosterServerAtom);
  const update = useUpdateEnvironmentSettings(rosterEnvId);
  const write = (next: FactoryManagerSlot) =>
    new Promise<boolean>((resolve) => {
      const change = { base: appAtomRegistry.get(rosterSettingsAtom), next };
      appAtomRegistry.set(draftAtom, change);
      update(
        { factoryManagerThread: next },
        {
          onSaved: () => resolve(true),
          onFailed: () => {
            if (appAtomRegistry.get(draftAtom) === change) appAtomRegistry.set(draftAtom, null);
            resolve(false);
          },
        },
      );
    });
  return {
    rosterEnvId,
    write,
    /** Replaces whichever chat held the slot, which returns to Chats. */
    setFactoryManager: (ref: ScopedThreadRef) => {
      const thread = readThreadShell(ref);
      if (!thread || ref.environmentId !== rosterEnvId || !canPromote(thread))
        return Promise.resolve(false);
      return write({ environmentId: ref.environmentId, threadId: ref.threadId });
    },
    clearFactoryManager: () => write(null),
  };
}

export type FactoryManagerSlotState =
  | { readonly kind: "empty" }
  | { readonly kind: "loading" }
  | { readonly kind: "occupied"; readonly thread: EnvironmentThreadShell };

/** The slot as the sidebar shows it, and the way to fill an empty one with a new chat. */
export function useFactoryManagerSlot() {
  const m = useMessages();
  const slot = useAtomValue(factoryManagerThreadAtom);
  const loading = useAtomValue(slotLoadingAtom);
  const thread = useThreadShell(slot ? scopeThreadRef(slot.environmentId, slot.threadId) : null);
  const { rosterEnvId, write, clearFactoryManager } = useFactoryManagerActions();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();
  const createThread = useAtomCommand(threadEnvironment.create, { reportFailure: false });
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const [creating, setCreating] = useState(false);
  const pending = useRef(false);

  const state: FactoryManagerSlotState = thread
    ? { kind: "occupied", thread }
    : slot && thread === null && loading
      ? { kind: "loading" }
      : { kind: "empty" };

  const failed = (description: string) =>
    toastManager.add({ type: "error", title: factoryManagerLabels.createFailed, description });

  const create = async (environmentId: EnvironmentId): Promise<ScopedThreadRef | null> => {
    const project =
      scratchWorkspaceRootFor(environmentId) !== null
        ? await openScratchProject(environmentId, factoryManagerLabels.createFailed)
        : (readProjects().find(
            (candidate) =>
              candidate.environmentId === environmentId && candidate.archivedAt == null,
          ) ?? null);
    if (!project) {
      // A failed scratch open has already said why.
      if (scratchWorkspaceRootFor(environmentId) === null) failed(factoryManagerLabels.noProject);
      return null;
    }
    const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
    const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
    const providers = config?.providers ?? [];
    const projectSettings = resolveProjectSettings(settings, project.id, project).settings;
    const { selection: modelSelection } = resolveNewThreadModelSelection({
      defaultSelection:
        projectSettings.defaultModelSelection ??
        resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
      fallbackSelection: settings.fallbackModelSelection ?? null,
      providers,
      settings,
      projectId: project.id,
      now: Date.now(),
    });
    if (!modelSelection) {
      failed(factoryManagerLabels.noModel);
      return null;
    }
    const threadId = newThreadId();
    const created = await createThread({
      environmentId,
      input: {
        threadId,
        projectId: project.id,
        title: factoryManagerLabels.name,
        modelSelection,
        runtimeMode: projectSettings.defaultRuntimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        branch: null,
        worktreePath: null,
      },
    });
    if (created._tag === "Failure") {
      if (!isAtomCommandInterrupted(created)) {
        failed(
          thrownErrorMessage(squashAtomCommandFailure(created), m) ??
            factoryManagerLabels.createFailed,
        );
      }
      return null;
    }
    const ref = scopeThreadRef(environmentId, threadId);
    const [saved, delivered] = await Promise.all([write(ref), waitForThreadShell(ref)]);
    if (!saved) {
      // The save said why. Without the slot the new chat is only a stray empty thread.
      void deleteThread({ environmentId, input: { threadId, onlyIfUnused: true } });
      return null;
    }
    if (!delivered) {
      failed(factoryManagerLabels.notDelivered);
      return null;
    }
    return ref;
  };

  return {
    state,
    creating,
    clearFactoryManager,
    /** Creates a normal chat on the Factory server, slots it and opens it ready to type in. */
    createAndSlotFactoryManager: async (open: (ref: ScopedThreadRef) => void) => {
      if (pending.current || !rosterEnvId) return;
      pending.current = true;
      setCreating(true);
      const ref = await create(rosterEnvId).finally(() => {
        pending.current = false;
        setCreating(false);
      });
      if (ref) open(ref);
    },
  };
}
