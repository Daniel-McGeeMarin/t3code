import { useAtomValue } from "@effect/atom-react";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FactoryGraphAction } from "@t3tools/contracts/factory";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { focusEnvironment } from "../../state/focus";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

type Action =
  | Extract<
      FactoryGraphAction,
      {
        action:
          | "wake_task"
          | "reply_task"
          | "dismiss_emergency"
          | "alarm_action"
          | "resolve_override"
          | "intervene_task"
          | "reopen_in_lineup"
          | "set_autonomy";
      }
    >
  | {
      readonly action: "park" | "unpark" | "done";
      readonly environmentId: EnvironmentId;
      readonly nodeId: string;
      readonly expectedRevision?: number;
    };

export function useFactoryAction(environmentId: EnvironmentId) {
  const gt = useGT();
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const live = useAtomValue(focusEnvironment.servers, (servers) =>
    servers.some((server) => server.environmentId === environmentId && server.status === "live"),
  );
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const submit = async (input: Action) => {
    if (pending.current || input.environmentId !== environmentId) return false;
    const server = appAtomRegistry
      .get(focusEnvironment.servers)
      .find((s) => s.environmentId === environmentId);
    if (
      server?.status !== "live" ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      Dialog.alert(gt`Reconnect with operator access to update Factory.`);
      return false;
    }
    pending.current = true;
    setBusy(true);
    const result = await command({ environmentId, input }).finally(() => {
      pending.current = false;
      setBusy(false);
    });
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        isFocusRequestError(error)
          ? error.message
          : gt`Couldn’t confirm the task update. Check Factory.`,
      );
    }
    return false;
  };
  return { readOnly: !operate || !live, busy, submit };
}
