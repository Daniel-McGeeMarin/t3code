// oxlint-disable t3code/no-untranslated-copy -- Astra graph skin uses English copy.
import {
  domainCounts,
  factoryClusters,
  landmark,
  type GraphFilter,
} from "@t3tools/client-runtime/state/task-graph";
import {
  CheckIcon,
  FactoryIcon,
  InboxIcon,
  MessagesSquareIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { isElectron } from "../../../env";
import { randomUUID } from "../../../lib/utils";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { GraphSearch } from "../GraphControls";
import { GraphSkinSelect } from "../GraphSkinSelect";
import type { GraphSkinProps } from "../graphSkin";
import { HintButton, Cluster } from "./Tasks";
import s from "./board.module.css";

function Intake({ data, commands, onPick }: GraphSkinProps) {
  const [open, setOpen] = useState(false);
  const [requestId, setRequestId] = useState(randomUUID);
  const [ran, setRan] = useState(false);
  const triage = async () => {
    const result = await commands.submit({
      environmentId: data.environmentId,
      action: "triage",
      requestId,
    });
    if (result?.runId) {
      setRan(true);
      setRequestId(randomUUID());
    }
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setRan(false);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            data-graph-intake={data.intakeCount ? "pending" : "clear"}
            aria-label={`Intake (${data.intakeCount})`}
          />
        }
      >
        <InboxIcon />
        <span className={s.optional}>Intake</span> ({data.intakeCount})
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" aria-label="Intake">
        <h2 className="mb-2 text-sm font-semibold">Intake</h2>
        <div className="mb-3 max-h-[45dvh] overflow-y-auto">
          {data.intakeCount ? (
            data.nodes
              .filter((t) => t.triageState === "intake")
              .map((t) => (
                <HintButton
                  type="button"
                  key={t.id}
                  className="flex w-full cursor-pointer gap-2 rounded-md p-2 text-left text-sm hover:bg-accent"
                  hint={t.title}
                  onClick={() => {
                    setOpen(false);
                    onPick(t.id);
                  }}
                >
                  <span className="font-mono text-muted-foreground">
                    {t.priority.toUpperCase()}
                  </span>
                  <span className="line-clamp-3 wrap-anywhere">{landmark(t)}</span>
                </HintButton>
              ))
          ) : (
            <p className="text-sm text-muted-foreground">No tasks waiting for triage.</p>
          )}
        </div>
        {ran ? (
          <div role="status" className="text-sm">
            Plan Triage started
          </div>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={!data.intakeCount || commands.busy || commands.readOnly}
            onClick={() => void triage()}
          >
            Run Plan Triage
          </Button>
        )}
      </PopoverPopup>
    </Popover>
  );
}

type Filters = { filter: GraphFilter; change: (filter: GraphFilter) => void };

function FiltersMenu({ filter, change, index }: Filters & Pick<GraphSkinProps, "index">) {
  const clusters = filter.domainScope === "factory" ? factoryClusters(index, filter) : [];
  const active = !!filter.cluster || filter.allOwners || !filter.includeParked;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button size="sm" variant={active ? "secondary" : "ghost"} aria-label="Filter tasks" />
        }
      >
        <SlidersHorizontalIcon />
        <span className={s.optional}>{active ? "Filtered" : "Filters"}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" width="sm" aria-label="Filter tasks">
        <div className="space-y-2 text-sm">
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={filter.allOwners}
              onChange={(e) => change({ ...filter, allOwners: e.currentTarget.checked })}
            />
            All owners
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={filter.includeParked}
              onChange={(e) => change({ ...filter, includeParked: e.currentTarget.checked })}
            />
            Include parked
          </label>
          {clusters.length || filter.cluster ? (
            <div
              role="group"
              aria-label="Factory cluster"
              className="mt-4 max-h-[48dvh] overflow-y-auto border-t border-border pt-2"
            >
              <button
                type="button"
                className={s.choice}
                aria-pressed={!filter.cluster}
                onClick={() => change({ ...filter, cluster: null })}
              >
                All clusters{!filter.cluster && <CheckIcon size={15} />}
              </button>
              {clusters.map(({ name, count }) => {
                const chosen = name.toLowerCase() === filter.cluster?.toLowerCase();
                return (
                  <button
                    type="button"
                    key={name}
                    className={s.choice}
                    aria-pressed={chosen}
                    onClick={() => change({ ...filter, cluster: chosen ? null : name })}
                  >
                    <Cluster name={name} />
                    {chosen ? <CheckIcon size={15} /> : count}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function Toolbar({
  board,
  filter,
  change,
  create,
}: Filters & { board: GraphSkinProps; create: () => void }) {
  const { index, skin, onSelectSkin, onOpenManager, onClose, commands, readOnly } = board;
  const counts = domainCounts(index, filter);
  return (
    <WorkspacePageHeader electron={isElectron} className={s.toolbar} data-graph-toolbar="">
      <h1 className="sr-only">Task graph</h1>
      <div className={s.tools}>
        <div className={s.domains} role="group" aria-label="Graph view">
          {(["factory", "personal"] as const).map((domain) => (
            <button
              key={domain}
              type="button"
              data-graph-domain={domain}
              aria-pressed={filter.domainScope === domain}
              onClick={() => change({ ...filter, domainScope: domain, cluster: null })}
            >
              {domain === "factory" ? <FactoryIcon size={15} /> : <UserRoundIcon size={15} />}
              {domain === "factory" ? "Factory" : "Personal"} <span>{counts[domain]}</span>
            </button>
          ))}
        </div>
        <GraphSearch
          value={filter.query ?? ""}
          onChange={(query) => change({ ...filter, query })}
        />
        <FiltersMenu index={index} filter={filter} change={change} />
        {filter.cluster && (
          <HintButton
            type="button"
            className={s.removeFilter}
            hint="Clear cluster"
            onClick={() => change({ ...filter, cluster: null })}
          >
            <Cluster name={filter.cluster} />
            <XIcon size={14} />
          </HintButton>
        )}
      </div>
      <span className={s.drag} />
      <div className={s.actions}>
        {commands.busy && (
          <span role="status" className={s.optional}>
            Saving…
          </span>
        )}
        {readOnly && <span>Read only</span>}
        <Intake {...board} />
        <Button
          size="sm"
          variant="ghost"
          data-graph-manager=""
          aria-label="Manager"
          onClick={onOpenManager}
        >
          <MessagesSquareIcon />
          <span className={s.optional}>Manager</span>
        </Button>
        {!readOnly && (
          <Button size="sm" aria-label="New task" disabled={commands.busy} onClick={create}>
            <PlusIcon />
            <span className={s.optional}>New task</span>
          </Button>
        )}
      </div>
      <div className={s.end}>
        <GraphSkinSelect skin={skin} onSelectSkin={onSelectSkin} />
        <Button size="icon-sm" variant="ghost" aria-label="Close graph" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
    </WorkspacePageHeader>
  );
}
