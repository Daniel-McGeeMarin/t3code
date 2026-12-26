import { useRouter } from "@tanstack/react-router";
import { preferredWeightedEnvironment } from "@t3tools/client-runtime/state/focus";
import { type CustomerWatchItem } from "@t3tools/client-runtime/state/war-room";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { canDismissIncident } from "@t3tools/contracts/factory";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { toastManager } from "../components/ui/toast";
import { useSidebarMobile } from "../components/ui/sidebar";
import { focusEnvironment } from "../state/focus";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useClientSettings } from "./useSettings";
import { usePrimaryEnvironmentId } from "../state/environments";

type IncidentAction = "incident_chat" | "dismiss_incident" | "silence_incident";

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
  // Any live machine that sees this incident can reach the pager to quiet its siren.
  const silenceEnvironment =
    primary && item.replicas.includes(primary) ? primary : (item.replicas[0] ?? item.environmentId);
  const canSilence = useEnvironmentScope(silenceEnvironment, AuthOrchestrationOperateScope);
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const [busy, setBusy] = useState<IncidentAction | null>(null);
  const [silenced, setSilenced] = useState(false);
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
  const submit = async (action: IncidentAction) => {
    // A stale card cannot vouch for its evidence. Silencing a siren needs none.
    if (pending.current || (item.stale && action !== "silence_incident")) return true;
    pending.current = true;
    setBusy(action);
    const environmentId =
      action === "incident_chat"
        ? chatEnvironment
        : action === "silence_incident"
          ? silenceEnvironment
          : item.environmentId;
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
    setBusy(null);
    if (result._tag === "Success") {
      if (action === "silence_incident") setSilenced(true);
      else if (result.value.threadId)
        open({ environmentId: result.value.environmentId, threadId: result.value.threadId });
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title:
          action === "incident_chat"
            ? gt`Couldn’t open incident chat`
            : action === "silence_incident"
              ? gt`Couldn’t silence the alarm`
              : gt`Couldn’t dismiss incident`,
        description: isFocusRequestError(failure)
          ? failure.message
          : gt`Refresh the War Room and try again.`,
      });
      return false;
    }
    return true;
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
  /** Resolves false only when starting the chat failed. With no way to chat it shows the incident. */
  const openChat = async () => {
    if (thread) open(thread);
    else if (canChat) return submit("incident_chat");
    else history();
    return true;
  };
  return {
    /** The action in flight, so its own button can show progress. */
    busy,
    canChat,
    history,
    fix,
    chat: () => void openChat(),
    openChat,
    /** Use the same mitigation guard as the server. */
    canDismiss: canDismiss && !item.stale && canDismissIncident(incident),
    dismiss: () => void submit("dismiss_incident"),
    /** Only an incident that can still be ringing someone offers to go quiet. */
    canSilence:
      canSilence &&
      item.phase !== "closed" &&
      (item.phase === "active_fire" ||
        item.verdict === "needs_human" ||
        (incident.activeAlarms ?? 0) > 0),
    silenced,
    silence: () => void submit("silence_incident"),
  };
}
