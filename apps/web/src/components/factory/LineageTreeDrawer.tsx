import { plural, part, T, useGT, Var } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState, type CSSProperties } from "react";

import type { FactoryResult, LineageTree, LineageTreeNode } from "../../lib/factoryApi";
import { cn } from "../../lib/utils";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Spinner } from "../ui/spinner";
import { countLineage, flattenLineage, type LineageRow } from "./factory.logic";
import { type CapsuleLoader, ThreadCapsuleBody, useThreadCapsule } from "./ThreadCapsule";

const INDENT_REM = 0.875;

function RelationshipBadge(props: { readonly node: LineageTreeNode }) {
  switch (props.node.relationship) {
    case "detour":
      return (
        <Badge variant="warning" size="sm" data-relationship="detour">
          <T>blocks parent</T>
        </Badge>
      );
    case "spinoff":
      return (
        <Badge variant="outline" size="sm" data-relationship="spinoff">
          <T>side-quest</T>
        </Badge>
      );
    case "fork":
      return (
        <Badge variant="outline" size="sm" data-relationship="fork">
          <T>fork</T>
        </Badge>
      );
    case "subagent":
      return (
        <Badge variant="outline" size="sm" data-relationship="subagent">
          <T>subagent</T>
        </Badge>
      );
    case "root":
      return null;
  }
}

function LineageRowView(props: {
  readonly row: LineageRow;
  readonly peeking: boolean;
  readonly onToggle: () => void;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const { row } = props;
  const { node } = row;
  return (
    <li
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={row.expandable ? row.expanded : undefined}
      aria-current={row.isCurrent ? "true" : undefined}
      aria-selected={props.peeking}
      data-lineage-node={node.threadId}
      data-settled={node.settled ? "true" : undefined}
      className={cn(
        "flex min-w-0 items-center gap-1 rounded-md pr-1.5",
        row.isCurrent ? "bg-accent" : props.peeking ? "bg-accent/50" : "hover:bg-accent/40",
      )}
      style={{ paddingInlineStart: `${row.depth * INDENT_REM}rem` } satisfies CSSProperties}
    >
      {row.expandable ? (
        <Button
          variant="ghost-muted"
          size="icon-tiny"
          aria-label={row.expanded ? gt`Collapse branches` : gt`Expand branches`}
          data-lineage-toggle={node.threadId}
          onClick={props.onToggle}
        >
          {row.expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </Button>
      ) : (
        <span aria-hidden className="size-4 shrink-0" />
      )}
      <button
        type="button"
        data-lineage-open={node.threadId}
        onClick={props.onSelect}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {row.isCurrent ? (
          <span className="size-1.5 shrink-0 rounded-full bg-info" data-current-marker>
            <span className="sr-only">
              <T>Current thread</T>
            </span>
          </span>
        ) : null}
        <span
          className={cn(
            "min-w-0 truncate",
            row.isCurrent
              ? "font-medium text-foreground"
              : node.settled
                ? "text-muted-foreground"
                : "text-foreground",
          )}
        >
          {node.title}
        </span>
        <RelationshipBadge node={node} />
        {node.relationship === "detour" && row.depth > 1 ? (
          <span
            className="shrink-0 font-mono text-3xs text-warning-foreground/80"
            data-depth={row.depth}
          >
            <T>
              depth <Var>{row.depth}</Var>
            </T>
          </span>
        ) : null}
      </button>
      <span className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
        {node.openBlockers > 0 ? (
          <span className="text-warning-foreground" data-open-blockers={node.openBlockers}>
            {gt`${plural(
              { count: node.openBlockers },
              {
                one: part`${{ count: node.openBlockers }} blocker`,
                other: part`${{ count: node.openBlockers }} blockers`,
              },
            )}`}
          </span>
        ) : null}
        {!row.expanded && row.expandable ? (
          <span className="tabular-nums">{`+${node.children.length}`}</span>
        ) : null}
        {node.settled ? (
          <span>
            <T>settled</T>
          </span>
        ) : node.status.length > 0 && node.status !== "idle" ? (
          <span>{node.status}</span>
        ) : null}
        <RelativeTime timestamp={node.updatedAt} />
      </span>
    </li>
  );
}

function SettledPeek(props: {
  readonly node: LineageTreeNode;
  readonly loadCapsule: CapsuleLoader;
  readonly onOpenThread: (threadId: string) => void;
  readonly onDismiss: () => void;
}) {
  const capsule = useThreadCapsule(props.node.threadId, props.loadCapsule);
  return (
    <aside
      data-lineage-peek={props.node.threadId}
      className="flex max-h-[45%] min-h-0 shrink-0 flex-col gap-2 border-t border-border/60 px-6 py-3"
    >
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-2xs text-muted-foreground">
            <T>Settled thread, read-only peek</T>
          </p>
          <h3 className="truncate text-sm font-medium text-foreground">{props.node.title}</h3>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="outline"
            size="compact"
            onClick={() => props.onOpenThread(props.node.threadId)}
          >
            <T>Open thread</T>
          </Button>
          <Button variant="ghost-muted" size="compact" onClick={props.onDismiss}>
            <T>Close peek</T>
          </Button>
        </div>
      </header>
      <ScrollArea>
        <ThreadCapsuleBody result={capsule} />
      </ScrollArea>
    </aside>
  );
}

export function LineageTreeDrawerView(props: {
  readonly open: boolean;
  /** Null while the tree loads. */
  readonly result: FactoryResult<LineageTree> | null;
  readonly currentThreadId: string | null;
  readonly loadCapsule: CapsuleLoader;
  readonly onClose: () => void;
  readonly onOpenThread: (threadId: string) => void;
}) {
  const gt = useGT();
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [peekThreadId, setPeekThreadId] = useState<string | null>(null);
  const tree = props.result?.status === "ok" ? props.result.data : null;
  const rows = tree === null ? [] : flattenLineage(tree.roots, overrides, props.currentThreadId);
  const counts = tree === null ? null : countLineage(tree.roots);
  const peekNode = rows.find((row) => row.node.threadId === peekThreadId)?.node ?? null;
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <SheetPopup side="right" data-lineage-drawer>
        <SheetHeader>
          <SheetTitle>
            <T>Chat lineage</T>
          </SheetTitle>
          <SheetDescription>
            {counts === null ? (
              <T>Every thread, open and settled, by the thread it grew from.</T>
            ) : (
              <T>
                <Var>{counts.open}</Var> open, <Var>{counts.settled}</Var> settled. Settled threads
                open as a read-only peek.
              </T>
            )}
          </SheetDescription>
        </SheetHeader>
        <ScrollArea>
          <div data-slot="sheet-panel" className="px-6 pb-4">
            {props.result === null ? (
              <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
                <Spinner />
                <T>Loading lineage</T>
              </div>
            ) : props.result.status === "unavailable" ? (
              <p className="text-xs text-muted-foreground" data-lineage-state="unavailable">
                <T>This server does not record thread lineage yet.</T>
              </p>
            ) : props.result.status === "failed" ? (
              <p className="text-xs text-muted-foreground" data-lineage-state="failed">
                <T>
                  Lineage did not load: <Var>{props.result.message}</Var>
                </T>
              </p>
            ) : rows.length === 0 ? (
              <p className="text-xs text-muted-foreground" data-lineage-state="empty">
                <T>No threads yet.</T>
              </p>
            ) : (
              <ul role="tree" aria-label={gt`Thread lineage`} className="flex flex-col gap-px">
                {rows.map((row) => (
                  <LineageRowView
                    key={row.node.threadId}
                    row={row}
                    peeking={row.node.threadId === peekThreadId}
                    onToggle={() =>
                      setOverrides((current) =>
                        new Map(current).set(row.node.threadId, !row.expanded),
                      )
                    }
                    onSelect={() => {
                      if (row.node.settled && !row.isCurrent) setPeekThreadId(row.node.threadId);
                      else props.onOpenThread(row.node.threadId);
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
        </ScrollArea>
        {peekNode !== null ? (
          <SettledPeek
            node={peekNode}
            loadCapsule={props.loadCapsule}
            onOpenThread={props.onOpenThread}
            onDismiss={() => setPeekThreadId(null)}
          />
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
