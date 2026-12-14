import { useRouter } from "@tanstack/react-router";
import {
  preferredWeightedEnvironment,
  type CustomerWatchItem,
} from "@t3tools/client-runtime/state/focus";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { toastManager } from "../components/ui/toast";
import { useSidebarMobile } from "../components/ui/sidebar";
import { focusEnvironment } from "../state/focus";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useClientSettings } from "./useSettings";
import { usePrimaryEnvironmentId } from "../state/environments";

export function useWatchActions(item: CustomerWatchItem, onOpen?: (ref: ScopedThreadRef) => void) {
  const gt = useGT();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const primary = usePrimaryEnvironmentId();
  const settings = useClientSettings((s) => ({
    loadBalancingEnabled: s.loadBalancingEnabled,
    loadBalancingWeights: s.loadBalancingWeights,
  }));
  const { incident, thread } = item;
  const weighted = settings.loadBalancingEnabled
    ? preferredWeightedEnvironment(item.replicas, settings.loadBalancingWeights, primary)
    : null;
  const chatEnvironment =
    weighted ?? (primary && item.replicas.includes(primary) ? primary : item.environmentId);
  const canStart = useEnvironmentScope(chatEnvironment, AuthOrchestrationOperateScope);
  const canDismiss = useEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope);
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const closeSidebar = () => {
    if (isMobile) setOpenMobile(false);
  };
  const history = () => {
    closeSidebar();
    void router.navigate({ to: "/customer-watch", search: { incident: incident.generation } });
  };
  const open = (ref: ScopedThreadRef) => {
    closeSidebar();
    if (onOpen) onOpen(ref);
    else void router.navigate({ to: "/$environmentId/$threadId", params: ref });
  };
  const submit = async (action: "incident_chat" | "dismiss_incident") => {
    if (pending.current || item.stale) return;
    pending.current = true;
    setBusy(true);
    const environmentId = action === "incident_chat" ? chatEnvironment : item.environmentId;
    const result = await command({
      environmentId,
      input: {
        action,
        environmentId,
        generation: incident.generation,
        evidenceRev: incident.evidenceRev,
      },
    });
    pending.current = false;
    setBusy(false);
    if (result._tag === "Success") {
      if (result.value.threadId) open({ environmentId, threadId: result.value.threadId });
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title:
          action === "incident_chat"
            ? gt`Couldn’t open incident chat`
            : gt`Couldn’t dismiss incident`,
        description: isFocusRequestError(failure)
          ? failure.message
          : gt`Refresh Customer Watch and try again.`,
      });
    }
  };
  const fix = () => {
    const node = incident.hotpatch?.wave2TodoId;
    if (!node) return history();
    closeSidebar();
    void router.navigate({
      to: "/graph",
      search: { node },
      state: { graphOrigin: router.state.location.state.__TSR_index },
    });
  };
  const canChat = !!thread || (canStart && !item.stale);
  return {
    busy,
    canChat,
    history,
    fix,
    chat: () => (thread ? open(thread) : canChat ? void submit("incident_chat") : history()),
    canDismiss:
      canDismiss &&
      !item.stale &&
      incident.evidenceRev !== null &&
      incident.state === "ESCALATED" &&
      incident.mitigations.every((m) => m.status === "failed" || m.status === "reverted"),
    dismiss: () => void submit("dismiss_incident"),
  };
}
