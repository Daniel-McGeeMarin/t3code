import { useAtomValue } from "@effect/atom-react";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import type { CustomerWatchItem } from "@t3tools/client-runtime/state/war-room";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRef, useState } from "react";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { useAtomCommand } from "../../state/use-atom-command";

export type IncidentAction = "incident_chat" | "dismiss_incident" | "silence_incident";

export interface IncidentActionFailure {
  readonly generation: string;
  readonly action: IncidentAction;
  /** What the server said, when it gave a reason. */
  readonly detail: string | null;
}

/** Only an incident that can still be ringing someone offers to go quiet. */
export function incidentCanRing({ phase, verdict, incident }: CustomerWatchItem) {
  return (
    phase !== "closed" &&
    (phase === "active_fire" || verdict === "needs_human" || (incident.activeAlarms ?? 0) > 0)
  );
}

export function useIncidentActions() {
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const preferred = useAtomValue(defaultGraphEnvironmentAtom);
  const pending = useRef(false);
  const [busy, setBusy] = useState<IncidentAction | null>(null);
  const [failure, setFailure] = useState<IncidentActionFailure | null>(null);
  const [silenced, setSilenced] = useState<string | null>(null);
  const environmentFor = (item: CustomerWatchItem) =>
    preferred && item.replicas.includes(preferred) ? preferred : item.environmentId;
  // Any live machine that sees the incident can reach the pager to quiet its siren.
  const silenceEnvironmentFor = (item: CustomerWatchItem) =>
    preferred && item.replicas.includes(preferred)
      ? preferred
      : (item.replicas[0] ?? item.environmentId);
  const submit = async (
    item: CustomerWatchItem,
    action: IncidentAction,
    onOpen?: (ref: ScopedThreadRef) => void,
  ) => {
    // A stale card cannot vouch for its evidence. Silencing a siren needs none.
    if (pending.current || (item.stale && action !== "silence_incident")) return;
    const environmentId =
      action === "incident_chat"
        ? environmentFor(item)
        : action === "silence_incident"
          ? silenceEnvironmentFor(item)
          : item.environmentId;
    const { generation, evidenceRev } = item.incident;
    pending.current = true;
    setBusy(action);
    setFailure(null);
    const result = await command({
      environmentId,
      input: { environmentId, action, generation, evidenceRev },
    });
    pending.current = false;
    setBusy(null);
    if (result._tag === "Success") {
      if (action === "silence_incident") setSilenced(generation);
      else if (result.value.threadId)
        onOpen?.({ environmentId: result.value.environmentId, threadId: result.value.threadId });
      else if (action === "incident_chat") setFailure({ generation, action, detail: null });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setFailure({ generation, action, detail: isFocusRequestError(error) ? error.message : null });
    }
  };
  return {
    busy,
    failure,
    environmentFor,
    silenceEnvironmentFor,
    isSilenced: (item: CustomerWatchItem) => silenced === item.incident.generation,
    start: (item: CustomerWatchItem, open: (ref: ScopedThreadRef) => void) =>
      submit(item, "incident_chat", open),
    dismiss: (item: CustomerWatchItem) => submit(item, "dismiss_incident"),
    silence: (item: CustomerWatchItem) => submit(item, "silence_incident"),
  };
}
