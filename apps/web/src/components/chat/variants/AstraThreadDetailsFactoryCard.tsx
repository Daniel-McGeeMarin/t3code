// oxlint-disable t3code/no-untranslated-copy -- Factory card uses shared English fork copy.
import { turnThread } from "@t3tools/client-runtime/state/factory-board";
import { taskStopKey } from "@t3tools/client-runtime/state/factory-overview";
import { graphIndex } from "@t3tools/client-runtime/state/task-graph";
import { GitForkIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { autonomyOf } from "../../graph/astra/factory";
import {
  AutonomyToggle,
  FactoryThreadStatus,
  NeedsYouCard,
  WakeButton,
} from "../../graph/astra/FactoryControls";
import { TurnProgressBar, TurnsBadge } from "../../graph/astra/TaskRun";
import { AstraAgentGraph } from "../../graph/astra/variants/AstraAgentGraph";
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

export function AstraThreadDetailsFactoryCard({ card, regenerateButton }: FactoryCardProps) {
  const { commands, node, task, locked, personal, graph, graphEnvId } = card;
  const chat = task && turnThread(task, graphEnvId);
  return (
    <div
      data-thread-details-block="factory"
      className={cn(
        incidentTheme,
        "flex min-w-0 flex-col gap-3 border-b border-(--incident-line) bg-(--incident-ground) p-3",
      )}
    >
      <IncidentContextBanner card={card} />
      <div className="flex min-w-0 items-center gap-1.5">
        {card.nodeId ? <TaskPriorityPill tag={card.priorityTag} /> : null}
        <span className="min-w-0 flex-1 text-sm leading-snug font-semibold wrap-anywhere text-foreground">
          {card.title}
        </span>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          aria-label="Open in Factory"
          onClick={card.openInFactory}
        >
          <GitForkIcon />
          <span>Factory</span>
        </Button>
      </div>
      {task && !personal && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-1">
            {node &&
            node.kind !== "incident" &&
            !locked &&
            !commands.readOnly &&
            !card.completed ? (
              <AutonomyToggle node={node} commands={commands} />
            ) : (
              <OwnershipPill
                owner={node ? autonomyOf(node) : task.autonomy === "auto" ? "auto" : "human"}
              />
            )}
            <TurnsBadge task={task} />
            {!locked && task.state === "sleeping" ? (
              <WakeButton node={{ ...task, state: "sleeping" }} commands={commands} size="xs" />
            ) : null}
          </div>
          {!task.turns?.length && !task.activeAgent && <TurnProgressBar task={task} />}
          {task.state === "waiting_human" ? (
            <NeedsYouCard
              key={taskStopKey(task)}
              node={task}
              commands={commands}
              locked={locked}
              onOpenChat={chat ? () => card.openChat(chat) : undefined}
            />
          ) : (
            !locked &&
            task.state === "parked" && <FactoryThreadStatus task={task} commands={commands} />
          )}
          {!locked && (
            <AstraAgentGraph
              task={task}
              current={card.threadRef}
              index={graph ? graphIndex(graph) : undefined}
              environmentId={graphEnvId}
              onPick={card.openTask}
              onOpen={card.openChat}
            />
          )}
        </>
      )}
      <SubtaskCount card={card} />
      <FactoryCardActions card={card} disabled={commands.readOnly || locked}>
        {regenerateButton}
      </FactoryCardActions>
    </div>
  );
}
