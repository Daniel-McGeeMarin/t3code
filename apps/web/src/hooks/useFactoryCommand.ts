import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { FactoryGraphAction } from "@t3tools/contracts/factory";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { toastManager } from "../components/ui/toast";
import { focusEnvironment } from "../state/focus";
import { useAtomCommand } from "../state/use-atom-command";

/**
 * Sends one Factory action from outside the graph page and reports a failure as a toast.
 * A second call while one is in flight is dropped, so a double click cannot answer twice.
 */
export function useFactoryCommand() {
  const gt = useGT();
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const submit = async (input: FactoryGraphAction) => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    const result = await command({ environmentId: input.environmentId, input });
    pending.current = false;
    setBusy(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Couldn’t confirm the task update`,
        description: isFocusRequestError(failure)
          ? failure.message
          : gt`Check the latest graph before trying again.`,
      });
    }
    return false;
  };
  return { busy, submit };
}
