// oxlint-disable t3code/no-untranslated-copy -- Factory card uses shared English fork copy.
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  canInterruptWait,
  nonPrimaryWorkChatNotice,
} from "@t3tools/client-runtime/state/factory-board";
import { factoryRegeneration } from "@t3tools/client-runtime/state/focus";
import { taskStopKey } from "@t3tools/client-runtime/state/factory-overview";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ArrowRightIcon, HistoryIcon, RefreshCwIcon, WorkflowIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentScope } from "../../state/session";
import { warmFactoryTask } from "../../state/threadPrefetch";
import { useAtomCommand } from "../../state/use-atom-command";
import { TaskAgentGraph } from "../graph/AgentGraph";
import {
  AutonomyToggle,
  FactoryThreadStatus,
  NeedsYouCard,
  ProgressLine,
  ReopenTurn,
  WakeButton,
} from "../graph/astra/FactoryControls";
import { TurnsBadge } from "../graph/astra/TaskRun";
import { DeliveryRail } from "../graph/astra/TurnStatusView";
import { OwnershipPill } from "../graph/GraphPrimitives";
import { TaskPriorityPill } from "../graph/TaskPriorityPill";
import { useGraphCommands } from "../graph/useGraphCommands";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { incidentTheme } from "../watch/incidentLook";
import { TurnPillBar } from "../watch/TurnPillBar";
import {
  FactoryCardActions,
  IncidentContextBanner,
  SubtaskCount,
  useFactoryCard,
  useThreadFactoryTask,
  type FactoryCardProps,
} from "./threadFactoryTask";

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
  detailsOpen = false,
}: {
  threadRef: ScopedThreadRef;
  /** The task card beside the chat is on screen, and it asks the question. */
  detailsOpen?: boolean;
}) {
  const { task, graphEnvId, link } = useThreadFactoryTask(threadRef);
  const commands = useGraphCommands(
    graphEnvId,
    !useEnvironmentScope(graphEnvId, AuthOrchestrationOperateScope),
  );
  const asked = detailsOpen && task?.state === "waiting_human";
  return (
    // Hidden and not removed, so a half-typed answer survives opening and closing the card.
    <div hidden={asked}>
      <FactoryThreadStatus
        scopeKey={scopedThreadKey(threadRef)}
        task={link?.domain === "personal" ? null : (task ?? null)}
        commands={commands}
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

/** Over a review or an outdated chat of a task: which one it is, and the way to the current one. */
export function FactoryThreadHistoryBanner({ threadRef }: { threadRef: ScopedThreadRef }) {
  const navigate = useNavigate();
  const { task, graphEnvId, link } = useThreadFactoryTask(threadRef);
  const notice =
    task && link?.domain !== "personal"
      ? nonPrimaryWorkChatNotice(task, graphEnvId, threadRef)
      : null;
  if (!notice) return null;
  return (
    <div
      role="status"
      data-factory-thread-banner={notice.kind}
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/60 bg-foreground/3 px-3 py-1 text-xs text-muted-foreground sm:px-5"
    >
      <HistoryIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="me-auto min-w-0 tabular-nums">
        {notice.kind === "review"
          ? "Viewing a read-only review thread"
          : "Viewing an earlier work thread"}
        {notice.currentTurnSeq === null ? null : ` · Turn ${notice.currentTurnSeq}`}
      </span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        data-jump-latest-work-chat=""
        onClick={() =>
          void navigate({ to: "/$environmentId/$threadId", params: notice.latestWorkChat })
        }
      >
        <span>Jump to latest work chat</span>
        <ArrowRightIcon />
      </Button>
    </div>
  );
}

/**
 * The task's name, who runs it, one line on what is happening, then the one thing to answer,
 * over every agent on it. The question shows here and not above the composer.
 */
function FactoryCard({ card, regenerateButton }: FactoryCardProps) {
  const { commands, factoryTask, owned, links, locked } = card;
  const asking = factoryTask?.state === "waiting_human";
  return (
    <div
      data-thread-details-block="factory"
      className={cn(
        incidentTheme,
        "flex min-w-0 flex-col gap-2 border-b border-(--incident-line) bg-(--incident-ground) p-2.5",
      )}
    >
      <IncidentContextBanner card={card} />
      <div className="flex min-w-0 items-start gap-1.5">
        {card.nodeId ? (
          <span className="mt-0.5 flex shrink-0">
            <TaskPriorityPill tag={card.priorityTag} />
          </span>
        ) : null}
        <h3
          dir="auto"
          className="line-clamp-2 min-w-0 flex-1 text-sm/5 font-semibold wrap-anywhere text-foreground"
        >
          {card.title}
        </h3>
        <span className="-my-0.5 flex shrink-0">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-label="Open in Factory"
            onPointerEnter={() => warmFactoryTask(card.graphEnvId, card.nodeId)}
            onFocus={() => warmFactoryTask(card.graphEnvId, card.nodeId)}
            onClick={card.openInFactory}
          >
            <WorkflowIcon />
            <span>Factory</span>
          </Button>
        </span>
      </div>
      {factoryTask && owned ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {locked || card.completed || card.node?.kind === "incident" ? (
            <OwnershipPill owner={card.owner} />
          ) : (
            <AutonomyToggle dense node={owned} commands={commands} />
          )}
          <TurnsBadge task={factoryTask} />
        </div>
      ) : null}
      {/* The decision card says why it stopped, so the line above it would only repeat that. */}
      {factoryTask?.state && !asking ? (
        <ProgressLine task={factoryTask} blockers={links.upstream.length} detail={false} />
      ) : null}
      {factoryTask && asking ? (
        <NeedsYouCard
          key={taskStopKey(factoryTask)}
          node={factoryTask}
          commands={commands}
          locked={locked}
          collapsible
        />
      ) : null}
      {factoryTask?.state === "waiting_release" && !factoryTask.waitOnTasks?.length ? (
        <DeliveryRail task={factoryTask} detail={false} className="py-0.5" />
      ) : null}
      <SubtaskCount card={card} />
      <FactoryCardActions card={card} disabled={commands.readOnly || locked}>
        {factoryTask?.state === "sleeping" && !locked ? (
          <WakeButton node={{ ...factoryTask, state: "sleeping" }} commands={commands} size="xs" />
        ) : null}
        {factoryTask &&
        (factoryTask.state === "parked" || canInterruptWait(factoryTask)) &&
        !locked ? (
          <ReopenTurn node={factoryTask} commands={commands} />
        ) : null}
        {regenerateButton}
      </FactoryCardActions>
      {factoryTask && card.hasAgents && !locked ? (
        <TaskAgentGraph
          dense
          task={factoryTask}
          environmentId={card.graphEnvId}
          upstream={links.upstream}
          downstream={links.downstream}
          chat={card.threadRef}
          onOpenChat={card.openChat}
          onPickTask={card.openTask}
        />
      ) : null}
    </div>
  );
}

/** The task behind this chat, at the top of the thread details card. */
export function ThreadDetailsFactoryCard({
  threadRef,
  regenerateButton,
}: {
  threadRef: ScopedThreadRef;
  regenerateButton?: ReactNode;
}) {
  const card = useFactoryCard(threadRef);
  return card ? (
    <FactoryCard key={scopedThreadKey(threadRef)} card={card} regenerateButton={regenerateButton} />
  ) : null;
}
