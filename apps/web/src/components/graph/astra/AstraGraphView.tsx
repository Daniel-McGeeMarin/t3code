// oxlint-disable t3code/no-untranslated-copy -- The Astra skin intentionally ships English copy outside the shared translation catalogs.
import {
  domainCounts,
  factoryClusters,
  initialGraphFilter,
  landmark,
  nestedSubtasks,
  revealFilter,
  visibleTask,
  type GraphFilter,
} from "@t3tools/client-runtime/state/task-graph";
import { useRouter } from "@tanstack/react-router";
import {
  BotIcon,
  CheckIcon,
  InboxIcon,
  ListFilterIcon,
  PlusIcon,
  SearchIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { isElectron } from "../../../env";
import { isEditableFocused } from "../../../lib/editableFocus";
import { randomUUID } from "../../../lib/utils";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { TaskDialog, type Creation } from "../GraphControls";
import type { GraphSkinProps } from "../graphSkin";
import { Inspector } from "./Inspector";
import { Lineup } from "./Lineup";
import { Chat, Cluster, type Board } from "./TaskCard";
import { TreeCanvas } from "./TreeCanvas";
import s from "./astra.module.css";

function Intake({ view }: { view: Board }) {
  const [open, setOpen] = useState(false);
  const [requestId, setRequestId] = useState(() => randomUUID());
  const [started, setStarted] = useState(false);
  const { commands, data } = view;
  const triage = async () => {
    const result = await commands.submit({
      environmentId: data.environmentId,
      action: "triage",
      requestId,
    });
    if (result?.runId) {
      setStarted(true);
      setRequestId(randomUUID());
    }
  };
  const label = `Pending triage (${data.intakeCount})`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<button type="button" className={s.button} />}
        data-graph-intake={data.intakeCount ? "pending" : "clear"}
        aria-label={label}
      >
        <InboxIcon aria-hidden />
        <span className={s.caption}>Pending triage</span>({data.intakeCount})
      </PopoverTrigger>
      <PopoverPopup width="md" align="end" aria-label={label}>
        <div className={s.menu}>
          <strong>{label}</strong>
          {data.intakeCount ? (
            <div className={s.list}>
              {data.nodes
                .filter((node) => node.triageState === "intake")
                .map((node) => (
                  <div key={node.id} className={s.intakeRow}>
                    <button
                      type="button"
                      className={s.row}
                      onClick={() => {
                        setOpen(false);
                        view.onPick(node.id);
                      }}
                    >
                      <span className={s.priority}>{node.priority.toUpperCase()}</span>
                      <bdi>{landmark(node)}</bdi>
                    </button>
                    <Chat node={node} view={view} />
                  </div>
                ))}
            </div>
          ) : (
            <p>No tasks or handoffs waiting for triage.</p>
          )}
          {started ? (
            <p role="status">
              <CheckIcon aria-hidden />
              Triage started
            </p>
          ) : null}
          {!view.readOnly ? (
            <button
              type="button"
              className={s.primary}
              disabled={!data.intakeCount || commands.busy}
              onClick={() => void triage()}
            >
              Run Plan Triage
            </button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function AstraGraphView(props: GraphSkinProps) {
  const { index, selected, onPick, onSelectSkin, onClose, commands, skin } = props;
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [creation, setCreation] = useState<Creation | null>(null);
  const [current, setCurrent] = useState<GraphFilter>(initialGraphFilter);
  const node = selected ? index.tasks.get(selected) : null;
  const [revealed, setRevealed] = useState<typeof node>(null);
  const changed =
    node?.id !== revealed?.id ||
    node?.domain !== revealed?.domain ||
    node?.owner !== revealed?.owner;
  const filter = node && changed ? revealFilter(node, index, current) : current;
  if (changed) {
    setRevealed(node);
    if (filter !== current) setCurrent(filter);
  }
  const readOnly = props.readOnly || commands.readOnly;
  const view: Board = {
    ...props,
    readOnly,
    commands: readOnly ? { ...commands, readOnly } : commands,
    nesting: nestedSubtasks(index, filter),
  };
  const update = (next: GraphFilter) => {
    setCurrent(next);
    if (selected && (!node || !visibleTask(node, index, next))) onPick();
  };
  const counts = domainCounts(index, filter);
  const factory = filter.domainScope === "factory";
  const clusters = factory ? factoryClusters(index, { ...filter, query: "" }) : [];
  const clusterChips =
    factory && (clusters.length || filter.cluster) ? (
      <div className={s.chips} role="group" aria-label="Factory cluster">
        <button
          type="button"
          className={s.button}
          aria-pressed={!filter.cluster}
          onClick={() => update({ ...filter, cluster: null })}
        >
          All clusters
        </button>
        {clusters.map(({ name, count }) => {
          const active = name.toLowerCase() === filter.cluster?.toLowerCase();
          return (
            <button
              type="button"
              key={name}
              className={s.button}
              aria-pressed={active}
              onClick={() => update({ ...filter, cluster: active ? null : name })}
            >
              <Cluster name={name} />
              <span>{count}</span>
            </button>
          );
        })}
      </div>
    ) : null;
  const clear = () => update({ ...initialGraphFilter, domainScope: filter.domainScope });
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    const el = root.current;
    if (
      !el ||
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      creation
    )
      return;
    const doc = el.ownerDocument;
    if (doc.activeElement !== doc.body && !el.contains(doc.activeElement)) return;
    if (event.key === "/" && !isEditableFocused(event.target)) {
      event.preventDefault();
      search.current?.focus();
      search.current?.select();
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (event.target === search.current) {
      if (filter.query) update({ ...filter, query: "" });
      else search.current?.blur();
    } else if (selected && !router.state.location.state.graphReturnOnEscape) onPick();
    else onClose();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Shortcuts also work before focus has entered the graph from the sidebar.
  useEffect(() => {
    const doc = root.current?.ownerDocument;
    if (!doc) return;
    const handle = (event: KeyboardEvent) => shortcut(event);
    doc.addEventListener("keydown", handle);
    return () => doc.removeEventListener("keydown", handle);
  }, []);
  return (
    <div className={s.root} ref={root} data-astra-graph="">
      <WorkspacePageHeader electron={isElectron} data-graph-toolbar="">
        <h1 className="sr-only">Task graph</h1>
        <div className={s.domains} role="group" aria-label="Graph view">
          {(["factory", "personal"] as const).map((domain) => (
            <button
              key={domain}
              type="button"
              data-graph-domain={domain}
              aria-pressed={filter.domainScope === domain}
              onClick={() => update({ ...filter, domainScope: domain, cluster: null })}
            >
              {domain === "factory" ? "Factory" : "Personal"}
              <span>{counts[domain]}</span>
            </button>
          ))}
        </div>
        <div className={s.toolbar}>
          <div className={s.search}>
            <SearchIcon aria-hidden />
            <input
              type="search"
              ref={search}
              placeholder="Search"
              aria-label="Search tasks"
              aria-keyshortcuts="/"
              value={filter.query ?? ""}
              onChange={(event) => update({ ...filter, query: event.target.value })}
            />
            {!filter.query ? <kbd>/</kbd> : null}
          </div>
          <div className={s.filters}>
            {clusterChips}
            <Popover>
              <PopoverTrigger
                render={<button type="button" className={s.icon} />}
                aria-label="Graph filters"
                aria-pressed={!!filter.cluster || filter.allOwners}
              >
                <ListFilterIcon aria-hidden />
              </PopoverTrigger>
              <PopoverPopup width="sm" padding="compact" aria-label="Graph filters">
                <div className={s.menu}>
                  {clusterChips}
                  <button
                    type="button"
                    className={s.button}
                    aria-pressed={filter.allOwners}
                    onClick={() => update({ ...filter, allOwners: !filter.allOwners })}
                  >
                    <UsersIcon aria-hidden /> All owners
                  </button>
                </div>
              </PopoverPopup>
            </Popover>
          </div>
          {readOnly || commands.busy ? (
            <span role="status">{readOnly ? "Read only" : "Saving…"}</span>
          ) : null}
          <Intake view={view} />
          <button
            type="button"
            className={s.button}
            data-graph-manager=""
            aria-label="Open Manager"
            onClick={props.onOpenManager}
          >
            <BotIcon aria-hidden />
            <span className={s.caption}>Open Manager</span>
          </button>
          {!readOnly ? (
            <button
              type="button"
              aria-label="New task"
              className={s.primary}
              disabled={commands.busy}
              onClick={() => setCreation({ kind: "create", domain: filter.domainScope })}
            >
              <PlusIcon aria-hidden />
              <span className={s.caption}>New task</span>
            </button>
          ) : null}
        </div>
        <div className={s.skins} role="group" aria-label="Graph skin">
          {(["fable", "astra"] as const).map((id) => (
            <button
              type="button"
              key={id}
              data-graph-skin={id}
              aria-pressed={id === skin}
              onClick={() => onSelectSkin(id)}
            >
              {id === "fable" ? "Fable" : "Astra"}
            </button>
          ))}
        </div>
        <button type="button" className={s.icon} aria-label="Close graph" onClick={onClose}>
          <XIcon aria-hidden />
        </button>
      </WorkspacePageHeader>
      <div className={s.workspace}>
        <div className={s.main}>
          <TreeCanvas view={view} filter={filter} reset={clear} />
          {factory ? <Lineup view={view} /> : null}
        </div>
        {node ? <Inspector key={node.id} node={node} view={view} onCreate={setCreation} /> : null}
        {selected && !node ? (
          <div className={s.missing} role="status">
            Task unavailable
            <button type="button" aria-label="Dismiss" className={s.icon} onClick={() => onPick()}>
              <XIcon aria-hidden />
            </button>
          </div>
        ) : null}
      </div>
      {creation ? (
        <TaskDialog
          creation={creation}
          index={index}
          commands={view.commands}
          onClose={() => setCreation(null)}
          onCreated={(id, domainScope) => {
            setCreation(null);
            setCurrent({ ...initialGraphFilter, domainScope });
            onPick(id);
          }}
        />
      ) : null}
    </div>
  );
}
