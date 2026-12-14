import { plural, part, T, useGT } from "gt-react";
import { LockIcon, WaypointsIcon } from "lucide-react";
import { useState } from "react";

import { factoryApi, type FactoryResult, type ThreadCapsule } from "../../lib/factoryApi";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openLineageTree, useFactoryOps } from "./factoryStore";
import { type CapsuleLoader, ThreadCapsuleBody, useThreadCapsule } from "./ThreadCapsule";

export function ThreadCharterPillView(props: {
  readonly threadId: string;
  readonly loadCapsule: CapsuleLoader;
  readonly onOpenLineage: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const loaded = useThreadCapsule(props.threadId, props.loadCapsule);
  // The charter moves while a thread runs, so each open reads it again.
  const [reread, setReread] = useState<{
    readonly threadId: string;
    readonly result: FactoryResult<ThreadCapsule>;
  } | null>(null);
  const fresh = reread !== null && reread.threadId === props.threadId ? reread.result : null;
  const result = fresh?.status === "ok" ? fresh : loaded;
  // No capsule backend, or one that did not answer: the header stays as it was.
  if (result === null || result.status !== "ok") return null;
  const capsule = result.data;
  const binding = capsule.bindingConstraints.length;
  const hasCharter = capsule.latestCharter !== null;
  const tooltip = hasCharter
    ? binding > 0
      ? gt`Living Charter v${{ version: capsule.charterVersion }}, ${plural(
          { count: binding },
          {
            one: part`${{ count: binding }} binding constraint`,
            other: part`${{ count: binding }} binding constraints`,
          },
        )}`
      : gt`Living Charter v${{ version: capsule.charterVersion }}`
    : gt`Thread lineage`;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) return;
        const { threadId } = props;
        void props
          .loadCapsule(threadId)
          .then((reloaded) => setReread({ threadId, result: reloaded }));
      }}
    >
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <Button
                variant="ghost-muted"
                size="compact"
                aria-label={tooltip}
                data-charter-pill={hasCharter ? capsule.charterVersion : "none"}
              />
            }
          />
        }
        label={tooltip}
        side="bottom"
      >
        <WaypointsIcon />
        {hasCharter ? <span className="font-mono">{`v${capsule.charterVersion}`}</span> : null}
        {binding > 0 ? (
          <span
            className="flex items-center gap-0.5 font-mono text-warning-foreground"
            data-binding-count={binding}
          >
            <LockIcon className="size-2.5" />
            {binding}
          </span>
        ) : null}
      </SharedTooltipTrigger>
      <PopoverPopup side="bottom" align="start" padding="compact">
        <div className="flex w-80 max-w-full flex-col gap-3">
          <PopoverTitle>
            <T>Thread charter</T>
          </PopoverTitle>
          <ThreadCapsuleBody result={result} />
          <div className="border-t border-border/60 pt-2">
            <Button
              variant="outline"
              size="compact"
              onClick={() => {
                setOpen(false);
                props.onOpenLineage();
              }}
            >
              <WaypointsIcon />
              <T>Open lineage tree</T>
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** One quiet pill in the thread header: charter version, binding count, and the way to the tree. */
export function ThreadCharterPill(props: { readonly threadId: string }) {
  const available = useFactoryOps((state) => state.availability !== "unavailable");
  if (!available) return null;
  return (
    <ThreadCharterPillView
      threadId={props.threadId}
      loadCapsule={factoryApi.capsule}
      onOpenLineage={openLineageTree}
    />
  );
}
