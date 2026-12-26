import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import { decisionNote, decisionSummary } from "@t3tools/client-runtime/state/focus";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  DECISION_NOTE_MAX_LENGTH,
  type FactoryOpsAction,
  type FocusItem,
} from "@t3tools/contracts/factory";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";

type DecisionOption = FocusItem["options"][number];

export interface ThreadDecisionDraft {
  /** The composer's text. A plan or review answer that starts, ships or replans takes it as its note. */
  readonly text: string;
  /** The server accepted an answer carrying `submitted`, the draft text exactly as it was sent. */
  readonly onSubmitted: (submitted: string) => void;
}

export function useThreadDecision(
  item: FocusItem,
  enabled: boolean,
  answer: (input: FactoryOpsAction) => Promise<AtomCommandResult<unknown, unknown>>,
  draft?: ThreadDecisionDraft,
) {
  const gt = useGT();
  const m = useMessages();
  const draftText = draft?.text ?? "";
  const summary = decisionSummary(item, m, draftText.trim().length > 0);
  // A plan has one answer and nothing to read, so it never expands.
  const plan = item.kind === "send_to_work";
  const [expanded, setExpanded] = useState(false);
  const [choice, setChoice] = useState<DecisionOption | null>(null);
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"ready" | "saving" | "saved">("ready");
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const disabled = !enabled || state !== "ready";
  const send = async (option: DecisionOption) => {
    if (disabled || inFlight.current || (option.requireReason && !reason.trim())) return;
    const note = decisionNote(item, option.id, draftText);
    // The server rejects a longer note, so say why before sending instead of failing vaguely after.
    if (note && note.length > DECISION_NOTE_MAX_LENGTH) {
      setExpanded(true);
      setError(
        gt`This note is too long to send with your answer. Shorten it, or send it as a message first.`,
      );
      return;
    }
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
      ...(note ? { note } : {}),
      ...(option.requireReason ? { reason: reason.trim() } : {}),
    });
    inFlight.current = false;
    if (result._tag === "Success") {
      if (note) draft?.onSubmitted(draftText);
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
    plan,
    expanded: plan ? choice !== null || error !== null : expanded,
    toggle: () => setExpanded(!expanded),
    quickActions: choice || state === "saved" || (expanded && !plan) ? [] : summary.actions,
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
