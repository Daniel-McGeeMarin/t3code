import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import { decisionSummary } from "@t3tools/client-runtime/state/focus";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { FactoryOpsAction, FocusItem } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";

type DecisionOption = FocusItem["options"][number];

export function useThreadDecision(
  item: FocusItem,
  enabled: boolean,
  answer: (input: FactoryOpsAction) => Promise<AtomCommandResult<unknown, unknown>>,
) {
  const gt = useGT();
  const m = useMessages();
  const summary = decisionSummary(item, m);
  const [expanded, setExpanded] = useState(false);
  const [choice, setChoice] = useState<DecisionOption | null>(null);
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"ready" | "saving" | "saved">("ready");
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const disabled = !enabled || state !== "ready";
  const send = async (option: DecisionOption) => {
    if (disabled || inFlight.current || (option.requireReason && !reason.trim())) return;
    const { environmentId, threadId, id, revision } = item;
    setError(null);
    setState("saving");
    inFlight.current = true;
    const result = await answer({
      environmentId,
      threadId,
      id,
      revision,
      optionId: option.id,
      ...(option.requireReason ? { reason: reason.trim() } : {}),
    });
    inFlight.current = false;
    if (result._tag === "Success") {
      setState("saved");
      return;
    }
    setExpanded(true);
    const failure = squashAtomCommandFailure(result);
    setState("ready");
    setError(isFocusRequestError(failure) ? failure.message : gt`Couldn’t confirm your response.`);
  };
  const choose = (option: DecisionOption) => {
    if (disabled || inFlight.current) return;
    if (option.requireReason) {
      setExpanded(true);
      setChoice(option);
      setError(null);
    } else return send(option);
  };
  return {
    title: summary.title,
    options: summary.options,
    description: summary.description,
    expanded,
    toggle: () => setExpanded(!expanded),
    quickActions: expanded || choice || state === "saved" ? [] : summary.actions,
    choice,
    reason,
    setReason,
    state,
    disabled,
    error,
    choose,
    confirm: () => choice && send(choice),
    cancel: () => {
      setChoice(null);
      setReason("");
      setError(null);
    },
  };
}
