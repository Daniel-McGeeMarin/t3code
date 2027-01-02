import { isReleasePaused } from "@t3tools/client-runtime/state/factory-board";
import { taskNeighbors } from "@t3tools/client-runtime/state/factory-agent-graph";
import { focusTime, rosterHasOpenSlot, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  graphSubject,
  landmark,
  leverageLabel,
  linkedFactoryProgress,
  matchTaskProject,
  needsTaskDetail,
  openBlockers,
  parentChat,
  taskBand,
  teammate,
  taskDomainLabel,
  taskPriorities,
  taskKindLabel,
  taskPhase,
  type Task,
  type GraphIndex,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import {
  taskDomain,
  type FactoryFounderOverride,
  type FactoryGraphEdge,
  type FactoryGraphReport,
} from "@t3tools/contracts/factory";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowDownToLineIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
  Clock3Icon,
  FileTextIcon,
  MessageSquareIcon,
  PanelRightIcon,
  PlayIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  XIcon,
  ZapIcon,
  ZapOffIcon,
  Trash2Icon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { queuePinLabel, type useFactoryLineup } from "../../hooks/useFactoryRoster";
import { useProjects } from "../../state/entities";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { TaskMarkdown } from "./TaskMarkdown";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { cn, randomUUID } from "../../lib/utils";
import { incidentTheme } from "../watch/incidentLook";
import { TaskAgentGraph } from "./AgentGraph";
import { FactoryProgress, Phase, TaskIcon, OwnerPill } from "./GraphPrimitives";
import { autonomyOf, ownership } from "./astra/factory";
import {
  FactoryMeta,
  NeedsYouCard,
  NewTurnButton,
  OwnerPanel,
  ProgressLine,
  ReopenTurn,
} from "./astra/FactoryControls";
import { FounderOverrideList } from "./astra/FounderOverrides";
import { TurnsBadge } from "./astra/TaskRun";
import { TurnStatusView } from "./astra/TurnStatusView";
import { taskBlockers } from "./astra/flow";
import {
  Choice,
  hasTurnChat,
  openTurnChat,
  workerThread,
  ParentChatChoices,
  TaskPicker,
  type Creation,
  type GraphCommands,
} from "./GraphControls";

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">{label}</h3>
      {children}
    </section>
  );
}

function Report({ node, commands }: { node: Task; commands: GraphCommands }) {
  const gt = useGT();
  const { environmentId } = commands;
  const [expanded, setExpanded] = useState(false);
  const result = useEnvironmentQuery(
    focusEnvironment.graphReport({ environmentId, input: { environmentId, nodeId: node.id } }),
  );
  const report = result.data;
  const summary = report?.summary || node.reportSummary;
  const tiers = report && report.tier !== "1m" && summary;
  return (
    <section className="min-w-0 space-y-3 border-y border-border/65 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-medium">
          <FileTextIcon aria-hidden className="size-3.5 text-muted-foreground" />
          {report?.source === "ledger" ? gt`Thread summary` : gt`Submitted report`}
        </h3>
        {tiers ? (
          <ToggleGroup
            aria-label={gt`Report detail`}
            value={[expanded ? report.tier : "1m"]}
            onValueChange={(v) => {
              if (v[0]) setExpanded(v[0] !== "1m");
            }}
          >
            <Toggle value="1m">1m</Toggle>
            <Toggle value={report.tier}>{report.tier}</Toggle>
          </ToggleGroup>
        ) : report ? (
          <span className="font-mono text-2xs text-muted-foreground">{report.tier}</span>
        ) : null}
      </div>
      {report || summary ? (
        <TaskMarkdown
          text={(tiers && !expanded ? summary : report?.body) || summary || ""}
          environmentId={environmentId}
        />
      ) : !result.error ? (
        <p role="status" className="text-xs text-muted-foreground">
          <T>Loading report…</T>
        </p>
      ) : null}
      {report?.verifiedStatus ? (
        <Section label={gt`Verified`}>
          <TaskMarkdown text={report.verifiedStatus} environmentId={environmentId} />
        </Section>
      ) : null}
      {report?.safeToClose != null ? (
        <p
          className={
            report.safeToClose ? "text-xs text-success-foreground" : "text-xs text-status-attention"
          }
        >
          {report.safeToClose ? gt`Safe to close` : gt`Follow-up needed`}
        </p>
      ) : null}
      {result.error ? (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <T>Full report unavailable.</T>
          <Button size="xs" variant="ghost-muted" onClick={result.refresh}>
            <T>Retry</T>
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function SubmitReport({
  node,
  commands,
  onClose,
}: {
  node: Task;
  commands: GraphCommands;
  onClose: () => void;
}) {
  const gt = useGT();
  const [tier, setTier] = useState<FactoryGraphReport["tier"]>("1m");
  const [summary, setSummary] = useState("");
  const [body, setBody] = useState("");
  const [verified, setVerified] = useState("");
  const [safe, setSafe] = useState("no");
  const submit = async () => {
    const saved = await commands.submit({
      ...graphSubject(commands.environmentId, node),
      action: "submit_report",
      tier,
      summary: summary.trim(),
      body: body.trim(),
      verifiedStatus: verified.trim(),
      safeToClose: safe === "yes",
    });
    if (saved) onClose();
  };
  return (
    <section className="space-y-2 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          <T>Submit report</T>
        </h3>
        <ToggleGroup
          aria-label={gt`Report length`}
          value={[tier]}
          onValueChange={(values) => {
            const v = values[0];
            if (v === "1m" || v === "5m" || v === "15m") setTier(v);
          }}
        >
          <Toggle value="1m">1m</Toggle>
          <Toggle value="5m">5m</Toggle>
          <Toggle value="15m">15m</Toggle>
        </ToggleGroup>
      </div>
      <Input
        value={summary}
        size="sm"
        onChange={(e) => setSummary(e.target.value)}
        aria-label={gt`Summary`}
        placeholder={gt`Summary`}
      />
      <Textarea
        rows={4}
        size="sm"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        aria-label={gt`Report body`}
        placeholder={gt`What changed, evidence, and risks`}
      />
      <Input
        value={verified}
        size="sm"
        onChange={(e) => setVerified(e.target.value)}
        aria-label={gt`Verification status`}
        placeholder={gt`Verification status`}
      />
      <Choice
        label={gt`Safe to close`}
        value={safe}
        options={[
          { value: "no", label: gt`Follow-up needed` },
          { value: "yes", label: gt`Safe to close` },
        ]}
        onChange={setSafe}
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          size="sm"
          disabled={
            !summary.trim() ||
            !verified.trim() ||
            !body.trim() ||
            commands.busy ||
            commands.readOnly
          }
          onClick={() => void submit()}
        >
          <T>Submit report</T>
        </Button>
      </div>
    </section>
  );
}

/** Starting an agent on a task: its prompt draft, its workspace and the command itself. */
function useAgentStart(
  node: Task,
  commands: GraphCommands,
  onOpen: (ref: ScopedThreadRef, draft?: string) => void,
  external: boolean,
) {
  const { environmentId, readOnly, busy } = commands;
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.archivedAt);
  const [chosen, setChosen] = useState<ProjectId | null>(null);
  const [edit, setEdit] = useState<{ prompt: string; revision: Task["revision"] } | null>(null);
  const [requestId] = useState(() => randomUUID());
  const detailPending = needsTaskDetail(node);
  const original = node.starterPrompt ?? "";
  const prompt = edit?.prompt ?? original;
  const obsolete = !!edit && edit.revision !== node.revision && prompt !== original;
  const projectId = matchTaskProject(node.project, projects, chosen);
  const done = taskBand(node) === "completed";
  const start = async () => {
    if (detailPending) return;
    const result = await commands.submit({
      ...graphSubject(environmentId, node),
      ...(external
        ? { action: "discuss" as const, requestId }
        : { action: "start" as const, starterPrompt: prompt.trim() || null }),
      ...(projectId ? { projectId } : {}),
    });
    if (result?.threadId)
      onOpen({ environmentId: result.environmentId, threadId: result.threadId }, result.draft);
  };
  const save = async () => {
    if (detailPending) return;
    const saved = await commands.submit({
      ...graphSubject(environmentId, node),
      action: "save_prompt",
      starterPrompt: prompt.trim() || null,
    });
    if (saved) setEdit(null);
  };
  return {
    projects,
    projectId,
    setChosen,
    edit,
    setEdit,
    original,
    prompt,
    obsolete,
    detailPending,
    done,
    canStart:
      !done &&
      node.triageState !== "parked" &&
      (node.state ? node.state === "ready" || node.state === "unstarted" : !workerThread(node)),
    disabled: readOnly || busy || obsolete || detailPending,
    saveBeforeStart: !!node.state && autonomyOf(node) === "auto" && prompt !== original,
    start,
    save,
  };
}

/** The starter prompt, context and workspace of a task. Its primary action sits in the footer. */
function AgentControls({
  external,
  node,
  commands,
  agent,
}: {
  external: boolean;
  node: Task;
  commands: GraphCommands;
  agent: ReturnType<typeof useAgentStart>;
}) {
  const gt = useGT();
  const { environmentId, readOnly, busy } = commands;
  const {
    projects,
    projectId,
    setChosen,
    edit,
    setEdit,
    original,
    prompt,
    obsolete,
    detailPending,
  } = agent;
  const { done, canStart, disabled, start, save } = agent;
  const workspace =
    !node.state && projects.length > 1 ? (
      <Choice
        label={gt`Agent workspace`}
        placeholder={gt`Choose a workspace`}
        options={projects.map((p) => ({ label: p.title, value: p.id }))}
        value={projectId}
        onChange={setChosen}
        disabled={busy}
      />
    ) : null;
  if (external)
    return readOnly ? null : (
      <section className="space-y-2">
        {workspace}
        <div className="flex flex-wrap items-center gap-2">
          {!done ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void commands.submit({ ...graphSubject(environmentId, node), action: "bump" })
              }
            >
              <ArrowUpIcon />
              {gt`Bump priority`}
            </Button>
          ) : null}
          <Button size="sm" disabled={busy} onClick={() => void start()}>
            <MessageSquareIcon />
            {gt`Chat about this`}
          </Button>
        </div>
      </section>
    );
  const starting = canStart && !readOnly;
  if (!canStart && !original && !node.contextPacket) return null;
  return (
    <section className="space-y-2">
      {original || canStart ? (
        <div className="space-y-1.5">
          <h3 className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
            <T>Starter prompt</T>
            {prompt !== original && !readOnly && !done ? (
              <Button size="xs" variant="ghost" onClick={() => void save()} disabled={disabled}>
                <T>Save prompt</T>
              </Button>
            ) : null}
          </h3>
          {readOnly || done ? (
            <TaskMarkdown text={prompt || gt`No starter prompt`} environmentId={environmentId} />
          ) : (
            <Textarea
              aria-label={gt`Starter prompt`}
              rows={2}
              size="sm"
              placeholder={gt`Leave blank to open a draft with the task context.`}
              value={prompt}
              disabled={busy || detailPending}
              onChange={(e) =>
                setEdit({ prompt: e.target.value, revision: edit?.revision ?? node.revision })
              }
            />
          )}
          {obsolete ? (
            <div className="flex items-center justify-between gap-1 text-xs text-status-attention">
              <T>This task changed while you were editing.</T>
              <Button size="xs" variant="ghost" onClick={() => setEdit(null)}>
                <T>Reload prompt</T>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {node.contextPacket ? (
        <details className="group rounded-lg border border-border/70 px-2.5 py-2">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <ChevronRightIcon
              aria-hidden
              className="size-3 transition-transform group-open:rotate-90"
            />
            <T>Context packet</T>
          </summary>
          <div className="pt-3">
            <TaskMarkdown text={node.contextPacket} environmentId={environmentId} />
          </div>
        </details>
      ) : null}
      {starting ? (
        <>
          {workspace}
          <p className="text-2xs text-muted-foreground">
            {node.blockedBy.length
              ? gt`Finish the prerequisites first.`
              : agent.saveBeforeStart
                ? gt`Save the edited prompt before starting.`
                : node.state
                  ? gt`Start queues the next turn.`
                  : prompt.trim()
                    ? gt`Sends the prompt and context.`
                    : gt`Opens a draft for you to send.`}
          </p>
        </>
      ) : null}
    </section>
  );
}

function Relationships({
  node,
  index,
  commands,
  onPick,
}: {
  node: Task;
  index: GraphIndex;
  commands: GraphCommands;
  onPick: (id: string) => void;
}) {
  const gt = useGT();
  const { environmentId, readOnly, busy } = commands;
  const complete = taskBand(node) === "completed";
  const incoming = index.incoming.get(node.id) ?? [];
  const outgoing = index.outgoing.get(node.id) ?? [];
  const editable = !readOnly && !complete && !teammate(node, index);
  const [editing, setEditing] = useState(false);
  const change = (action: "link" | "unlink", edge: FactoryGraphEdge) => {
    const source = index.tasks.get(edge.from);
    if (!source) return;
    void commands.submit({
      ...graphSubject(environmentId, source),
      action,
      targetNodeId: edge.to,
      edgeKind: edge.kind,
    });
  };
  const links = (label: string, entries: readonly FactoryGraphEdge[], up: boolean) => {
    if (!entries.length) return null;
    return (
      <Section label={label}>
        <div className="flex flex-wrap gap-1.5">
          {entries.map((edge) => {
            const other = index.tasks.get(up ? edge.from : edge.to);
            if (!other) return null;
            return (
              <div
                className="inline-flex min-w-0 max-w-full items-center gap-0.5"
                key={other.id + edge.kind}
              >
                <Button
                  variant="secondary"
                  size="xs-multiline"
                  aria-label={other.title}
                  onClick={() => onPick(other.id)}
                >
                  <span className="line-clamp-2 max-w-48 whitespace-normal wrap-anywhere">
                    {landmark(other)}
                  </span>
                </Button>
                {editing &&
                editable &&
                !teammate(other, index) &&
                taskBand(other) !== "completed" ? (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Unlink ${{ title: other.title }}`}
                    disabled={busy}
                    onClick={() => change("unlink", edge)}
                  >
                    <XIcon />
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      </Section>
    );
  };
  const alternatives = [...index.tasks.values()].filter(
    (n) => n.id !== node.id && !teammate(n, index) && taskBand(n) !== "completed",
  );
  const unique = (edges: readonly FactoryGraphEdge[]) =>
    edges.filter(
      (e) =>
        !edges.some(
          (another) => another.kind === "blocks" && another.from === e.from && another.to === e.to,
        ),
    );
  if (!editable && !incoming.length && !outgoing.length) return null;
  return (
    <section className="space-y-2.5">
      {links(
        gt`Depends on`,
        incoming.filter((e) => e.kind === "blocks"),
        true,
      )}
      {links(
        gt`Unlocks`,
        outgoing.filter((e) => e.kind === "blocks"),
        false,
      )}
      {links(
        gt`Parent`,
        unique(outgoing).filter((e) => e.kind === "parent"),
        false,
      )}
      {links(
        gt`Children`,
        unique(incoming).filter((e) => e.kind === "parent"),
        true,
      )}
      {links(
        gt`Retires`,
        outgoing.filter((e) => e.kind === "retires"),
        false,
      )}
      {links(
        gt`Retired by`,
        incoming.filter((e) => e.kind === "retires"),
        true,
      )}
      {editable ? (
        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="ghost-muted"
            size="xs"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? gt`Finish editing` : gt`Edit links`}
          </Button>
          {editing ? (
            <>
              <TaskPicker
                label={gt`Depends on`}
                items={alternatives.filter(
                  (n) => !incoming.some((e) => e.from === n.id && e.kind === "blocks"),
                )}
                disabled={busy}
                onChoose={(n) => change("link", { from: n.id, to: node.id, kind: "blocks" })}
              />
              <TaskPicker
                label={gt`Unlocks`}
                items={alternatives.filter(
                  (n) => !outgoing.some((e) => e.to === n.id && e.kind === "blocks"),
                )}
                disabled={busy}
                onChoose={(n) => change("link", { from: node.id, to: n.id, kind: "blocks" })}
              />
              {!node.parentId ? (
                <TaskPicker
                  label={gt`Parent`}
                  items={alternatives}
                  disabled={busy}
                  onChoose={(n) => change("link", { from: node.id, to: n.id, kind: "parent" })}
                />
              ) : null}
              <TaskPicker
                label={gt`Retires`}
                items={alternatives.filter(
                  (n) => !outgoing.some((e) => e.to === n.id && e.kind === "retires"),
                )}
                disabled={busy}
                onChoose={(n) => change("link", { from: node.id, to: n.id, kind: "retires" })}
              />
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function TaskInspector({
  node,
  index,
  nesting,
  commands,
  lineup,
  humanSeats = false,
  overrides = [],
  onResolveOverride,
  onPick,
  onClose,
  onOpen,
  onCreate,
}: {
  node: Task;
  index: GraphIndex;
  nesting: TaskNesting;
  commands: GraphCommands;
  lineup: ReturnType<typeof useFactoryLineup>;
  /** The Factory launches autonomous work itself, so the lineup seats a person's focus only. */
  humanSeats?: boolean;
  /** Pending founder overrides that name this task. */
  overrides?: readonly FactoryFounderOverride[];
  onResolveOverride?: (overrideId: string, decision: "approve" | "reject") => void;
  onPick: (id: string) => void;
  onClose: (reason: "button" | "escape") => void;
  onOpen: (ref: ScopedThreadRef, draft?: string) => void;
  onCreate: (creation: Creation) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const closeButton = useRef<HTMLButtonElement>(null);
  const [reporting, setReporting] = useState(false);
  const { busy, environmentId } = commands;
  const domain = taskDomain(node);
  const owner = teammate(node, index);
  const readOnly = commands.readOnly || !!owner;
  const done = taskBand(node) === "completed";
  const parked = node.triageState === "parked";
  const leverage = leverageLabel(node, index, m);
  const factory = linkedFactoryProgress(node, index);
  const dependencies = taskBlockers(node, index, nesting);
  const blockers = dependencies.length;
  const links = taskNeighbors(node, (id) => index.tasks.get(id), dependencies);
  const hasAgents =
    domain === "factory" &&
    (!!node.turns?.length ||
      !!node.activeAgent ||
      (node.turnsTotal ?? 0) > 0 ||
      (!!node.state && links.upstream.length + links.downstream.length > 0));
  const preparing = node.state === "unstarted" || node.state === "ready";
  const subtasks = nesting.subtasks.get(node.id) ?? [];
  // An unstarted subtask of a task with a chat can go to that chat instead of a new agent.
  const parent = readOnly ? null : parentChat(node, index);
  const agent = useAgentStart(node, commands, onOpen, !!owner);
  const chat = !owner && hasTurnChat(node, environmentId);
  const startable = !owner && !commands.readOnly && agent.canStart;
  const manage = !readOnly && !done;
  const act = (
    action: "accept_prereqs" | "promote" | "cram" | "uncram" | "park" | "unpark" | "done",
  ) => void commands.submit({ ...graphSubject(environmentId, node), action });
  const crammed = Boolean(node.crammedAt);
  const queued = Boolean(node.queueTopAt);
  // Who runs a task is a Factory question. An incident is run from the War Room.
  const owned = ownership(node);
  const canSetAutonomy = !readOnly && !done && node.kind !== "incident" && domain === "factory";
  // A finished or parked Factory task takes a new turn instead of a new chat.
  const reopenable = !readOnly && (node.state === "done" || node.state === "parked");
  const canTrash = !readOnly && !done && node.status !== "trashed";
  // Shown to every viewer, since a read-only one has no buttons to read the state from.
  // The lineup covers live Factory work. A personal task keeps its own cram.
  const rosterKey = taskRosterKey(node.id);
  const queuePinned = queued || !!lineup.settings.queuePinned?.includes(rosterKey);
  const inLineup = domain === "factory" && lineup.roster.keys.has(rosterKey);
  const offLineup =
    domain === "factory" &&
    !done &&
    !inLineup &&
    !owner &&
    !(humanSeats && owned === "auto") &&
    node.kind !== "errand" &&
    node.kind !== "incident";
  const lineupOpen = rosterHasOpenSlot(lineup.roster);
  const slotStatus = done
    ? null
    : inLineup
      ? gt`In lineup`
      : domain !== "factory" && crammed
        ? gt`Crammed in Now`
        : queued
          ? gt`Queued next`
          : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Move keyboard focus into each newly opened inspector without moving the graph viewport.
  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);
  return (
    <aside
      aria-label={gt`Task inspector`}
      data-task-inspector=""
      className={cn(
        incidentTheme,
        "absolute bg-(--incident-ground) inset-y-0 right-0 z-10 flex w-full min-w-0 flex-col border-l border-border/80 shadow-xl transition-[opacity,translate] duration-200 ease-out starting:translate-x-5 starting:opacity-0 motion-reduce:transition-none @3xl/graph:relative @3xl/graph:w-[min(45%,480px)] @3xl/graph:shrink-0 @3xl/graph:shadow-none",
      )}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.stopPropagation();
          onClose("escape");
        }
      }}
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4">
        <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
          <TaskIcon
            node={node}
            singleton={!index.incoming.has(node.id) && !index.outgoing.has(node.id)}
          />
          {taskKindLabel(node.kind, m)}
          <span aria-hidden className="text-border">
            /
          </span>
          <span>{node.priority.toUpperCase()}</span>
          {/* A teammate's task is neither the Factory's nor the viewer's own. */}
          {domain === "factory" && !owner ? null : (
            <>
              <span aria-hidden className="text-border">
                /
              </span>
              <span className="truncate rounded-full bg-foreground/5 px-2 py-0.5 text-2xs">
                {node.mode === "ship" ? gt`Auto-ship` : gt`Review first`}
              </span>
            </>
          )}
          {owner ? <OwnerPill owner={owner} /> : null}
        </div>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          ref={closeButton}
          aria-label={gt`Close inspector`}
          onClick={() => onClose("button")}
        >
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 pt-5 pb-6 text-sm">
        <div className="space-y-2">
          <h2
            dir="auto"
            className="text-lg leading-snug font-semibold tracking-tight wrap-anywhere"
          >
            {landmark(node)}
          </h2>
          {node.threadTitle &&
          node.threadTitle !== node.title &&
          node.threadTitle !== landmark(node) ? (
            <p dir="auto" className="text-xs wrap-anywhere text-muted-foreground">
              {node.threadTitle}
            </p>
          ) : null}
          {landmark(node) !== node.title ? (
            <p className="wrap-anywhere text-muted-foreground" dir="auto">
              {node.title}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {!node.state && <Phase node={node} blockers={blockers} />}
            <TurnsBadge task={node} />
            <FactoryMeta node={node} />

            {slotStatus ? (
              <span className="rounded-full bg-foreground/5 px-2 py-0.5 text-2xs font-medium text-foreground">
                {slotStatus}
              </span>
            ) : null}
            <span data-task-domain={domain}>{taskDomainLabel(domain, m)}</span>
            {leverage ? <span>{leverage}</span> : null}
            {node.project ? <span className="truncate">{node.project}</span> : null}
            {done && node.doneAt ? (
              <span>{focusTime(node.doneAt, true)}</span>
            ) : node.deadlineAt ? (
              <span>{gt`Due ${{ time: focusTime(node.deadlineAt, true) }}`}</span>
            ) : null}
          </div>
        </div>
        {domain === "factory" ? (
          <div className="space-y-3">
            {owner ? null : (
              <OwnerPanel node={node} owner={owned} commands={commands} editable={canSetAutonomy} />
            )}
            {node.state ? (
              <ProgressLine task={node} blockers={blockers} detail={!isReleasePaused(node)} />
            ) : null}
          </div>
        ) : null}
        {onResolveOverride ? (
          <FounderOverrideList
            overrides={overrides}
            busy={busy}
            readOnly={readOnly}
            onResolve={onResolveOverride}
          />
        ) : null}
        {done ? null : (
          <NeedsYouCard
            node={node}
            commands={commands}
            locked={!!owner}
            onOpenChat={chat ? () => void openTurnChat(node, commands, onOpen) : undefined}
          />
        )}
        {hasAgents ? (
          <Section label={gt`Agents`}>
            <TaskAgentGraph
              dense
              task={node}
              environmentId={environmentId}
              upstream={links.upstream}
              downstream={links.downstream}
              onOpenChat={onOpen}
              onPickTask={onPick}
            />
            {(node.turnsTotal ?? 0) > 0 && !node.turns?.length ? (
              <p className="text-xs text-muted-foreground">
                <T>Earlier turns could not be loaded.</T>
              </p>
            ) : null}
          </Section>
        ) : null}
        <TurnStatusView
          node={node}
          commands={commands}
          locked={readOnly}
          blockers={dependencies}
          index={index}
          onPick={onPick}
        />
        {preparing && !readOnly && (
          <AgentControls external={false} node={node} commands={commands} agent={agent} />
        )}
        {owner ? (
          <AgentControls external node={node} commands={commands} agent={agent} />
        ) : !readOnly && !done ? (
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
            <span className="text-xs font-medium text-muted-foreground">{gt`Priority`}</span>
            <ToggleGroup
              aria-label={gt`Priority`}
              value={[node.priority]}
              disabled={busy}
              onValueChange={(values) => {
                const priority = taskPriorities.find((p) => p === values[0]);
                if (priority && priority !== node.priority)
                  void commands.submit({
                    ...graphSubject(environmentId, node),
                    action: "priority",
                    priority,
                  });
              }}
            >
              {taskPriorities.map((p) => (
                <Toggle key={p} value={p}>
                  {p.toUpperCase()}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
        ) : null}
        {!preparing && node.description ? (
          <Section label={gt`Description`}>
            <TaskMarkdown text={node.description} environmentId={environmentId} />
          </Section>
        ) : null}
        {!preparing && node.acceptance ? (
          <Section label={gt`Acceptance criteria`}>
            <TaskMarkdown text={node.acceptance} environmentId={environmentId} />
          </Section>
        ) : null}
        {node.reportRef ||
        node.reportSummary ||
        ((done || taskPhase(node) === "review") && node.threadId) ? (
          <Report node={node} commands={commands} />
        ) : null}
        {node.proposedPrereqs.length ? (
          <section className="space-y-2 rounded-lg border border-warning/25 bg-warning/5 p-3">
            <h3 className="text-xs font-medium text-status-attention">
              <T>Proposed prerequisites</T>
            </h3>
            <ul className="space-y-1">
              {node.proposedPrereqs.map((n) => (
                <li key={n.id} className="flex items-baseline gap-2">
                  <span className="font-mono text-2xs text-muted-foreground">
                    {n.priority.toUpperCase()}
                  </span>
                  <span className="wrap-anywhere">{n.title}</span>
                </li>
              ))}
            </ul>
            {!done && !readOnly ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => act("accept_prereqs")}
                disabled={busy}
              >
                <CheckIcon />
                <T>Accept prereqs</T>
              </Button>
            ) : null}
          </section>
        ) : null}
        {parent ? (
          <section
            data-parent-chat=""
            className="min-w-0 space-y-1.5 rounded-lg border border-border/70 p-2"
          >
            <h3 className="px-2 pt-1 text-xs font-medium text-muted-foreground">
              {gt`${{ parent: landmark(parent) }} already has a chat`}
            </h3>
            <ParentChatChoices subtask={node} parent={parent} commands={commands} onOpen={onOpen} />
          </section>
        ) : null}
        {!owner && !node.state ? (
          <AgentControls external={false} node={node} commands={commands} agent={agent} />
        ) : null}
        {canTrash ? (
          <section className="border-t border-border/65 pt-4">
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={busy}
              onClick={() =>
                void commands
                  .submit({ ...graphSubject(environmentId, node), action: "trash" })
                  .then((result) => {
                    if (!result) return;
                    if (inLineup) lineup.remove(rosterKey);
                    toastManager.add({
                      type: "success",
                      title: gt`Moved to Trash`,
                      data: {
                        secondaryActionProps: {
                          children: gt`Undo`,
                          onClick: () =>
                            void commands.submit({
                              environmentId,
                              nodeId: node.id,
                              action: "restore",
                            }),
                        },
                      },
                    });
                    onClose("button");
                  })
              }
            >
              <Trash2Icon />
              <T>Move to Trash</T>
            </Button>
          </section>
        ) : null}
        {subtasks.length ? (
          <section className="min-w-0 space-y-2" data-inspector-subtasks="">
            <h3 className="text-xs font-medium text-muted-foreground">
              {gt`Subtasks ${{ done: subtasks.filter((s) => taskBand(s) === "completed").length }}/${{ total: subtasks.length }}`}
            </h3>
            <ul className="-mx-1.5">
              {subtasks.map((subtask) => {
                const subChat = !teammate(subtask, index) && hasTurnChat(subtask, environmentId);
                return (
                  <li key={subtask.id} className="flex items-center gap-0.5">
                    <button
                      type="button"
                      aria-label={subtask.title}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      onClick={() =>
                        subChat ? void openTurnChat(subtask, commands, onOpen) : onPick(subtask.id)
                      }
                    >
                      <span dir="auto" className="min-w-0 grow truncate text-sm">
                        {landmark(subtask)}
                      </span>
                      <span className="shrink-0">
                        <Phase
                          node={subtask}
                          blockers={openBlockers(subtask, index, nesting).length}
                          short
                        />
                      </span>
                    </button>
                    {subChat ? (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Inspect ${{ title: landmark(subtask) }}`}
                        onClick={() => onPick(subtask.id)}
                      >
                        <PanelRightIcon />
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
        {factory ? (
          <section className="min-w-0 space-y-2" data-linked-factory="">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                <T>Linked Factory work</T>
              </h3>
              <FactoryProgress progress={factory} />
            </div>
            <ul className="-mx-1.5">
              {factory.nodes.map((linked) => (
                <li key={linked.id}>
                  {/* Selecting a Factory task switches the graph to the Factory tab. */}
                  <button
                    type="button"
                    aria-label={gt`Open ${{ title: linked.title }} in Factory`}
                    className="group/linked flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={() => onPick(linked.id)}
                  >
                    <span dir="auto" className="min-w-0 grow truncate text-sm">
                      {landmark(linked)}
                    </span>
                    <span className="shrink-0">
                      <Phase node={linked} />
                    </span>
                    <ChevronRightIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground/60 group-hover/linked:text-foreground"
                    />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <Relationships node={node} index={index} commands={commands} onPick={onPick} />
        {!readOnly ? (
          <div className="flex flex-wrap gap-1 border-t border-border/70 pt-3">
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => onCreate({ kind: "add_followup", node, domain })}
            >
              <PlusIcon />
              <T>Add follow-up</T>
            </Button>
            {/* The Factory has no subtasks, so only personal work takes a blocking child. */}
            {!done && domain !== "factory" ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => onCreate({ kind: "attach_child", node, domain })}
              >
                <PlusIcon />
                <T>Add prerequisite</T>
              </Button>
            ) : null}
            {!reporting ? (
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy}
                onClick={() => setReporting(true)}
              >
                <FileTextIcon />
                <T>Submit report</T>
              </Button>
            ) : null}
          </div>
        ) : null}
        {reporting && !readOnly ? (
          <SubmitReport node={node} commands={commands} onClose={() => setReporting(false)} />
        ) : null}
      </div>
      {chat || startable || manage || reopenable ? (
        <div
          data-inspector-actions=""
          className="flex shrink-0 flex-col gap-2 border-t border-border/75 px-3 py-3"
        >
          {/* The chat leads when there is one. A ready task with an earlier chat can still start. */}
          <div className="flex items-center gap-2">
            {chat ? (
              <Button
                className="min-w-0 flex-1"
                data-inspector-primary="chat"
                disabled={busy}
                onClick={() => void openTurnChat(node, commands, onOpen)}
              >
                <MessageSquareIcon />
                <T>Open agent chat</T>
              </Button>
            ) : null}
            {startable ? (
              <Button
                variant={chat ? "outline" : "default"}
                className={chat ? "shrink-0" : "min-w-0 flex-1"}
                data-inspector-primary={chat ? undefined : "start"}
                disabled={agent.disabled || agent.saveBeforeStart || blockers > 0}
                onClick={() => void agent.start()}
              >
                <PlayIcon />
                {node.state
                  ? gt`Start`
                  : taskPhase(node) === "starting"
                    ? gt`Resume start`
                    : gt`Start agent`}
              </Button>
            ) : null}

            {reopenable && node.state === "done" ? (
              <NewTurnButton taskId={node.id} commands={commands} onOpen={() => onPick(node.id)} />
            ) : null}
            {reopenable ? <ReopenTurn node={node} commands={commands} /> : null}
            {manage ? (
              <Button
                variant={
                  chat || startable || node.state === "sleeping" || node.state === "waiting_release"
                    ? "outline"
                    : "default"
                }
                className={chat || startable ? "shrink-0" : "min-w-0 flex-1"}
                disabled={busy}
                onClick={() => act("done")}
              >
                <CheckIcon />
                <T>Mark done</T>
              </Button>
            ) : null}
          </div>
          {manage ? (
            <div className="flex flex-wrap items-center gap-1">
              {!parked && node.kind !== "errand" && node.kind !== "incident" ? (
                <>
                  {domain !== "factory" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => act(crammed ? "uncram" : "cram")}
                    >
                      {crammed ? <ZapOffIcon /> : <ZapIcon />}
                      {crammed ? gt`Uncram` : gt`Cram into Now`}
                    </Button>
                  ) : inLineup ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-lineup-action="remove"
                      onClick={() => lineup.remove(rosterKey)}
                    >
                      <XIcon />
                      <T>Remove from lineup</T>
                    </Button>
                  ) : offLineup ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-lineup-action="add"
                      disabled={!lineupOpen}
                      onClick={() => {
                        lineup.add(rosterKey);
                        if (parked) act("unpark");
                      }}
                    >
                      <PlusIcon />
                      {lineupOpen
                        ? gt`Add to lineup`
                        : gt`Lineup full (${{ filled: lineup.roster.filled }}/${{ size: lineup.roster.size }})`}
                    </Button>
                  ) : null}
                  {domain === "factory" && (!inLineup || queuePinned) ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        if (queuePinned)
                          void lineup.unpinFromQueue(
                            rosterKey,
                            queued ? graphSubject(environmentId, node) : undefined,
                          );
                        else if (offLineup) lineup.pinToQueue(rosterKey);
                        // The board caps ready tasks. Surface a task outside that window first.
                        else act("promote");
                      }}
                    >
                      {queuePinned ? <PinOffIcon /> : <PinIcon />}
                      {queuePinLabel(queuePinned)}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || queued}
                      onClick={() => act("promote")}
                    >
                      <ArrowUpIcon />
                      {queued ? gt`Queued next` : gt`Queue next`}
                    </Button>
                  )}
                </>
              ) : null}
              {node.kind !== "incident" ? (
                <Button
                  size="sm"
                  variant="ghost-muted"
                  className="ms-auto"
                  disabled={busy}
                  onClick={() => act(parked ? "unpark" : "park")}
                >
                  {parked ? <ArrowDownToLineIcon /> : <Clock3Icon />}
                  {parked ? gt`Unpark` : gt`Park / Snooze`}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
