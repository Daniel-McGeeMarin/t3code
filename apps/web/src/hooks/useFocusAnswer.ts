import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { FocusItem } from "@t3tools/contracts/factory";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { focusEnvironment } from "../state/focus";
import { useAtomCommand } from "../state/use-atom-command";

type Choice = FocusItem["options"][number];

/**
 * Answers one request outside its chat. Mount it keyed by the request's
 * revision, so a changed request starts from a clean state.
 */
export function useFocusAnswer(item: FocusItem, enabled: boolean) {
  const gt = useGT();
  const answer = useAtomCommand(focusEnvironment.answer, { reportFailure: false });
  const inFlight = useRef(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"ready" | "saving" | "saved">("ready");
  const [error, setError] = useState<string | null>(null);
  const disabled = !enabled || state !== "ready";
  const send = async (option: Choice) => {
    if (disabled || inFlight.current || (option.requireReason && !reason.trim())) return;
    inFlight.current = true;
    setState("saving");
    setError(null);
    const { environmentId, threadId, id, revision } = item;
    const result = await answer({
      environmentId,
      input: {
        environmentId,
        threadId,
        id,
        revision,
        optionId: option.id,
        ...(option.requireReason ? { reason: reason.trim() } : {}),
      },
    });
    inFlight.current = false;
    if (result._tag === "Success") {
      setState("saved");
      return;
    }
    setState("ready");
    const failure = squashAtomCommandFailure(result);
    setError(
      isFocusRequestError(failure)
        ? failure.message
        : gt`Couldn’t confirm the response. Check the latest request before trying again.`,
    );
  };
  return {
    state,
    error,
    choice,
    reason,
    setReason,
    disabled,
    /** One tap answers. A choice that needs a reason asks for it first. */
    choose: (option: Choice) => {
      if (disabled || inFlight.current) return;
      if (!option.requireReason) return void send(option);
      setChoice(option);
      setError(null);
    },
    confirm: () => (choice ? void send(choice) : undefined),
    cancel: () => {
      setChoice(null);
      setReason("");
      setError(null);
    },
  };
}
