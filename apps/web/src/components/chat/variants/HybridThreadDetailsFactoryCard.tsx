// oxlint-disable t3code/no-untranslated-copy -- Factory card uses shared English fork copy.
import { taskStopKey } from "@t3tools/client-runtime/state/factory-overview";
import { WorkflowIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { TaskAgentGraph } from "../../graph/AgentGraph";
import {
  AutonomyToggle,
  NeedsYouCard,
  ProgressLine,
  ReopenTurn,
  WakeButton,
} from "../../graph/astra/FactoryControls";
import { TurnsBadge } from "../../graph/astra/TaskRun";
import { DeliveryRail } from "../../graph/astra/TurnStatusView";
import { OwnershipPill } from "../../graph/GraphPrimitives";
import { TaskPriorityPill } from "../../graph/TaskPriorityPill";
import { Button } from "../../ui/button";
import { incidentTheme } from "../../watch/incidentLook";
import {
  FactoryCardActions,
  IncidentContextBanner,
  SubtaskCount,
  type FactoryCardProps,
} from "../threadFactoryTask";

/**
 * Astra's tight header over the Opus agent graph: name, who runs it, one line on what is
 * happening, then the one thing to answer. The question shows here and not above the composer.
 */
export function HybridThreadDetailsFactoryCard({ card, regenerateButton }: FactoryCardProps) {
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
        {factoryTask?.state === "parked" && !locked ? (
          <ReopenTurn node={{ id: factoryTask.id, state: "parked" }} commands={commands} />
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
