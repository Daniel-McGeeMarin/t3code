import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import {
  focusLanes,
  focusTime,
  selectFocus,
  supportsFocus,
  visibleFocusRows,
  defaultFocusExpansion,
  type FocusLane,
  type FocusRow,
  type FocusShelf,
} from "@t3tools/client-runtime/state/focus";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { T, useGT } from "gt-react";
import { Fragment, useEffect, useState, type ReactNode } from "react";

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { useFocusPreference, toggleSidebarFocus } from "../../hooks/useFocusPreference";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { registerCommands } from "../../shortcuts/dispatcher";
import { focusEnvironment } from "../../state/focus";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export function useSidebarFocus(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly now: string;
  readonly searching: boolean;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const [selected, setSelected] = useFocusPreference();
  const available = supportsFocus(servers);
  const active = available && selected && !input.searching;
  useAtomMount(active ? focusEnvironment.mountRows : focusEnvironment.inactive);
  const [expanded, setExpanded] = useState(defaultFocusExpansion);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the command exists only on a sidebar connected to a supporting server
  useEffect(() => {
    if (!available) return;
    return registerCommands({
      "sidebar.focus": (event) => {
        event.preventDefault();
        if (!event.repeat) toggleSidebarFocus();
      },
    });
  }, [available]);
  const view = active ? selectFocus({ ...input, servers }) : null;
  const rows = view
    ? focusLanes.flatMap((lane) =>
        visibleFocusRows(view, lane, expanded).map((row) => ({ ...row, lane })),
      )
    : [];
  return {
    available,
    selected,
    setSelected,
    view,
    rows,
    expanded,
    now: input.now,
    toggle: (lane: FocusLane) => setExpanded((current) => ({ ...current, [lane]: !current[lane] })),
  };
}
type SidebarFocus = ReturnType<typeof useSidebarFocus>;

export function FocusSwitch({ focus }: { focus: SidebarFocus }) {
  const gt = useGT();
  if (!focus.available) return null;
  return (
    <div className="mx-1 mt-1.5 mb-1" data-thread-selection-safe>
      <ToggleGroup
        className="w-full"
        aria-label={gt`Thread view`}
        value={[focus.selected ? "focus" : "all"]}
        onValueChange={(value) => {
          if (value.length) focus.setSelected(value[0] === "focus");
        }}
      >
        <Toggle className="flex-1" value="focus">
          <T>Focus</T>
        </Toggle>
        <Toggle className="flex-1" value="all">
          <T>All</T>
        </Toggle>
      </ToggleGroup>
    </div>
  );
}

function ShelfStatus({ shelf }: { shelf: FocusShelf }) {
  const gt = useGT();
  switch (shelf.status) {
    case "loading":
      return null;
    case "partial":
      return gt`Partial`;
    case "offline":
      return gt`Offline`;
    case "unauthorized":
      return null;
    case "stale":
      return shelf.asOf ? gt`as of ${{ time: focusTime(shelf.asOf) }}` : gt`Offline`;
    case "live":
      return shelf.over
        ? gt`${{ count: shelf.rows.length }} · ${{ over: shelf.over }} over`
        : shelf.rows.length;
  }
}

const actionStyle =
  "inline-flex min-h-7 items-center rounded-md px-2 text-xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
function ConnectSignIn() {
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  return (
    <button className={actionStyle} onClick={openAuthPrompt}>
      <T>Sign in</T>
    </button>
  );
}

export function FocusShelves({
  focus,
  renderRow,
}: {
  focus: SidebarFocus;
  renderRow: (row: FocusRow, lane: FocusLane) => ReactNode;
}) {
  const gt = useGT();
  const { view, expanded } = focus;
  if (!view) return null;
  if (view.empty)
    return (
      <li role="status" className="px-2 py-5 text-center text-xs text-sidebar-muted-foreground">
        <T>Nothing needs you</T>
      </li>
    );
  const labels = { needs: gt`Needs you`, now: gt`Now`, waiting: gt`Waiting` };
  return (
    <>
      {focusLanes.map((lane) => {
        const shelf = view.shelves[lane];
        const pending = shelf.status === "loading";
        return (
          <Fragment key={lane}>
            <li data-thread-selection-safe className="mx-0.5 mt-1 first:mt-0">
              <CollapsibleSectionHeader
                data-sidebar-row={"shelf:focus-" + lane}
                expanded={expanded[lane]}
                onClick={() => focus.toggle(lane)}
                accessory={
                  pending || shelf.status === "unauthorized" ? undefined : (
                    <span
                      className={cn(
                        "shrink-0 font-normal tabular-nums",
                        shelf.over > 0 && shelf.status === "live" && "text-warning-foreground",
                      )}
                    >
                      <ShelfStatus shelf={shelf} />
                    </span>
                  )
                }
              >
                {labels[lane]}
              </CollapsibleSectionHeader>
            </li>
            {pending ? (
              <li
                aria-hidden
                className="mx-2 flex h-10 items-center gap-2 motion-safe:animate-pulse"
              >
                <span className="size-4 rounded bg-sidebar-foreground/10" />
                <span className="h-2 w-3/5 rounded bg-sidebar-foreground/10" />
              </li>
            ) : (
              visibleFocusRows(view, lane, expanded).map((row) => renderRow(row, lane))
            )}
          </Fragment>
        );
      })}
      {view.retry.length || view.signIn.length ? (
        <li className="mx-0.5 mt-1 flex flex-wrap gap-1" data-thread-selection-safe>
          {view.signIn.length ? (
            hasCloudPublicConfig() ? (
              <ConnectSignIn />
            ) : (
              <Link to="/settings/connections" className={actionStyle}>
                <T>Sign in</T>
              </Link>
            )
          ) : null}
          {view.retry.length ? (
            <button
              type="button"
              className={actionStyle}
              onClick={() => {
                for (const id of view.retry) appAtomRegistry.refresh(focusEnvironment.board(id));
              }}
            >
              <T>Retry</T>
            </button>
          ) : null}
        </li>
      ) : null}
    </>
  );
}
