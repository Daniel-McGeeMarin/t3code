import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { focusCountdown } from "@t3tools/client-runtime/state/focus";
import {
  selectCustomerWatchHistory,
  watchBottomLine,
  watchStartedAt,
  type CustomerWatchItem,
} from "@t3tools/client-runtime/state/war-room";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import { ShieldAlertIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { shortcutLabelForCommand } from "../../keybindings";
import { focusEnvironment } from "../../state/focus";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { TaskMarkdown } from "../graph/TaskMarkdown";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { OutageClock, PhaseDot, StatusPill } from "../watch/WarRoom";
import { WAR_ROOM_PATH } from "../watch/navigation";
import { ComposerBanner } from "./ComposerBanner";

/**
 * The incident this chat belongs to, above the composer. It rests as one line: what is
 * burning, where it stands and for how long. Opened, it lists the same facts the War Room
 * shows, each in its own row, and scrolls inside the banner instead of running under the composer.
 */
export function ComposerWarRoomBrief({
  threadRef,
  generation,
}: {
  threadRef: ScopedThreadRef;
  generation: string;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const item = selectCustomerWatchHistory(servers).find(
    (entry) => entry.incident.generation === generation,
  );
  return item ? <Brief key={generation} item={item} threadRef={threadRef} /> : null;
}

function Brief({ item, threadRef }: { item: CustomerWatchItem; threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  // The minute tick carries no zone. Every duration and countdown here reads it as UTC.
  const now = `${useNowMinute()}:00.000Z`;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "warRoom.toggle");
  const { incident, phase } = item;
  const line = watchBottomLine(item, now, m);
  const patch = incident.hotpatch?.active ? incident.hotpatch : null;
  const patchExpiry = patch ? focusCountdown(patch.expiresAt ?? null, now, m) : null;
  const levers =
    phase === "closed"
      ? []
      : incident.mitigations.filter(
          (lever) =>
            (lever.status === "applied" || lever.status === "verified") &&
            lever.summary !== patch?.summary,
        );
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="info" data-war-room-brief={incident.generation}>
        <Collapsible open={open} onOpenChange={setOpen}>
          <div className="flex min-w-0 items-center gap-1">
            <CollapsibleTrigger
              aria-label={gt`Incident: ${{ title: incident.title }}`}
              className="flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-xl ps-2 text-start outline-none hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:min-h-6"
            >
              <PhaseDot phase={phase} />
              <span className="min-w-0 truncate font-medium text-foreground" dir="auto">
                {incident.title}
              </span>
              <StatusPill item={item} />
              {line.ongoing ? (
                <OutageClock
                  since={watchStartedAt(incident)}
                  className="shrink-0 text-2xs text-status-critical"
                />
              ) : line.duration ? (
                <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                  {line.duration}
                </span>
              ) : null}
              <span className="ms-auto flex shrink-0">
                <ComposerBanner.ToggleIcon expanded={open} />
              </span>
            </CollapsibleTrigger>
            <SharedTooltipTrigger
              label={shortcut ? gt`Open the War Room (${{ shortcut }})` : gt`Open the War Room`}
              render={
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={gt`Open the War Room`}
                  render={
                    <Link
                      to={WAR_ROOM_PATH}
                      search={{ incident: incident.generation }}
                      state={(prev) => ({ ...prev, warRoomOrigin: prev.__TSR_index })}
                    />
                  }
                />
              }
            >
              <ShieldAlertIcon aria-hidden />
              <span className="@max-md:hidden">
                <T>War Room</T>
              </span>
            </SharedTooltipTrigger>
          </div>
          <CollapsiblePanel>
            <ComposerBanner.Scroll className="max-h-[min(16rem,32dvh)]">
              <dl className="space-y-3 px-2 pt-2 pb-2.5 text-xs/5 text-foreground">
                {incident.decision ? (
                  <Row label={gt`Decision`} name="decision">
                    <p dir="auto">{incident.decision.note}</p>
                    {incident.decision.options.length ? (
                      <ol className="mt-1 list-decimal space-y-0.5 ps-5 marker:text-muted-foreground">
                        {incident.decision.options.map((option) => (
                          <li key={option} dir="auto">
                            {option}
                          </li>
                        ))}
                      </ol>
                    ) : null}
                  </Row>
                ) : null}
                <Row label={gt`Impact`} name="impact">
                  {incident.impact ? (
                    <TaskMarkdown
                      compact
                      environmentId={threadRef.environmentId}
                      text={incident.impact}
                    />
                  ) : (
                    <p dir="auto">{incident.whatBroke}</p>
                  )}
                </Row>
                <Row label={gt`Containment`} name="containment">
                  {patch || levers.length ? (
                    <ul className="space-y-1">
                      {patch ? (
                        <li className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                          <span dir="auto">{patch.summary}</span>
                          <span
                            className={
                              patchExpiry?.late
                                ? "font-mono text-2xs text-status-critical tabular-nums"
                                : "font-mono text-2xs text-muted-foreground tabular-nums"
                            }
                          >
                            {patchExpiry
                              ? patchExpiry.late
                                ? gt`Expiry passed`
                                : gt`Expires ${{ duration: patchExpiry.text }}`
                              : gt`No expiry reported`}
                          </span>
                        </li>
                      ) : null}
                      {levers.map((lever) => (
                        <li key={lever.id} className="font-mono" dir="auto">
                          {lever.summary}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground">
                      <T>Nothing applied</T>
                    </p>
                  )}
                </Row>
              </dl>
            </ComposerBanner.Scroll>
          </CollapsiblePanel>
        </Collapsible>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

/** A label beside its value once the banner is wide enough, above it when it is not. */
function Row({ label, name, children }: { label: string; name: string; children: ReactNode }) {
  return (
    <div data-war-room-brief-row={name} className="min-w-0 gap-3 @md:flex">
      <dt className="shrink-0 text-2xs/5 font-medium text-muted-foreground @md:w-24">{label}</dt>
      <dd className="min-w-0 flex-1 wrap-anywhere">{children}</dd>
    </div>
  );
}
