// oxlint-disable t3code/no-untranslated-copy -- Factory card uses shared English fork copy.
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  factoryRegeneration,
  findTaskLink,
  focusPriority,
  isFactoryThread,
  rosterHasOpenSlot,
  taskPriorityTag,
  threadRosterKey,
} from "@t3tools/client-runtime/state/focus";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useState, type ReactNode } from "react";
import {
  CheckIcon,
  GitForkIcon,
  MessageSquareIcon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";

import { factoryRosterLabels, useFactoryLineup } from "../../hooks/useFactoryRoster";
import { focusEnvironment } from "../../state/focus";
import { useQuietThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { TaskPriorityPill } from "../graph/TaskPriorityPill";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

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
          : "Check the latest graph before trying again.",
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

/** Compact Factory task controls placed at the top of the right-hand thread details card. */
export function ThreadDetailsFactoryCard({
  threadRef,
  regenerateButton,
}: {
  threadRef: ScopedThreadRef;
  regenerateButton?: ReactNode;
}) {
  const navigate = useNavigate();
  const servers = useAtomValue(focusEnvironment.servers);
  const lineup = useFactoryLineup();
  const thread = useQuietThreadShell(threadRef);
  const settle = useAtomCommand(threadEnvironment.settle);
  const graphAction = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });

  const match = findTaskLink(servers, threadRef);
  const link = match?.link;
  const graphEnvId = match?.server.environmentId ?? threadRef.environmentId;
  const graphResult = useEnvironmentQuery(
    link ? focusEnvironment.graph({ environmentId: graphEnvId }) : null,
  );

  const summary =
    graphResult.data?.nodes.find((node) => node.id === link?.nodeId) ??
    graphResult.data?.completedNodes.find((node) => node.id === link?.nodeId);
  const detail = useEnvironmentQuery(
    link && !summary
      ? focusEnvironment.getTask({
          environmentId: graphEnvId,
          input: { environmentId: graphEnvId, nodeId: link.nodeId },
        })
      : null,
  );
  if (!link && (!thread || !isFactoryThread(thread, servers))) return null;

  const rosterKey = threadRosterKey(
    { environmentId: threadRef.environmentId, id: threadRef.threadId },
    servers,
  );
  const inLineup = lineup.settings.locked.includes(rosterKey);
  const canAdd = !inLineup && rosterHasOpenSlot(lineup.roster);
  const graph = graphResult.data;
  const allNodes = graph ? [...graph.nodes, ...graph.completedNodes] : [];
  const node = summary ?? detail.data?.node;
  const originChat =
    node?.origin?.threadId && node.origin.threadId !== threadRef.threadId
      ? {
          threadId: ThreadId.make(node.origin.threadId),
          environmentId: EnvironmentId.make(node.origin.environmentId ?? graphEnvId),
          label: node.origin.kind === "incident" ? "Open War Room" : "Open origin chat",
        }
      : null;
  const children = graph && link ? allNodes.filter((entry) => entry.parentId === link.nodeId) : [];
  const openChildren = children.filter((entry) => entry.status !== "done").length;
  const doneChildren = children.length - openChildren;
  const completed = link
    ? link.phase === "completed" && openChildren === 0
    : thread?.settledOverride === "settled" || !!thread?.settledAt;
  const title =
    node?.landmark?.trim() ||
    node?.title ||
    link?.settlement?.landmark ||
    link?.nodeId ||
    thread?.title;
  const priorityTag = taskPriorityTag(
    focusPriority(node?.effectivePriority ?? link?.priority),
    link?.errand,
  );

  const openInGraph = () => {
    void navigate({
      to: "/graph",
      search: link ? { env: graphEnvId, node: link.nodeId } : {},
      state: { graphReturnOnEscape: true },
    });
  };

  const handleDone = async () => {
    if (completed) {
      lineup.remove(rosterKey);
      return;
    }
    const result = link
      ? await graphAction({
          environmentId: graphEnvId,
          input: { environmentId: graphEnvId, nodeId: link.nodeId, action: "done" },
        })
      : await settle({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        });
    if (result._tag === "Success" && inLineup) lineup.remove(rosterKey);
  };

  return (
    <div
      data-thread-details-block="factory"
      className="flex flex-col gap-2 border-b border-border/60 px-2.5 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {link ? (
          <TaskPriorityPill tag={priorityTag} />
        ) : (
          <span className="text-2xs text-muted-foreground">Factory</span>
        )}
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{title}</span>
      </div>
      {children.length > 0 ? (
        <div className="text-2xs tabular-nums text-muted-foreground">
          {openChildren > 0
            ? `${openChildren} open · ${doneChildren} done subtasks`
            : `${doneChildren}/${children.length} subtasks done`}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {link?.domain !== "personal" ? (
          inLineup ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => lineup.remove(rosterKey)}
            >
              <span>In lineup</span>
              <XIcon className="size-3 opacity-70" />
            </Button>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canAdd}
              onClick={() => lineup.add(rosterKey)}
            >
              <PlusIcon className="size-3" />
              <span>Lineup</span>
            </Button>
          )
        ) : null}
        {!completed || inLineup ? (
          <SharedTooltipTrigger
            side="bottom"
            label={
              completed
                ? factoryRosterLabels.unlockDoneTooltip
                : factoryRosterLabels.markDoneTooltip
            }
            render={
              <Button type="button" size="xs" variant="outline" onClick={handleDone}>
                <CheckIcon className="size-3" />
                <span>{completed ? "Unlock" : factoryRosterLabels.markDone}</span>
              </Button>
            }
          />
        ) : null}
        {regenerateButton}
        {originChat ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: {
                  environmentId: originChat.environmentId,
                  threadId: originChat.threadId,
                },
              })
            }
          >
            <MessageSquareIcon className="size-3" />
            <span>{originChat.label}</span>
          </Button>
        ) : null}
        <Button type="button" size="xs" variant="ghost-muted" onClick={openInGraph}>
          <GitForkIcon className="size-3" />
          <span>Graph</span>
        </Button>
      </div>
    </div>
  );
}
