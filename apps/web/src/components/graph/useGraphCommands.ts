import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { focusEnvironment } from "../../state/focus";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import type { GraphCommands } from "./GraphControls";

export function useGraphCommands(
  environmentId: EnvironmentId,
  readOnly: boolean,
  onConflict?: () => void,
): GraphCommands {
  const gt = useGT();
  const action = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const submit: GraphCommands["submit"] = async (input) => {
    if (inFlight.current || readOnly || input.environmentId !== environmentId) return null;
    inFlight.current = true;
    setBusy(true);
    const result = await action({ environmentId, input });
    inFlight.current = false;
    setBusy(false);
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      if (isFocusRequestError(failure) && failure.status === 409) onConflict?.();
      toastManager.add({
        type: "error",
        title: gt`Couldn’t confirm the task update`,
        description: isFocusRequestError(failure)
          ? failure.message
          : gt`Refresh Factory before trying again.`,
      });
    }
    return null;
  };
  const dismissEmergency = async (taskId: string, dismissed = true) =>
    (await submit({ environmentId, action: "dismiss_emergency", taskId, dismissed })) !== null;
  return { environmentId, busy, readOnly, submit, dismissEmergency };
}
