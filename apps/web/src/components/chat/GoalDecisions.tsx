import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { BookOpenCheckIcon } from "lucide-react";
import { useState } from "react";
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
  showEmpty = false,
}: {
  thread: ScopedThreadRef;
  objective?: string;
  showEmpty?: boolean;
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
      {showEmpty && !goal && !decisions.length && !result.error ? (
        <div className="py-2 text-xs text-muted-foreground" role="status">
          {result.data ? <T>No goal or decisions recorded yet.</T> : <T>Loading decisions…</T>}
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

export function GoalDecisionsMenu({ thread }: { thread: ScopedThreadRef }) {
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
            aria-label={gt`Goal & decisions`}
            title={gt`Goal & decisions`}
          />
        }
      >
        <BookOpenCheckIcon />
      </PopoverTrigger>
      <PopoverPopup align="start" width="md" padding="compact" aria-label={gt`Goal & decisions`}>
        <div className="max-h-[60dvh] overflow-y-auto px-1.5 py-1">
          <GoalDecisions thread={thread} showEmpty />
        </div>
      </PopoverPopup>
    </Popover>
  );
}
