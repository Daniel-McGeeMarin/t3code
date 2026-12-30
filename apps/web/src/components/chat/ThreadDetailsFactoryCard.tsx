// oxlint-disable t3code/no-untranslated-copy -- Factory card uses shared English fork copy.
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import { factoryRegeneration } from "@t3tools/client-runtime/state/focus";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { RefreshCwIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useFactoryUiVariant } from "../../hooks/useFactoryUiVariant";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { FactoryThreadStatus } from "../graph/astra/FactoryControls";
import { useGraphCommands } from "../graph/useGraphCommands";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { TurnPillBar } from "../watch/TurnPillBar";
import { useFactoryCard, useThreadFactoryTask } from "./threadFactoryTask";
import { AstraThreadDetailsFactoryCard } from "./variants/AstraThreadDetailsFactoryCard";
import { HybridThreadDetailsFactoryCard } from "./variants/HybridThreadDetailsFactoryCard";
import { OpusThreadDetailsFactoryCard } from "./variants/OpusThreadDetailsFactoryCard";

/** The footer and details card share a single pending action. */
export function useFactoryRegenerateButton(thread: EnvironmentThreadShell | null) {
  const navigate = useNavigate();
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const request = useAtomValue(focusEnvironment.servers, (servers) =>
    factoryRegeneration(servers, thread),
  );
  const [busy, setBusy] = useState(false);
  if (!request) return null;
  const regenerate = async () => {
    if (busy) return;
    setBusy(true);
    const run = async () => {
      const result = await command(request);
      if (result._tag === "Success" && result.value.threadId) {
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: result.value.environmentId, threadId: result.value.threadId },
        });
        return;
      }
      if (result._tag === "Failure" && isAtomCommandInterrupted(result)) return;
      const failure = result._tag === "Failure" ? squashAtomCommandFailure(result) : null;
      toastManager.add({
        type: "error",
        title: "Couldn’t regenerate the task chat",
        description: isFocusRequestError(failure)
          ? failure.message
          : "Refresh Factory and try again.",
      });
    };
    await run().finally(() => setBusy(false));
  };
  return (
    <Button type="button" size="xs" variant="outline" disabled={busy} onClick={regenerate}>
      <RefreshCwIcon className={busy ? "size-3 animate-spin" : "size-3"} />
      <span>Regenerate</span>
    </Button>
  );
}

export function FactoryComposerStatus({
  threadRef,
  focusComposer,
  detailsOpen = false,
}: {
  threadRef: ScopedThreadRef;
  focusComposer: () => void;
  /** The task card beside the chat is on screen, and in the Hybrid design it asks the question. */
  detailsOpen?: boolean;
}) {
  const variant = useFactoryUiVariant();
  const { task, graphEnvId, link } = useThreadFactoryTask(threadRef);
  const commands = useGraphCommands(
    graphEnvId,
    !useEnvironmentScope(graphEnvId, AuthOrchestrationOperateScope),
  );
  const asked = variant === "hybrid" && detailsOpen && task?.state === "waiting_human";
  return (
    // Hidden and not removed, so a half-typed answer survives opening and closing the card.
    <div hidden={asked}>
      <FactoryThreadStatus
        scopeKey={scopedThreadKey(threadRef)}
        task={link?.domain === "personal" ? null : (task ?? null)}
        commands={commands}
        focusComposer={focusComposer}
      />
    </div>
  );
}

export function FactoryChatTurns({ threadRef }: { threadRef: ScopedThreadRef }) {
  const navigate = useNavigate();
  const { task, graphEnvId, connected, link } = useThreadFactoryTask(threadRef);
  if (!connected || link?.domain === "personal") return null;
  return (
    <div className="me-2 flex min-w-0 max-w-[42%] items-center [-webkit-app-region:no-drag]">
      <TurnPillBar
        task={task ?? {}}
        environmentId={graphEnvId}
        current={threadRef}
        onOpen={(ref) => void navigate({ to: "/$environmentId/$threadId", params: ref })}
      />
    </div>
  );
}

const cards = {
  hybrid: HybridThreadDetailsFactoryCard,
  opus: OpusThreadDetailsFactoryCard,
  astra: AstraThreadDetailsFactoryCard,
};

/** The task behind this chat, at the top of the thread details card, in the chosen design. */
export function ThreadDetailsFactoryCard({
  threadRef,
  regenerateButton,
}: {
  threadRef: ScopedThreadRef;
  regenerateButton?: ReactNode;
}) {
  const Card = cards[useFactoryUiVariant()];
  const card = useFactoryCard(threadRef);
  return card ? (
    <Card key={scopedThreadKey(threadRef)} card={card} regenerateButton={regenerateButton} />
  ) : null;
}
