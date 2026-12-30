// oxlint-disable t3code/no-untranslated-copy -- Astra graph uses English copy.
import { landmark, type GraphIndex } from "@t3tools/client-runtime/state/task-graph";
import {
  BotIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";
import { cn } from "../../../lib/utils";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import type { FactoryStats, FactoryWarning } from "./factory";

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);
const laneTitle = (lane: string) => lane.charAt(0).toUpperCase() + lane.slice(1);

/** What a counted warning says. A reported item speaks for itself. */
function warningCopy(warning: FactoryWarning): { heading: string; body: string } {
  const { count } = warning;
  switch (warning.kind) {
    case "unlaunchable":
      return {
        heading: `${count} unlaunchable`,
        body: `The Factory cannot launch ${plural(count, "this autonomous task", "these autonomous tasks")} as ${plural(count, "it stands", "they stand")}.`,
      };
    case "doom_loop":
      return {
        heading: `${count} repeating ${plural(count, "failure", "failures")}`,
        body: `${plural(count, "An attempt keeps", "Attempts keep")} repeating the same failing action.`,
      };
    case "long_auto":
      return {
        heading: `${count} long ${plural(count, "run", "runs")}`,
        body: `${plural(count, "An autonomous task has", "Autonomous tasks have")} run over two hours without a commit.`,
      };
    case "item":
      return { heading: warning.heading ?? "", body: warning.body ?? "" };
  }
}

const severityIcon = { critical: CircleAlertIcon, warn: TriangleAlertIcon, info: InfoIcon };
const severityTone = {
  critical: "text-destructive-foreground",
  warn: "text-warning-foreground",
  info: "text-muted-foreground",
};

function Lanes({ lanes }: Pick<FactoryStats, "lanes">) {
  return (
    <ul className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
      {lanes.map(({ lane, active, cap, queued }) => {
        const full = cap > 0 && active >= cap;
        return (
          <li key={lane} data-factory-lane={lane} className="col-span-3 grid grid-cols-subgrid">
            <span className="font-medium">{laneTitle(lane)}</span>
            <span
              role="meter"
              aria-label={`${laneTitle(lane)} lane in use`}
              aria-valuemin={0}
              aria-valuemax={cap}
              aria-valuenow={Math.min(active, cap)}
              className="h-1.5 overflow-hidden rounded-full bg-foreground/8"
            >
              <span
                className={cn(
                  "block h-full rounded-full transition-[width] duration-200 ease-out motion-reduce:transition-none",
                  full ? "bg-info" : "bg-info/60",
                )}
                style={{ width: cap > 0 ? `${Math.min(100, (active / cap) * 100)}%` : 0 }}
              />
            </span>
            <span className="text-muted-foreground tabular-nums">
              <span className="text-foreground">
                {active} / {cap}
              </span>
              {" · "}
              {queued} queued
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Warnings({
  warnings,
  index,
  pick,
}: {
  warnings: FactoryStats["warnings"];
  index: GraphIndex;
  pick: (id: string) => void;
}) {
  return (
    <ul className="space-y-2.5">
      {warnings.map((warning) => {
        const Icon = severityIcon[warning.severity];
        const { heading, body } = warningCopy(warning);
        const task = warning.taskId ? index.tasks.get(warning.taskId) : undefined;
        return (
          <li
            key={warning.key}
            data-factory-warning={warning.kind}
            data-severity={warning.severity}
            className="flex min-w-0 gap-2"
          >
            <Icon
              aria-hidden
              className={cn("mt-0.5 size-3.5 shrink-0", severityTone[warning.severity])}
            />
            <div className="min-w-0 space-y-0.5">
              <p className="font-medium">{heading}</p>
              {body ? <p className="text-muted-foreground">{body}</p> : null}
              {task ? (
                <button
                  type="button"
                  className="max-w-full cursor-pointer truncate rounded-sm text-info-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => pick(task.id)}
                >
                  <bdi>{landmark(task)}</bdi>
                </button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Stat({
  count,
  word,
  tone,
  fold,
}: {
  count: number;
  word: string;
  /** Applied only above zero, so an all-clear strip stays one quiet line. */
  tone: string;
  /** Hides the word once the bar is too narrow for it. The count stays. */
  fold?: string;
}) {
  return (
    <span data-factory-stat={word} className={cn("whitespace-nowrap", count > 0 && tone)}>
      <span className="font-medium tabular-nums">{count}</span>
      <span className={fold}> {word}</span>
    </span>
  );
}

/** The outline the lineup and the Factory's health share in the graph's top bar. */
export const barChip =
  "flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-(--control-radius) border border-border bg-card/80 px-2.5 text-xs whitespace-nowrap text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-popup-open:bg-accent";

/**
 * What the Factory is doing without anyone watching, beside the lineup that holds a
 * person's own focus. It opens the Factory's health: lane load and whatever is stuck.
 * Escalations wait on a person, so the bar counts them once, on the owner filter below.
 */
export function FactoryStrip({
  stats,
  index,
  onPick,
  onEscalated,
  compact = false,
}: {
  stats: FactoryStats;
  /** The word and the level alone, where the page already shows the counts. */
  compact?: boolean;
  index: GraphIndex;
  onPick: (id: string) => void;
  /** Narrows the graph to the escalated tasks. */
  onEscalated?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { running, queued, escalated, shipped, unlaunchable, warnings } = stats;
  const live = stats.source === "factory";
  const stuck = (unlaunchable ?? 0) > 0;
  const { level } = stats;
  const summary = [
    `${running} running`,
    `${queued} queued`,
    `${escalated} escalated`,
    ...(unlaunchable === null ? [] : [`${unlaunchable} unlaunchable`]),
  ].join(", ");
  const sep = (
    <span aria-hidden className="text-muted-foreground/60">
      ·
    </span>
  );
  // A stuck count needs its word, so the two beside it give theirs up sooner.
  const fold = stuck ? "@max-6xl/bar:sr-only" : "@max-4xl/bar:sr-only";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-factory-strip={level}
            aria-label={`Factory health. Auto: ${summary}`}
            className={cn(
              barChip,
              level === "critical" &&
                "border-destructive/45 bg-destructive/10 text-destructive-foreground hover:bg-destructive/15 data-popup-open:bg-destructive/15",
            )}
          />
        }
      >
        <span className="relative flex shrink-0">
          <BotIcon aria-hidden className="size-3.5" />
          {level === "warn" && (
            <span
              aria-hidden
              className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-warning"
            />
          )}
        </span>
        <span
          className={cn(
            "font-medium text-foreground",
            compact ? "in-data-[factory-ui=hybrid]:@max-7xl/bar:sr-only" : "@max-6xl/bar:sr-only",
          )}
        >
          {compact ? "Health" : "Auto"}
        </span>
        {compact ? null : (
          <>
            <Stat count={running} word="running" tone="text-(--incident-live)" fold={fold} />
            {sep}
            <Stat count={queued} word="queued" tone="text-foreground" fold={fold} />
            {unlaunchable === null ? null : (
              // An all-clear zero is the first thing a narrow bar drops.
              <span className={cn("flex items-center gap-1.5", !stuck && "@max-6xl/bar:hidden")}>
                {sep}
                <Stat
                  count={unlaunchable}
                  word="unlaunchable"
                  tone="font-semibold text-destructive-foreground"
                />
              </span>
            )}
          </>
        )}
      </PopoverTrigger>
      <PopoverPopup align="end" width="lg" aria-label="Factory health">
        <div data-factory-health="" className="space-y-4 text-xs">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">Factory health</h2>
            <span
              data-factory-source={live ? (stats.connected ? "live" : "partial") : "derived"}
              className={cn(
                "flex items-center gap-1.5 text-muted-foreground",
                live && !stats.connected && "text-destructive-foreground",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "size-1.5 rounded-full",
                  !live
                    ? "bg-muted-foreground/60"
                    : stats.connected
                      ? "bg-success"
                      : "bg-destructive",
                )}
              />
              {!live ? "Counted from Check-In" : stats.connected ? "Live" : "Incomplete"}
            </span>
          </div>
          <dl className="grid grid-cols-4 gap-2">
            {(
              [
                ["Running", running, "text-info-foreground"],
                ["Queued", queued, ""],
                ["Shipped", shipped, ""],
                ["Escalated", escalated, "text-warning-foreground"],
              ] as const
            ).map(([name, count, tone]) => (
              <div key={name} className="relative flex flex-col-reverse gap-0.5">
                <dt className="text-muted-foreground">{name}</dt>
                <dd className={cn("text-base font-semibold tabular-nums", count > 0 && tone)}>
                  {name === "Escalated" && count > 0 && onEscalated ? (
                    // The whole stat is the target, and the count is what it names.
                    <button
                      type="button"
                      data-factory-escalated=""
                      aria-label={`Show ${count} escalated ${plural(count, "task", "tasks")}`}
                      className="cursor-pointer rounded-sm underline decoration-current/40 decoration-dotted underline-offset-4 outline-none after:absolute after:-inset-1.5 after:rounded-md hover:after:bg-warning/10 focus-visible:after:outline-2 focus-visible:after:outline-ring"
                      onClick={() => {
                        setOpen(false);
                        onEscalated();
                      }}
                    >
                      {count}
                    </button>
                  ) : (
                    count
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <section className="space-y-2 border-t border-border/70 pt-3">
            <h3 className="font-medium text-muted-foreground">Lanes</h3>
            {stats.lanes.length ? (
              <Lanes lanes={stats.lanes} />
            ) : (
              <p className="text-muted-foreground">
                {live
                  ? "The Factory reported no lanes."
                  : "Lane load shows once the Factory runs this work. Check-In has no lanes."}
              </p>
            )}
          </section>
          <section className="space-y-2 border-t border-border/70 pt-3">
            <h3 className="font-medium text-muted-foreground">
              Warnings
              {warnings.length > 0 && <span className="tabular-nums"> {warnings.length}</span>}
            </h3>
            {warnings.length ? (
              <Warnings
                warnings={warnings}
                index={index}
                pick={(id) => {
                  setOpen(false);
                  onPick(id);
                }}
              />
            ) : (
              <p className="flex items-center gap-1.5 text-muted-foreground">
                {live && (
                  <CircleCheckIcon aria-hidden className="size-3.5 text-success-foreground" />
                )}
                {live ? "Nothing is stuck." : "Warnings show once the Factory runs this work."}
              </p>
            )}
          </section>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
