// oxlint-disable t3code/no-untranslated-copy -- Factory card uses shared English fork copy.
import { taskStopKey } from "@t3tools/client-runtime/state/factory-overview";
import { WorkflowIcon } from "lucide-react";

import { factoryRosterLabels } from "../../../hooks/useFactoryRoster";
import { cn } from "../../../lib/utils";
import { TaskAgentGraph } from "../../graph/AgentGraph";
import {
  NeedsYouCard,
  OwnerPanel,
  ProgressLine,
  ReopenTurn,
  WakeButton,
} from "../../graph/astra/FactoryControls";
import { TurnsBadge } from "../../graph/astra/TaskRun";
import { DeliveryRail } from "../../graph/astra/TurnStatusView";
import { TaskPriorityPill } from "../../graph/TaskPriorityPill";
import { PullRequestGlyph } from "../../pullRequest/pullRequestIcons";
import { Button } from "../../ui/button";
import { incidentTheme } from "../../watch/incidentLook";
import {
  FactoryCardActions,
  IncidentContextBanner,
  SubtaskCount,
  type FactoryCardProps,
} from "../threadFactoryTask";

const actionLink =
  "inline-flex h-6 items-center gap-1.5 rounded-(--control-radius) border border-input bg-popover px-1.75 text-xs font-medium tabular-nums outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset dark:bg-input/32";

/** Who has the task, what is happening, the answer it waits for, and every agent on it. */
export function OpusThreadDetailsFactoryCard({ card, regenerateButton }: FactoryCardProps) {
  const { commands, factoryTask, owned, links, pr } = card;
  return (
    <div
      data-thread-details-block="factory"
      className={cn(incidentTheme, "flex flex-col gap-2.5 border-b border-border/60 px-2.5 py-2.5")}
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
      </div>
      {factoryTask && owned ? (
        <OwnerPanel
          dense
          node={owned}
          owner={card.owner}
          commands={commands}
          editable={!card.completed && card.node?.kind !== "incident"}
        />
      ) : null}
      {factoryTask?.state ? (
        <ProgressLine task={factoryTask} blockers={links.upstream.length} />
      ) : null}
      {factoryTask ? <TurnsBadge task={factoryTask} className="self-start" /> : null}
      {factoryTask?.state === "waiting_human" ? (
        <NeedsYouCard
          key={taskStopKey(factoryTask)}
          node={factoryTask}
          commands={commands}
          collapsible
        />
      ) : null}
      {factoryTask?.state === "waiting_release" && !factoryTask.waitOnTasks?.length ? (
        <DeliveryRail task={factoryTask} detail={false} className="py-0.5" />
      ) : null}
      <SubtaskCount card={card} />
      <FactoryCardActions card={card}>
        {factoryTask?.state === "sleeping" ? (
          <WakeButton node={{ ...factoryTask, state: "sleeping" }} commands={commands} size="xs" />
        ) : null}
        {factoryTask?.state === "parked" ? (
          <ReopenTurn node={{ id: factoryTask.id, state: "parked" }} commands={commands} />
        ) : null}
        {pr ? (
          <a href={pr.url} target="_blank" rel="noopener noreferrer" className={actionLink}>
            <PullRequestGlyph.pullRequest aria-hidden className="size-3.5" />
            {pr.number === null ? "Pull request" : `PR #${pr.number}`}
          </a>
        ) : null}
        <Button type="button" size="xs" variant="ghost-muted" onClick={card.openInFactory}>
          <WorkflowIcon />
          <span>{factoryRosterLabels.openInFactory}</span>
        </Button>
        {regenerateButton}
      </FactoryCardActions>
      {factoryTask && card.hasAgents ? (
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
