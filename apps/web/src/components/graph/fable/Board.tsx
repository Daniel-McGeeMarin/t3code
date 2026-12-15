// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { clusterTone, landmark, type Task } from "@t3tools/client-runtime/state/task-graph";
import type { TaskDomain } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ZapIcon } from "lucide-react";
import { useState } from "react";
import css from "./fable.module.css";
import {
  stubWidth,
  tallyKeys,
  tallyLabel,
  type Board as BoardModel,
  type Signal,
  type TallyKey,
  type Track,
} from "./model";
import { DoneRow, SignalMark, Strip, Tile, type TileContext } from "./Tile";

const tallySignal: Record<TallyKey, Signal> = {
  needs: "needs",
  working: "working",
  blocked: "blocked",
  ready: "ready",
  parked: "parked",
  done: "done",
};

export interface Trace {
  readonly task: Task;
  readonly upstream: number;
  readonly downstream: number;
  /** Links on the traced chain, keyed like a route. */
  readonly edges: ReadonlySet<string>;
}

/** Status counts that double as the color key and as one-click spotlights. */
export function Tally({
  board,
  focus,
  onFocus,
  trace,
}: {
  board: BoardModel;
  focus: TallyKey | null;
  onFocus: (key: TallyKey | null) => void;
  trace: Trace | null;
}) {
  return (
    <div className={css.tally} data-fable-tally="">
      <div role="group" aria-label="Spotlight a status" className="contents">
        {tallyKeys.map((key) => (
          <button
            key={key}
            type="button"
            className={css.tallyItem}
            data-signal={tallySignal[key]}
            data-zero={board.tally[key] ? undefined : ""}
            aria-pressed={focus === key}
            onClick={() => onFocus(focus === key ? null : key)}
          >
            <SignalMark signal={tallySignal[key]} />
            <b>{board.tally[key]}</b>
            {tallyLabel[key]}
          </button>
        ))}
      </div>
      <div className={css.traceNote} aria-live="polite">
        {trace ? (
          <>
            <span>Tracing</span>
            <b dir="auto">{landmark(trace.task)}</b>
            <span>
              {[
                trace.upstream ? `waits on ${trace.upstream}` : "nothing in its way",
                trace.downstream ? `unlocks ${trace.downstream}` : "unlocks nothing yet",
              ].join(" · ")}
            </span>
          </>
        ) : (
          <>
            <span className={css.legendKey}>
              <ZapIcon aria-hidden fill="currentColor" style={{ color: "var(--fb-needs-text)" }} />
              Core lever
            </span>
            <span className={css.legendKey}>
              <i aria-hidden className={css.legendLine} data-cleared="" />
              Cleared by finished work
            </span>
            <span className={css.legendKey}>
              <i aria-hidden className={css.legendLine} />
              Unlocks next
            </span>
          </>
        )}
      </div>
    </div>
  );
}

function TrackView({
  track,
  context,
  trace,
}: {
  track: Track;
  context: TileContext;
  trace: Trace | null;
}) {
  return (
    <li className={css.track} data-fable-track={track.id}>
      <div className={css.trackInner} style={{ width: track.width, height: track.height }}>
        <svg aria-hidden className={css.routes} width={track.width} height={track.height}>
          {track.stubs.map((stub) => {
            const lit = trace
              ? stub.keys.some((key) => trace.edges.has(key))
                ? "on"
                : "off"
              : undefined;
            return (
              <path
                key={stub.to}
                className={css.route}
                data-cleared=""
                data-trace={lit}
                d={`M ${stub.x - stubWidth + 22} ${stub.y} L ${stub.x - 1} ${stub.y} M ${stub.x - 7} ${stub.y - 5} L ${stub.x - 1} ${stub.y} L ${stub.x - 7} ${stub.y + 5}`}
              />
            );
          })}
          {track.routes.map((route) => {
            const lit = trace ? (trace.edges.has(route.key) ? "on" : "off") : undefined;
            return (
              <g key={route.key} data-route={route.key}>
                <path className={css.route} d={route.path} data-trace={lit} />
                {lit === "on" ? <path className={css.flow} d={route.path} /> : null}
                <circle
                  className={css.routeEnd}
                  cx={route.start.x}
                  cy={route.start.y}
                  r={3.5}
                  data-trace={lit}
                />
                <path
                  className={css.route}
                  d={`M ${route.end.x - 7} ${route.end.y - 5} L ${route.end.x - 1} ${route.end.y} L ${route.end.x - 7} ${route.end.y + 5}`}
                  data-trace={lit}
                />
              </g>
            );
          })}
        </svg>
        {track.stubs.map((stub) => {
          const names = stub.tasks.map((task) => landmark(task)).join(", ");
          return (
            <button
              key={stub.to}
              type="button"
              className={css.stub}
              data-fable-stub={stub.to}
              style={{ left: stub.x - stubWidth, top: stub.y - 11 }}
              aria-label={`Cleared prerequisite: ${names}. Open it.`}
              onPointerEnter={() => context.onHover(stub.to)}
              onPointerLeave={() => context.onHover(null)}
              onClick={() => context.onPick(stub.tasks[0]!.id)}
            >
              <CheckIcon aria-hidden />
              {stub.tasks.length > 1 ? <span>{stub.tasks.length}</span> : null}
            </button>
          );
        })}
        {track.stations.map((station) => (
          <Tile key={station.task.id} station={station} context={context} />
        ))}
      </div>
    </li>
  );
}

function Shelf({
  label,
  hint,
  tasks,
  context,
  limit,
  time = false,
  name,
}: {
  label: string;
  hint: string;
  tasks: readonly Task[];
  context: TileContext;
  /** Rows shown before the shelf is opened. */
  limit: number;
  time?: boolean;
  name: string;
}) {
  const [open, setOpen] = useState(false);
  if (!tasks.length) return null;
  const shown = open ? tasks : tasks.slice(0, limit);
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section className={css.shelf} data-fable-shelf={name}>
      <div className={css.zoneHead}>
        <h2>{label}</h2>
        <span>{`${tasks.length} · ${hint}`}</span>
        {tasks.length > limit ? (
          <button
            type="button"
            className={css.act}
            data-tone="quiet"
            style={{ marginLeft: "auto", alignSelf: "center" }}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Chevron aria-hidden />
            {open ? "Show fewer" : `Show all ${tasks.length}`}
          </button>
        ) : null}
      </div>
      {shown.length ? (
        <div className={css.shelfGrid} data-wide={time ? "" : undefined}>
          {shown.map((task) =>
            time ? (
              <DoneRow key={task.id} task={task} context={context} />
            ) : (
              <Strip key={task.id} task={task} context={context} />
            ),
          )}
        </div>
      ) : null}
    </section>
  );
}

export function BoardView({
  board,
  context,
  trace,
  domain,
  filtered,
  otherCount,
  onReset,
  onShowDomain,
}: {
  board: BoardModel;
  context: TileContext;
  trace: Trace | null;
  domain: TaskDomain;
  /** A search or filter is narrowing the board. */
  filtered: boolean;
  otherCount: number;
  onReset: () => void;
  onShowDomain: (domain: TaskDomain) => void;
}) {
  const other: TaskDomain = domain === "factory" ? "personal" : "factory";
  if (!board.count)
    return (
      <div className={css.empty} role="status">
        {filtered ? (
          <>
            <p>No tasks match these filters.</p>
            <button type="button" className={css.act} onClick={onReset}>
              Clear filters
            </button>
          </>
        ) : (
          <>
            <p>
              {domain === "factory"
                ? "The Factory is clear. New work arrives through Intake, or add a task yourself."
                : "Nothing personal is open. Goals and errands you add will show up here."}
            </p>
            {otherCount ? (
              <button type="button" className={css.act} onClick={() => onShowDomain(other)}>
                {other === "factory"
                  ? `Show ${otherCount} Factory tasks`
                  : `Show ${otherCount} Personal tasks`}
              </button>
            ) : null}
          </>
        )}
      </div>
    );
  const loose = board.groups.reduce((sum, group) => sum + group.tasks.length, 0);
  return (
    <>
      <div className={css.zones}>
        {board.tracks.length ? (
          <section className={css.zone} data-zone="chains">
            <div className={css.zoneHead}>
              <h2>Dependency chains</h2>
              <span>{`${board.tracks.length} · left unlocks right · most leverage first`}</span>
            </div>
            <ol className={css.tracks}>
              {board.tracks.map((track) => (
                <TrackView key={track.id} track={track} context={context} trace={trace} />
              ))}
            </ol>
          </section>
        ) : null}
        {board.groups.length ? (
          <section className={css.zone} data-zone="ledger">
            <div className={css.zoneHead}>
              <h2>{board.tracks.length ? "Independent" : "Open work"}</h2>
              <span>{`${loose} · nothing in the way`}</span>
            </div>
            <div className={css.ledger}>
              {board.groups.map((group) => (
                <section key={group.key} className={css.group} data-fable-group={group.key}>
                  <h3 className={css.groupHead}>
                    {group.cluster ? (
                      <span
                        aria-hidden
                        className={css.toneDot}
                        data-tone={clusterTone(group.cluster) ?? undefined}
                      />
                    ) : null}
                    <bdi>{group.name}</bdi>
                    <span>{group.tasks.length}</span>
                  </h3>
                  {group.tasks.map((task) => (
                    <Strip key={task.id} task={task} context={context} />
                  ))}
                </section>
              ))}
            </div>
          </section>
        ) : null}
      </div>
      <div className={css.shelves}>
        <Shelf
          name="completed"
          label="Recently completed"
          hint="proved and shipped"
          tasks={board.completed}
          context={context}
          limit={6}
          time
        />
        <Shelf
          name="parked"
          label="Parked"
          hint="shelved until you bring it back"
          tasks={board.parked}
          context={context}
          limit={3}
        />
      </div>
    </>
  );
}
