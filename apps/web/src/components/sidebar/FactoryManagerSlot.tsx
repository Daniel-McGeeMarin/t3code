import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useLocation } from "@tanstack/react-router";
import { HardHatIcon, PlusIcon, XIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { factoryManagerLabels, useFactoryManagerSlot } from "../../hooks/useFactoryManager";
import { cn } from "../../lib/utils";
import { isThreadRoutePathname } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt, resolveThreadStatusPill } from "../Sidebar.logic";
import { ThreadStatusLabel } from "../ThreadStatusIndicators";
import { Spinner } from "../ui/spinner";

export interface FactoryManagerSlotActions {
  readonly onOpen: (ref: ScopedThreadRef) => void;
  readonly onThreadContextMenu: (
    ref: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}

const slotBox = "flex min-h-9 items-center rounded-md border";

/**
 * The one chat that manages the Factory, above the lineup. An empty slot offers a new chat.
 * A filled one opens it and can let it go, back to Chats.
 */
export function FactoryManagerSlot({ onOpen, onThreadContextMenu }: FactoryManagerSlotActions) {
  const manager = useFactoryManagerSlot();
  const { state, creating } = manager;
  if (state.kind === "occupied")
    return (
      <ManagerRow
        thread={state.thread}
        onOpen={onOpen}
        onThreadContextMenu={onThreadContextMenu}
        onRemove={() => void manager.clearFactoryManager()}
      />
    );
  if (state.kind === "loading")
    return (
      <li
        data-thread-selection-safe
        data-factory-manager-slot="loading"
        aria-hidden
        className={cn(slotBox, "mx-1 mt-1 gap-1.5 border-sidebar-border/60 px-2")}
      >
        <HardHatIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground/60" />
        <span className="h-2 w-2/5 rounded bg-sidebar-foreground/10" />
      </li>
    );
  return (
    <li data-thread-selection-safe data-factory-manager-slot="empty" className="mx-1 mt-1">
      <button
        type="button"
        aria-busy={creating || undefined}
        disabled={creating}
        className={cn(
          slotBox,
          "w-full gap-1.5 border-dashed border-sidebar-border px-2 text-xs text-sidebar-muted-foreground outline-none hover:border-sidebar-foreground/30 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none",
        )}
        onClick={() => void manager.createAndSlotFactoryManager(onOpen)}
      >
        {creating ? (
          <Spinner size="sm" className="shrink-0" />
        ) : (
          <PlusIcon aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="truncate">
          {creating ? factoryManagerLabels.creating : factoryManagerLabels.create}
        </span>
      </button>
    </li>
  );
}

function ManagerRow({
  thread,
  onOpen,
  onThreadContextMenu,
  onRemove,
}: FactoryManagerSlotActions & {
  thread: EnvironmentThreadShell;
  onRemove: () => void;
}) {
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const key = scopedThreadKey(ref);
  const selected = useLocation({
    select: (location) => isThreadRoutePathname(location.pathname, ref),
  });
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const status = resolveThreadStatusPill({
    thread: {
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    },
  });
  const namedForRole =
    thread.title.trim().toLowerCase() === factoryManagerLabels.name.toLowerCase();
  const openMenu = (event: MouseEvent) => {
    event.preventDefault();
    onThreadContextMenu(ref, { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  return (
    <li
      data-thread-selection-safe
      data-factory-manager-slot="occupied"
      data-thread-ringing={thread.ring?.triggeredAt}
      className={cn(
        slotBox,
        "group/manager relative mx-1 mt-1 gap-1.5 border-sidebar-border/70 ps-2 pe-1 text-sidebar-foreground hover:bg-sidebar-row-hover",
        selected && "border-sidebar-border bg-sidebar-row-active",
      )}
      onContextMenu={openMenu}
    >
      <button
        type="button"
        data-sidebar-row={key}
        aria-current={selected ? "page" : undefined}
        aria-label={`${factoryManagerLabels.name}: ${thread.title}`}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1.5 text-start text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
        onClick={() => onOpen(ref)}
      >
        <HardHatIcon aria-hidden className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
        <bdi className="min-w-0 truncate">{thread.title}</bdi>
      </button>
      {status ? (
        <span className="relative inline-flex shrink-0 items-center">
          <ThreadStatusLabel status={status} compact />
        </span>
      ) : null}
      <span className="relative flex h-6 shrink-0 items-center justify-end">
        {/* A chat made here is already named for its role. Any other title gets the role beside it. */}
        {namedForRole ? null : (
          <span
            aria-hidden
            className="pe-1 text-2xs text-sidebar-muted-foreground group-hover/manager:invisible group-focus-within/manager:invisible pointer-coarse:hidden"
          >
            {factoryManagerLabels.role}
          </span>
        )}
        <button
          type="button"
          aria-label={factoryManagerLabels.remove}
          className={cn(
            "inline-flex size-6 items-center justify-center rounded-md text-sidebar-muted-foreground opacity-0 outline-none group-hover/manager:opacity-100 group-focus-within/manager:opacity-100 hover:bg-sidebar-foreground/8 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:opacity-100",
            !namedForRole && "absolute end-0 pointer-coarse:static",
          )}
          onClick={onRemove}
        >
          <XIcon aria-hidden className="size-3.5" />
        </button>
      </span>
    </li>
  );
}
