import { useAtomValue } from "@effect/atom-react";
import type { CustomerWatchItem } from "@t3tools/client-runtime/state/war-room";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRef, useState } from "react";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { useAtomCommand } from "../../state/use-atom-command";

export type IncidentAction = "incident_chat" | "dismiss_incident";

export function useIncidentActions() {
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const preferred = useAtomValue(defaultGraphEnvironmentAtom);
  const pending = useRef(false);
  const [busy, setBusy] = useState<IncidentAction | null>(null);
  const [failure, setFailure] = useState<{ generation: string; action: IncidentAction } | null>(
    null,
  );
  const environmentFor = (item: CustomerWatchItem) =>
    preferred && item.replicas.includes(preferred) ? preferred : item.environmentId;
  const submit = async (
    item: CustomerWatchItem,
    action: IncidentAction,
    onOpen?: (ref: ScopedThreadRef) => void,
  ) => {
    if (pending.current || item.stale) return;
    const environmentId = action === "incident_chat" ? environmentFor(item) : item.environmentId;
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
      if (result.value.threadId)
        onOpen?.({ environmentId: result.value.environmentId, threadId: result.value.threadId });
      else if (action === "incident_chat") setFailure({ generation, action });
    } else if (!isAtomCommandInterrupted(result)) setFailure({ generation, action });
  };
  return {
    busy,
    failure,
    environmentFor,
    start: (item: CustomerWatchItem, open: (ref: ScopedThreadRef) => void) =>
      submit(item, "incident_chat", open),
    dismiss: (item: CustomerWatchItem) => submit(item, "dismiss_incident"),
  };
}
