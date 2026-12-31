import { RegistryContext, useAtomMount, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { factoryRosterServer, createFactoryTasksAtom } from "@t3tools/client-runtime/state/focus";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { CommandId, ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FactoryManagerThreadSetting } from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";
import { useContext, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells, threadEnvironment, threadFamilies } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import type { OpenThread } from "../home/HostPressurePill";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { resolveFactoryManagerThread } from "./factoryManager";

/** The new chat's name. A thread title is the user's data, so it is not translated. */
export const FACTORY_MANAGER_TITLE = "Factory Manager";

const noSettings = Atom.make<ServerSettings | null>(null);
const noThread = Atom.make<EnvironmentThreadShell | null>(null);
const noMount = Atom.make(null);

/**
 * A slot change the server has not echoed yet. Every surface reads it, so the slot and the Chats
 * list change together. `base` is the settings it was made over; any newer settings replace it.
 */
const pendingSlotAtom = Atom.make<{
  readonly base: ServerSettings | null;
  readonly next: FactoryManagerThreadSetting | null;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mobile-factory-manager-pending"));

/** True while a new Factory Manager chat is being created, on whichever surface asked for it. */
const creatingAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-factory-manager-creating"),
);

/**
 * `loading` holds the slot while its chat is still being read, so a chat this device has not
 * loaded yet is never taken for a deleted one and replaced.
 */
export type FactoryManagerSlot =
  | { readonly state: "empty" }
  | { readonly state: "loading" }
  | { readonly state: "occupied"; readonly thread: EnvironmentThreadShell };

/** Every Factory task this device knows, including those the board no longer lists. */
export const factoryTasksAtom = createFactoryTasksAtom(
  focusEnvironment,
  defaultGraphEnvironmentAtom,
);

/**
 * The Factory Manager slot: one normal chat kept above the lineup. The slot is a setting on the
 * server that holds the lineup, so every device shows the same chat.
 */
export function useFactoryManager(fallback: EnvironmentId | null) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const preferred = useAtomValue(defaultGraphEnvironmentAtom) ?? fallback;
  const servers = useAtomValue(focusEnvironment.servers);
  const environmentId = factoryRosterServer(servers, preferred)?.environmentId ?? preferred;
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettings,
  );
  const pending = useAtomValue(pendingSlotAtom);
  const saved =
    pending && pending.base === settings ? pending.next : (settings?.factoryManagerThread ?? null);
  const setting = saved?.environmentId === environmentId ? saved : null;
  const context = {
    rosterEnvId: environmentId,
    servers,
    tasks: useAtomValue(factoryTasksAtom).byThread,
  };
  const ref = setting ? scopeThreadRef(setting.environmentId, setting.threadId) : null;
  const shell = useAtomValue(ref ? environmentThreadShells.quietThreadShellAtom(ref) : noThread);
  // A settled chat can be outside the loaded rows. Once asked for, its read stays mounted: letting
  // go of it would drop the row it just delivered.
  const refKey = ref ? `${ref.environmentId}:${ref.threadId}` : null;
  const [coldKey, setColdKey] = useState<string | null>(null);
  if (refKey !== null && shell === null && coldKey !== refKey) setColdKey(refKey);
  const cold = ref !== null && coldKey === refKey;
  useAtomMount(
    cold ? threadFamilies.mountAtom(ref.environmentId, ref.threadId, "factory-manager") : noMount,
  );
  const read = useAtomValue(
    cold ? threadFamilies.familyAtom(ref.environmentId, ref.threadId) : noMount,
  );
  const creating = useAtomValue(creatingAtom);
  const thread = resolveFactoryManagerThread(shell, context);
  const slot: FactoryManagerSlot = thread
    ? { state: "occupied", thread }
    : // Only a settled read proves the chat is gone. An archived or Factory thread is already known.
      ref !== null && shell === null && (read === null || threadFamilyRead(read) !== "settled")
      ? { state: "loading" }
      : { state: "empty" };

  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "factory manager update",
    reportFailure: true,
  });
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });
  const createThread = useAtomCommand(threadEnvironment.create, { reportFailure: false });
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });

  const write = async (next: FactoryManagerThreadSetting | null): Promise<boolean> => {
    if (!environmentId) return false;
    const change = {
      base: registry.get(serverEnvironment.settingsValueAtom(environmentId)),
      next,
    };
    registry.set(pendingSlotAtom, change);
    const result = await update({
      environmentId,
      input: { patch: { factoryManagerThread: next } },
    });
    if (result._tag === "Success") return true;
    // A later change may have replaced this one; only this one is undone.
    if (registry.get(pendingSlotAtom) === change) registry.set(pendingSlotAtom, null);
    return false;
  };

  const alertFailure = (
    failure: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
    fallbackMessage: string,
  ) => {
    if (isAtomCommandInterrupted(failure)) return;
    const error = squashAtomCommandFailure(failure);
    Dialog.alert(
      gt`Factory Manager chat not started`,
      errorDisplayMessage(error, m) ?? fallbackMessage,
    );
  };

  const createAndSlot = async (target: EnvironmentId, onOpen: OpenThread): Promise<boolean> => {
    const scratch = await openScratch({ environmentId: target, input: {} });
    if (scratch._tag === "Failure") {
      alertFailure(scratch, gt`This machine cannot start threads without a project.`);
      return false;
    }
    const project = scratch.value;
    const config = registry.get(serverEnvironment.configValueAtom(target));
    const modelSelection = scheduledTaskDefaultModel(config, project);
    if (modelSelection === null) {
      Dialog.alert(
        gt`Factory Manager chat not started`,
        gt`No model is available on this machine.`,
      );
      return false;
    }
    const threadId = ThreadId.make(uuidv4());
    const created = await createThread({
      environmentId: target,
      input: {
        commandId: CommandId.make(uuidv4()),
        creationSource: "mobile",
        threadId,
        projectId: project.id,
        title: FACTORY_MANAGER_TITLE,
        modelSelection,
        runtimeMode: resolveProjectSettings(
          config?.settings ?? DEFAULT_SERVER_SETTINGS,
          project.id,
          project,
        ).settings.defaultRuntimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: new Date().toISOString(),
      },
    });
    if (created._tag === "Failure") {
      alertFailure(created, gt`Could not create the chat.`);
      return false;
    }
    // The slot shows the chat only once its row is here; opening it does not need the row.
    if (!(await write({ environmentId: target, threadId }))) {
      // The chat never reached the slot, so a retry would leave an empty copy in Chats.
      void deleteThread({ environmentId: target, input: { threadId, onlyIfUnused: true } });
      return false;
    }
    onOpen({ environmentId: target, threadId });
    return true;
  };

  /** Creates a normal chat with no project, puts it in the slot and opens it. */
  const createAndSlotFactoryManager = (onOpen: OpenThread): Promise<boolean> => {
    // The atom is read here, not from the render, so a second tap in the same frame is refused.
    if (!environmentId || registry.get(creatingAtom)) return Promise.resolve(false);
    registry.set(creatingAtom, true);
    // React Compiler cannot compile `try…finally`; the promise releases the flag either way.
    return createAndSlot(environmentId, onOpen).finally(() => registry.set(creatingAtom, false));
  };

  return {
    /** The server that holds the slot, or null while no Factory server is known. */
    environmentId,
    /** The slot as saved, including a change still on its way to the server. */
    setting: shell && !thread ? null : setting,
    context,
    slot,
    busy: creating,
    /** Puts a normal chat in the slot. A Factory task thread is refused. */
    setFactoryManager: (target: ScopedThreadRef) => {
      const row = registry.get(environmentThreadShells.threadShellAtom(target));
      if (!resolveFactoryManagerThread(row, context)) return;
      void write({ environmentId: target.environmentId, threadId: target.threadId });
    },
    /** Empties the slot. The chat itself stays, and returns to Chats. */
    clearFactoryManager: () => void write(null),
    createAndSlotFactoryManager,
  } as const;
}
export type FactoryManagerControls = ReturnType<typeof useFactoryManager>;
