import {
  isFactoryManagerThread,
  canManageFactory,
  type FactoryManagerCandidate,
  type FactoryTaskEntry,
  type FocusServer,
} from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryManagerThreadSetting } from "@t3tools/contracts/settings";
import type { MenuAction } from "@react-native-menu/menu";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export interface FactoryManagerContext {
  readonly rosterEnvId: EnvironmentId | null;
  readonly servers: readonly FocusServer[];
  readonly tasks: ReadonlyMap<string, FactoryTaskEntry>;
}

export function resolveFactoryManagerThread<T extends FactoryManagerCandidate>(
  thread: T | null | undefined,
  { rosterEnvId, servers, tasks }: FactoryManagerContext,
): T | null {
  return thread && canManageFactory(thread, rosterEnvId, servers, tasks) ? thread : null;
}

export type FactoryManagerRowAction = "set" | "remove";

/** What a thread row's menu offers for the slot. Factory task threads never get the slot. */
export function factoryManagerRowAction(input: {
  /** The Factory is reachable, so the slot exists. */
  readonly supported: boolean;
  readonly thread: FactoryManagerCandidate;
  readonly context: FactoryManagerContext;
  readonly managerThread: FactoryManagerThreadSetting | null;
}): FactoryManagerRowAction | undefined {
  const { thread } = input;
  if (!input.supported || !resolveFactoryManagerThread(thread, input.context)) return undefined;
  return isFactoryManagerThread(
    { environmentId: thread.environmentId, threadId: thread.id },
    input.managerThread,
  )
    ? "remove"
    : "set";
}

export const FACTORY_MANAGER_MENU_ID = "factory-manager";

/** The row menu's entry for the slot, or none when the row cannot take it. */
export function factoryManagerMenuItems(
  action: FactoryManagerRowAction | undefined,
  resolve: MessageResolver = mSource,
): MenuAction[] {
  if (!action) return [];
  return [
    action === "set"
      ? {
          id: FACTORY_MANAGER_MENU_ID,
          title: resolve(msg("Set as Factory Manager")),
          image: "person.crop.circle",
        }
      : {
          id: FACTORY_MANAGER_MENU_ID,
          title: resolve(msg("Remove from Factory Manager")),
          image: "xmark",
        },
  ];
}
