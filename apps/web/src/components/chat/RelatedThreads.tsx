import { useAtomValue } from "@effect/atom-react";
import { visibleLinkedThreads } from "@t3tools/client-runtime/state/threads";
import { ThreadId, type LineageTreeNode, type ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { NetworkIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/utils";
import {
  useAnyEnvironmentHiding,
  useEnvironmentThreadRefs,
  useHiddenThreadKeys,
} from "../../state/entities";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

function useSupported(thread: ScopedThreadRef) {
  return useAtomValue(focusEnvironment.servers, (servers) =>
    servers.some((s) => s.environmentId === thread.environmentId),
  );
}

/** Both the native goal popover and threads without a provider goal use the same history. */
export function GoalDecisions({
  thread,
  objective,
}: {
  thread: ScopedThreadRef;
  objective?: string;
}) {
  const supported = useSupported(thread);
  const result = useEnvironmentQuery(
    supported
      ? focusEnvironment.goal({ environmentId: thread.environmentId, input: thread.threadId })
      : null,
  );
  const goal = result.data?.latestCharter;
  const decisions = result.data?.advisoryItems ?? [];
  return (
    <>
      {goal && goal !== objective ? (
        <div className="space-y-1 py-1">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Goal</T>
          </h3>
          <p className="text-sm whitespace-pre-wrap wrap-anywhere" dir="auto">
            {goal}
          </p>
        </div>
      ) : null}
      {decisions.length ? (
        <div className="mt-1 space-y-1 border-t border-border/60 pt-2 pb-1">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Decisions</T>
          </h3>
          <ul className="space-y-1.5 text-sm">
            {decisions.map((decision) => (
              <li key={decision.id} dir="auto" className="wrap-anywhere">
                {decision.kind === "rejected" ? (
                  <span className="me-1 text-muted-foreground">
                    <T>Rejected</T>
                  </span>
                ) : null}
                {decision.text}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {result.error ? (
        <InlineButton tone="muted" className="mt-1" onClick={result.refresh}>
          <T>Retry decisions</T>
        </InlineButton>
      ) : null}
    </>
  );
}

function flatten(node: LineageTreeNode): Array<{ id: ThreadId; title: string; depth: number }> {
  return [
    { id: ThreadId.make(node.threadId), title: node.title, depth: node.depth },
    ...node.children.flatMap(flatten),
  ];
}

function Family({ thread, onOpen }: { thread: ScopedThreadRef; onOpen: (id: ThreadId) => void }) {
  const related = useEnvironmentQuery(
    focusEnvironment.related({ environmentId: thread.environmentId, input: thread.threadId }),
  );
  const family = visibleLinkedThreads(
    related.data?.roots.flatMap(flatten) ?? [],
    thread.environmentId,
    useEnvironmentThreadRefs(thread.environmentId),
    useHiddenThreadKeys(),
    useAnyEnvironmentHiding(),
  );
  return (
    <div className="mb-2 border-b border-border/60 pb-2">
      <h3 className="mb-1 py-1 text-xs font-medium text-muted-foreground">
        <T>Related threads</T>
      </h3>
      {related.error ? (
        <InlineButton tone="muted" onClick={related.refresh}>
          <T>Retry</T>
        </InlineButton>
      ) : !related.data ? (
        <div className="h-6 animate-pulse rounded bg-muted" aria-busy />
      ) : family.length <= 1 ? (
        <p className="py-1 text-xs text-muted-foreground">
          <T>No related threads</T>
        </p>
      ) : (
        family.map((row) => (
          <button
            type="button"
            key={row.id}
            aria-current={thread.threadId === row.id ? "page" : undefined}
            disabled={thread.threadId === row.id}
            onClick={() => onOpen(row.id)}
            className={cn(
              "block w-full truncate rounded-md px-2 py-1.5 text-start text-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              thread.threadId === row.id
                ? "bg-accent font-medium"
                : "cursor-pointer text-secondary-label hover:bg-accent hover:text-foreground",
            )}
            style={{ paddingInlineStart: 8 + Math.min(5, row.depth) * 14 }}
          >
            {row.title}
          </button>
        ))
      )}
    </div>
  );
}

export function RelatedThreads({
  thread,
  onOpen,
}: {
  thread: ScopedThreadRef;
  onOpen: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  if (!useSupported(thread)) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Related threads`}
            title={gt`Related threads`}
          />
        }
      >
        <NetworkIcon />
      </PopoverTrigger>
      <PopoverPopup align="start" width="md" padding="compact" aria-label={gt`Related threads`}>
        <Family
          thread={thread}
          onOpen={(id) => {
            setOpen(false);
            onOpen(id);
          }}
        />
        <GoalDecisions thread={thread} />
      </PopoverPopup>
    </Popover>
  );
}
