// oxlint-disable t3code/no-untranslated-copy -- The Astra skin intentionally ships English copy outside the shared translation catalogs.
import { taskRosterKey } from "@t3tools/client-runtime/state/focus";
import { landmark } from "@t3tools/client-runtime/state/task-graph";
import { MessageSquareIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { RosterStepper } from "../../sidebar/RosterStepper";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Chat, Phase, clusterStyle, lineupAction, type Board } from "./TaskCard";
import s from "./astra.module.css";

function VacantSlot({ view, number }: { view: Board; number: number }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const candidates = open
    ? [...view.index.tasks.values()].filter(
        (node) =>
          lineupAction(node, view) === "add" &&
          [node.title, node.landmark, node.project].some((text) =>
            text?.toLowerCase().includes(query.trim().toLowerCase()),
          ),
      )
    : [];
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
      }}
    >
      <PopoverTrigger
        disabled={view.readOnly}
        render={<button type="button" className={s.emptySlot} />}
        aria-label={`Empty slot ${number}. Pick a task`}
      >
        <PlusIcon aria-hidden /> Empty slot
      </PopoverTrigger>
      <PopoverPopup width="md" side="top" padding="compact" aria-label="Add to lineup">
        <div className={s.menu}>
          <label className={s.search}>
            <SearchIcon aria-hidden />
            <input
              type="search"
              aria-label="Find a lineup task"
              placeholder="Find a task"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className={s.list}>
            {candidates.map((node) => (
              <button
                key={node.id}
                type="button"
                className={s.row}
                onClick={() => {
                  view.lineup.add(taskRosterKey(node.id));
                  setOpen(false);
                }}
              >
                <span>
                  <bdi>{landmark(node)}</bdi>
                  <Phase node={node} view={view} />
                </span>
                <span className={s.lock}>
                  <PlusIcon aria-hidden />
                  Lock in
                </span>
              </button>
            ))}
            {!candidates.length ? <p>{query ? "No matches" : "No other tasks available"}</p> : null}
          </div>
          {view.lineup.roster.emptySlots > 0 &&
          [...view.lineup.roster.offKeys].some(
            (key) => !view.lineup.roster.benchedKeys.has(key),
          ) ? (
            <button
              type="button"
              className={s.button}
              onClick={() => {
                view.lineup.fill();
                setOpen(false);
              }}
            >
              Fill open slots by priority
            </button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function Lineup({ view }: { view: Board }) {
  const { lineup, readOnly } = view;
  const { roster, members } = lineup;
  return (
    <div className={s.dock} role="group" aria-label="Factory lineup" data-lineup-tray="">
      <div className={s.capacity}>
        <span data-graph-lineup="">
          Lineup{" "}
          <b>
            {roster.filled}/{roster.size}
          </b>
        </span>
        <RosterStepper
          size={roster.size}
          disabled={readOnly}
          onResize={(delta) => lineup.resize(delta, roster)}
        />
      </div>
      <ol>
        {members.map(({ key, row }, index) => {
          const task = key.startsWith("node:")
            ? view.index.tasks.get(key.slice("node:".length))
            : undefined;
          const thread = row?.kind === "thread" ? row.thread : null;
          const title = task
            ? landmark(task)
            : row?.kind === "task"
              ? row.landmark || row.title
              : thread?.title || `Slot ${index + 1}`;
          return (
            <li
              key={key}
              className={s.slot}
              data-lineup-slot="filled"
              style={clusterStyle(task?.project ?? null)}
            >
              <button
                type="button"
                className={s.member}
                disabled={!task && !thread}
                aria-label={`Slot ${index + 1} · ${title}`}
                onClick={() => {
                  if (task) view.onPick(task.id);
                  else if (thread)
                    view.onOpenChat({ environmentId: thread.environmentId, threadId: thread.id });
                }}
              >
                <span className={s.number}>{String(index + 1).padStart(2, "0")}</span>
                <bdi>{title}</bdi>
                {task ? (
                  <Phase node={task} view={view} />
                ) : thread ? (
                  <span>
                    <MessageSquareIcon aria-hidden /> Open chat
                  </span>
                ) : null}
              </button>
              <div className={s.memberActions}>
                {!readOnly ? (
                  <button
                    type="button"
                    data-lineup-action="remove"
                    className={s.icon}
                    aria-label={`Remove ${title} from the lineup`}
                    onClick={() => lineup.remove(key)}
                  >
                    <XIcon aria-hidden />
                  </button>
                ) : null}
                {task?.threadId ? <Chat node={task} view={view} /> : null}
              </div>
            </li>
          );
        })}
        {Array.from(
          { length: roster.size - members.length },
          (_, at) => members.length + at + 1,
        ).map((number) => (
          <li key={`empty-${number}`} data-lineup-slot="empty">
            <VacantSlot view={view} number={number} />
          </li>
        ))}
      </ol>
    </div>
  );
}
