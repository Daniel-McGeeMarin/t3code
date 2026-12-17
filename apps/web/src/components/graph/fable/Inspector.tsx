// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { focusTime, rosterHasOpenSlot, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  graphSubject,
  landmark,
  leverageLabel,
  linkedFactoryProgress,
  matchTaskProject,
  openBlockers,
  parentChat,
  taskBand,
  taskDomainLabel,
  taskKindLabel,
  taskPhase,
  taskPriorities,
  teammate,
  type GraphIndex,
  type Task,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import {
  taskDomain,
  type FactoryGraphEdge,
  type FactoryGraphReport,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  ArrowDownToLineIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
  CornerDownRightIcon,
  CornerLeftUpIcon,
  FileTextIcon,
  MessageSquareIcon,
  MoonIcon,
  PlayIcon,
  PlusIcon,
  XIcon,
  ZapIcon,
  ZapOffIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { useFactoryLineup } from "../../../hooks/useFactoryRoster";
import { randomUUID } from "../../../lib/utils";
import { useProjects } from "../../../state/entities";
import { focusEnvironment } from "../../../state/focus";
import { useEnvironmentQuery } from "../../../state/query";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Textarea } from "../../ui/textarea";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import {
  Choice,
  openTaskChat,
  ParentChatChoices,
  TaskPicker,
  type Creation,
  type GraphCommands,
} from "../GraphControls";
import { ClusterDot } from "../GraphCanvas";
import { TaskMarkdown } from "../TaskMarkdown";
import css from "./fable.module.css";
import { taskSignal } from "./model";
import { KindMark, SignalChip, SignalMark } from "./Card";

function Section({
  label,
  aside,
  children,
  ...props
}: {
  label: string;
  aside?: ReactNode;
  children: ReactNode;
} & React.ComponentProps<"section">) {
  return (
    <section className={css.section} {...props}>
      <h3>
        {label}
        {aside}
      </h3>
      {children}
    </section>
  );
}

function Report({ node, commands }: { node: Task; commands: GraphCommands }) {
  const { environmentId } = commands;
  const [expanded, setExpanded] = useState(false);
  const result = useEnvironmentQuery(
    focusEnvironment.graphReport({ environmentId, input: { environmentId, nodeId: node.id } }),
  );
  const report = result.data;
  const summary = report?.summary || node.reportSummary;
  const tiers = report && report.tier !== "1m" && summary;
  return (
    <Section
      label={report?.source === "ledger" ? "Thread summary" : "Submitted report"}
      data-inspector-report=""
      aside={
        tiers ? (
          <ToggleGroup
            aria-label="Report detail"
            value={[expanded ? report.tier : "1m"]}
            onValueChange={(values) => {
              if (values[0]) setExpanded(values[0] !== "1m");
            }}
          >
            <Toggle value="1m">1m</Toggle>
            <Toggle value={report.tier}>{report.tier}</Toggle>
          </ToggleGroup>
        ) : report ? (
          <span className="text-xs font-normal text-muted-foreground">{report.tier}</span>
        ) : null
      }
    >
      <div className={css.box}>
        {report || summary ? (
          <TaskMarkdown
            text={(tiers && !expanded ? summary : report?.body) || summary || ""}
            environmentId={environmentId}
          />
        ) : !result.error ? (
          <p role="status" className="text-xs text-muted-foreground">
            Loading report…
          </p>
        ) : null}
        {report?.verifiedStatus ? (
          <div className="mt-3 border-t border-border pt-2">
            <p className="mb-1 text-xs font-semibold text-muted-foreground">Verified</p>
            <TaskMarkdown text={report.verifiedStatus} environmentId={environmentId} />
          </div>
        ) : null}
        {report?.safeToClose != null ? (
          <p
            className={
              report.safeToClose
                ? "mt-2 text-xs font-semibold text-success-foreground"
                : "mt-2 text-xs font-semibold text-warning-foreground"
            }
          >
            {report.safeToClose ? "Safe to close" : "Follow-up needed"}
          </p>
        ) : null}
        {result.error ? (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            Full report unavailable.
            <Button size="xs" variant="ghost-muted" onClick={result.refresh}>
              Retry
            </Button>
          </div>
        ) : null}
      </div>
    </Section>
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
    <section className={`${css.box} space-y-2`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Submit report</h3>
        <ToggleGroup
          aria-label="Report length"
          value={[tier]}
          onValueChange={(values) => {
            const value = values[0];
            if (value === "1m" || value === "5m" || value === "15m") setTier(value);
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
        onChange={(event) => setSummary(event.target.value)}
        aria-label="Summary"
        placeholder="Summary"
      />
      <Textarea
        rows={4}
        size="sm"
        value={body}
        onChange={(event) => setBody(event.target.value)}
        aria-label="Report body"
        placeholder="What changed, evidence, and risks"
      />
      <Input
        value={verified}
        size="sm"
        onChange={(event) => setVerified(event.target.value)}
        aria-label="Verification status"
        placeholder="Verification status"
      />
      <Choice
        label="Safe to close"
        value={safe}
        options={[
          { value: "no", label: "Follow-up needed" },
          { value: "yes", label: "Safe to close" },
        ]}
        onChange={setSafe}
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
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
          Submit report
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
  const original = node.starterPrompt ?? "";
  const prompt = edit?.prompt ?? original;
  const obsolete = !!edit && edit.revision !== node.revision && prompt !== original;
  const projectId = matchTaskProject(node.project, projects, chosen);
  const done = taskBand(node) === "completed";
  const start = async () => {
    const result = await commands.submit({
      ...graphSubject(environmentId, node),
      ...(external
        ? { action: "discuss" as const, requestId }
        : { action: "start" as const, starterPrompt: prompt.trim() || null }),
      ...(projectId ? { projectId } : {}),
    });
    if (result?.threadId) onOpen({ environmentId, threadId: result.threadId }, result.draft);
  };
  const save = async () => {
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
    done,
    canStart: !done && node.triageState !== "parked" && !node.threadId,
    disabled: readOnly || busy || obsolete,
    start,
    save,
  };
}

/** The starter prompt, context packet and workspace an agent begins with. */
function AgentBrief({
  node,
  commands,
  agent,
}: {
  node: Task;
  commands: GraphCommands;
  agent: ReturnType<typeof useAgentStart>;
}) {
  const { environmentId, readOnly, busy } = commands;
  const { projects, projectId, setChosen, edit, setEdit, original, prompt, obsolete } = agent;
  const { done, canStart, disabled, save } = agent;
  const starting = canStart && !readOnly;
  if (!canStart && !original && !node.contextPacket) return null;
  return (
    <>
      {original || canStart ? (
        <Section
          label="Starter prompt"
          aside={
            prompt !== original && !readOnly && !done ? (
              <Button size="xs" variant="ghost" onClick={() => void save()} disabled={disabled}>
                Save prompt
              </Button>
            ) : null
          }
        >
          {readOnly || done ? (
            <TaskMarkdown text={prompt || "No starter prompt"} environmentId={environmentId} />
          ) : (
            <Textarea
              aria-label="Starter prompt"
              rows={2}
              size="sm"
              placeholder="Leave blank to open a draft with the task context."
              value={prompt}
              disabled={busy}
              onChange={(event) =>
                setEdit({ prompt: event.target.value, revision: edit?.revision ?? node.revision })
              }
            />
          )}
          {obsolete ? (
            <div className="mt-1 flex items-center justify-between gap-1 text-xs text-warning-foreground">
              This task changed while you were editing.
              <Button size="xs" variant="ghost" onClick={() => setEdit(null)}>
                Reload prompt
              </Button>
            </div>
          ) : null}
          {starting ? (
            <div className="mt-2 space-y-1.5">
              {projects.length > 1 ? (
                <Choice
                  label="Agent workspace"
                  placeholder="Choose a workspace"
                  options={projects.map((p) => ({ label: p.title, value: p.id }))}
                  value={projectId}
                  onChange={setChosen}
                  disabled={busy}
                />
              ) : null}
              <p className="text-xs text-muted-foreground">
                {node.blockedBy.length
                  ? "Finish the prerequisites first."
                  : prompt.trim()
                    ? "Start agent sends the prompt and context."
                    : "Start agent opens a draft for you to send."}
              </p>
            </div>
          ) : null}
        </Section>
      ) : null}
      {node.contextPacket ? (
        <details className={`${css.box} group`} data-context-packet="">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 transition-transform group-open:rotate-90"
            />
            Context packet
          </summary>
          <div className="pt-3">
            <TaskMarkdown text={node.contextPacket} environmentId={environmentId} />
          </div>
        </details>
      ) : null}
    </>
  );
}

function TaskLink({
  task,
  index,
  nesting,
  onPick,
  label,
  trailing,
}: {
  task: Task;
  index: GraphIndex;
  nesting: TaskNesting;
  onPick: (id: string) => void;
  label?: string;
  trailing?: ReactNode;
}) {
  const value = taskSignal(task, openBlockers(task, index, nesting).length);
  return (
    <div className="flex min-w-0 items-center gap-1">
      <button
        type="button"
        className={css.link}
        data-inspector-link={task.id}
        aria-label={label ?? `${task.title}. ${value.label}`}
        onClick={() => onPick(task.id)}
      >
        <span className={css.subMark} data-signal={value.signal}>
          <SignalMark
            signal={value.signal}
            waiting={value.signal === "blocked" && value.blockers === 0}
          />
        </span>
        <span className={css.linkTitle} dir="auto">
          <KindMark task={task} />
          {landmark(task)}
        </span>
        <span className={css.detail}>{value.label}</span>
        <ChevronRightIcon aria-hidden />
      </button>
      {trailing}
    </div>
  );
}

/** What this task waits on and what it unlocks, read top to bottom through the task itself. */
function Dependencies({
  node,
  index,
  nesting,
  commands,
  onPick,
}: {
  node: Task;
  index: GraphIndex;
  nesting: TaskNesting;
  commands: GraphCommands;
  onPick: (id: string) => void;
}) {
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
  // A blocking child has both a structural and a dependency link. List it once, as a dependency.
  const unique = (edges: readonly FactoryGraphEdge[]) =>
    edges.filter(
      (e) => !edges.some((o) => o.kind === "blocks" && o.from === e.from && o.to === e.to),
    );
  const group = (
    label: string,
    icon: ReactNode,
    entries: readonly FactoryGraphEdge[],
    up: boolean,
  ) => {
    const rows = entries.flatMap((edge) => {
      const other = index.tasks.get(up ? edge.from : edge.to);
      return other ? [{ edge, other }] : [];
    });
    if (!rows.length) return null;
    return (
      <>
        <p className={css.depsLabel}>
          {icon}
          {`${label} (${rows.length})`}
        </p>
        {rows.map(({ edge, other }) => (
          <TaskLink
            key={other.id + edge.kind}
            task={other}
            index={index}
            nesting={nesting}
            onPick={onPick}
            trailing={
              editing && editable && !teammate(other, index) && taskBand(other) !== "completed" ? (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`Unlink ${other.title}`}
                  disabled={busy}
                  onClick={() => change("unlink", edge)}
                >
                  <XIcon />
                </Button>
              ) : null
            }
          />
        ))}
      </>
    );
  };
  // Subtasks nested in this task have their own section below.
  const nested = new Set((nesting.subtasks.get(node.id) ?? []).map((task) => task.id));
  const waitsOn = incoming.filter((e) => e.kind === "blocks");
  const unlocks = outgoing.filter((e) => e.kind === "blocks");
  const alternatives = [...index.tasks.values()].filter(
    (n) => n.id !== node.id && !teammate(n, index) && taskBand(n) !== "completed",
  );
  if (!editable && !incoming.some((e) => !nested.has(e.from)) && !outgoing.length) return null;
  const any = incoming.some((e) => !nested.has(e.from)) || outgoing.length > 0;
  return (
    <Section label="Dependencies" data-inspector-dependencies="">
      {any ? (
        <div className={css.deps}>
          {group("Waits on", <CornerLeftUpIcon aria-hidden />, waitsOn, true)}
          {waitsOn.length || unlocks.length ? (
            <p className={css.depsHere}>
              <KindMark task={node} />
              <span dir="auto">{landmark(node)}</span>
            </p>
          ) : null}
          {group("Unlocks", <CornerDownRightIcon aria-hidden />, unlocks, false)}
          {group(
            "Parent",
            null,
            unique(outgoing).filter((e) => e.kind === "parent"),
            false,
          )}
          {group(
            "Children",
            null,
            unique(incoming).filter((e) => e.kind === "parent" && !nested.has(e.from)),
            true,
          )}
          {group(
            "Retires",
            null,
            outgoing.filter((e) => e.kind === "retires"),
            false,
          )}
          {group(
            "Retired by",
            null,
            incoming.filter((e) => e.kind === "retires"),
            true,
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Independent. Nothing waits on this, and it waits on nothing.
        </p>
      )}
      {editable ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          <Button
            variant="ghost-muted"
            size="xs"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "Finish editing" : "Edit links"}
          </Button>
          {editing ? (
            <>
              <TaskPicker
                label="Depends on"
                items={alternatives.filter(
                  (n) => !incoming.some((e) => e.from === n.id && e.kind === "blocks"),
                )}
                disabled={busy}
                onChoose={(n) => change("link", { from: n.id, to: node.id, kind: "blocks" })}
              />
              <TaskPicker
                label="Blocks"
                items={alternatives.filter(
                  (n) => !outgoing.some((e) => e.to === n.id && e.kind === "blocks"),
                )}
                disabled={busy}
                onChoose={(n) => change("link", { from: node.id, to: n.id, kind: "blocks" })}
              />
              {!node.parentId ? (
                <TaskPicker
                  label="Parent"
                  items={alternatives}
                  disabled={busy}
                  onChoose={(n) => change("link", { from: node.id, to: n.id, kind: "parent" })}
                />
              ) : null}
              <TaskPicker
                label="Retires"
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
    </Section>
  );
}

/** A subtask that has not started, under a parent with a chat: the two ways to begin it. */
function StartSubtask({
  subtask,
  parent,
  commands,
  onOpen,
}: {
  subtask: Task;
  parent: Task;
  commands: GraphCommands;
  onOpen: (ref: ScopedThreadRef, draft?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className={css.act}
            data-subtask-start={subtask.id}
            aria-label={`Start ${subtask.title}`}
          />
        }
      >
        <PlayIcon aria-hidden />
        Start
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" padding="compact" aria-label={`Start ${subtask.title}`}>
        <ParentChatChoices
          subtask={subtask}
          parent={parent}
          commands={commands}
          onOpen={onOpen}
          onDone={() => setOpen(false)}
        />
      </PopoverPopup>
    </Popover>
  );
}

export function Inspector({
  node,
  index,
  nesting,
  commands,
  lineup,
  back,
  onBack,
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
  /** The task this one was reached from, for the Back control. */
  back: Task | null;
  onBack: () => void;
  onPick: (id: string) => void;
  onClose: (reason: "button" | "escape") => void;
  onOpen: (ref: ScopedThreadRef, draft?: string) => void;
  onCreate: (creation: Creation) => void;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const [reporting, setReporting] = useState(false);
  const { busy, environmentId } = commands;
  const owner = teammate(node, index);
  const readOnly = commands.readOnly || !!owner;
  const done = taskBand(node) === "completed";
  const parked = node.triageState === "parked";
  const leverage = leverageLabel(node, index);
  const factory = linkedFactoryProgress(node, index);
  const value = taskSignal(node, openBlockers(node, index, nesting).length);
  const subtasks = nesting.subtasks.get(node.id) ?? [];
  // An unstarted subtask of a task with a chat can go to that chat instead of a new agent.
  const parent = readOnly ? null : parentChat(node, index);
  const agent = useAgentStart(node, commands, onOpen, !!owner);
  // The chat is how a task is reached, whether it is live, benched or long finished.
  const chat = !owner && !!node.threadId;
  const startable = !owner && !commands.readOnly && agent.canStart;
  const manage = !readOnly && !done;
  const act = (
    action: "accept_prereqs" | "promote" | "cram" | "uncram" | "park" | "unpark" | "done",
  ) => void commands.submit({ ...graphSubject(environmentId, node), action });
  const crammed = Boolean(node.crammedAt);
  const queued = Boolean(node.queueTopAt);
  const domain = taskDomain(node);
  // An incident always belongs to the Factory, and a finished task keeps the world it ran in.
  const canMoveDomain = !readOnly && !done && node.kind !== "incident";
  const rosterKey = taskRosterKey(node.id);
  const members = [...lineup.roster.keys];
  const slot = domain === "factory" ? members.indexOf(rosterKey) + 1 : 0;
  const offLineup =
    domain === "factory" &&
    !done &&
    !slot &&
    node.kind !== "errand" &&
    node.kind !== "incident" &&
    (lineup.roster.offKeys.has(rosterKey) || parked);
  const lineupOpen = rosterHasOpenSlot(lineup.roster);
  const slotStatus = done
    ? null
    : slot
      ? `Lineup slot ${slot}`
      : domain !== "factory" && crammed
        ? "Crammed in Now"
        : queued
          ? "Queued next"
          : null;
  const cluster = node.project?.trim() || null;
  const title = landmark(node);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Move keyboard focus into each newly opened inspector without moving the board.
  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);
  return (
    <aside
      aria-label="Task inspector"
      data-task-inspector=""
      className={css.inspector}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          onClose("escape");
        }
      }}
    >
      <div className={css.insTop}>
        {back ? (
          <button
            type="button"
            className={css.act}
            data-tone="quiet"
            data-inspector-back=""
            style={{ maxWidth: "60%" }}
            aria-label={`Back to ${back.title}`}
            onClick={onBack}
          >
            <ArrowLeftIcon aria-hidden />
            <span className="truncate">{landmark(back)}</span>
          </button>
        ) : null}
        <span className="min-w-0 flex-1 truncate" data-task-domain={domain}>
          {back
            ? null
            : `${taskDomainLabel(domain)} · ${taskKindLabel(node.kind)} · ${node.mode === "ship" ? "Auto-ship" : "Review first"}`}
        </span>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          ref={closeButton}
          aria-label="Close inspector"
          onClick={() => onClose("button")}
        >
          <XIcon />
        </Button>
      </div>
      <div className={css.insHero} data-signal={value.signal}>
        <h2 className={css.insTitle} dir="auto">
          {title}
        </h2>
        <div className={css.insFacts}>
          <SignalChip value={value} />
          {value.detail ? <span>{value.detail}</span> : null}
          {owner ? (
            <span className="font-semibold text-foreground">{`Owned by ${owner}`}</span>
          ) : null}
          {slotStatus ? <span className={css.slot}>{slotStatus}</span> : null}
          <span className={css.priority} data-priority={node.priority.toLowerCase()}>
            {node.priority.toUpperCase()}
          </span>
          {back ? <span>{taskKindLabel(node.kind)}</span> : null}
          {cluster && domain === "factory" ? (
            <span className={css.fact}>
              <ClusterDot name={cluster} />
              <bdi className="truncate">{cluster}</bdi>
            </span>
          ) : null}
          {leverage ? <span className={css.leverage}>{leverage}</span> : null}
          {done && node.doneAt ? (
            <span>{focusTime(node.doneAt, true)}</span>
          ) : node.deadlineAt ? (
            <span>{`Due ${focusTime(node.deadlineAt, true)}`}</span>
          ) : null}
        </div>
        {/* The chat is pinned here for every task that has one, finished and read-only ones too. */}
        {chat || startable || manage || (owner && !commands.readOnly) ? (
          <div className={css.insPrimary} data-inspector-actions="">
            {chat ? (
              <button
                type="button"
                className={css.cta}
                data-inspector-primary="chat"
                disabled={busy}
                onClick={() => void openTaskChat(node, commands, onOpen)}
              >
                <MessageSquareIcon aria-hidden />
                Open agent chat
              </button>
            ) : owner && !commands.readOnly ? (
              <>
                <button
                  type="button"
                  className={css.cta}
                  data-inspector-primary="discuss"
                  disabled={busy}
                  onClick={() => void agent.start()}
                >
                  <MessageSquareIcon aria-hidden />
                  Chat about this
                </button>
                {!done ? (
                  <button
                    type="button"
                    className={css.cta}
                    data-tone="outline"
                    disabled={busy}
                    onClick={() =>
                      void commands.submit({ ...graphSubject(environmentId, node), action: "bump" })
                    }
                  >
                    <ArrowUpIcon aria-hidden />
                    Bump priority
                  </button>
                ) : null}
              </>
            ) : startable ? (
              <button
                type="button"
                className={css.cta}
                data-inspector-primary="start"
                disabled={agent.disabled || node.blockedBy.length > 0}
                onClick={() => void agent.start()}
              >
                <PlayIcon aria-hidden />
                {taskPhase(node) === "starting" ? "Resume start" : "Start agent"}
              </button>
            ) : null}
            {manage ? (
              <button
                type="button"
                className={css.cta}
                data-tone={chat || startable ? "outline" : undefined}
                disabled={busy}
                onClick={() => act("done")}
              >
                <CheckIcon aria-hidden />
                Mark done
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className={css.insBody}>
        {node.threadTitle &&
        node.threadTitle !== node.title &&
        node.threadTitle !== landmark(node) ? (
          <p dir="auto" className="text-xs wrap-anywhere text-muted-foreground">
            {node.threadTitle}
          </p>
        ) : null}
        {title !== node.title ? (
          <p className="wrap-anywhere text-muted-foreground" dir="auto">
            {node.title}
          </p>
        ) : null}
        {parent ? (
          <section data-parent-chat="" className={css.box} style={{ padding: 6 }}>
            <h3 className="px-2 pt-1 pb-1 text-xs font-semibold text-muted-foreground">
              {`${landmark(parent)} already has a chat`}
            </h3>
            <ParentChatChoices subtask={node} parent={parent} commands={commands} onOpen={onOpen} />
          </section>
        ) : null}
        {node.proposedPrereqs.length ? (
          <section className={css.box} data-tone="warn">
            <h3 className="text-xs font-semibold text-warning-foreground">
              Proposed prerequisites
            </h3>
            <ul className="mt-1.5 space-y-1">
              {node.proposedPrereqs.map((n) => (
                <li key={n.id} className="flex items-baseline gap-2">
                  <span className="text-xs font-semibold text-muted-foreground">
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
                className="mt-2"
                onClick={() => act("accept_prereqs")}
                disabled={busy}
              >
                <CheckIcon />
                Accept prereqs
              </Button>
            ) : null}
          </section>
        ) : null}
        <Dependencies
          node={node}
          index={index}
          nesting={nesting}
          commands={commands}
          onPick={onPick}
        />
        {factory ? (
          <Section
            label="Linked Factory work"
            data-linked-factory=""
            aside={
              <span
                className={
                  factory.done === factory.total
                    ? "font-semibold text-success-foreground"
                    : "font-semibold"
                }
                data-factory-progress={factory.done === factory.total ? "ready" : "waiting"}
              >
                {factory.done === factory.total
                  ? "Factory ready"
                  : `${factory.done} of ${factory.total} done`}
              </span>
            }
          >
            <div className={css.bar2} aria-hidden>
              <i style={{ width: (factory.done / factory.total) * 100 + "%" }} />
            </div>
            <div className="mt-1.5">
              {factory.nodes.map((linked) => (
                // Selecting a Factory task switches the graph to the Factory tab.
                <TaskLink
                  key={linked.id}
                  task={linked}
                  index={index}
                  nesting={nesting}
                  onPick={onPick}
                  label={`Open ${linked.title} in Factory`}
                />
              ))}
            </div>
          </Section>
        ) : null}
        {subtasks.length ? (
          <Section
            label={`Subtasks ${subtasks.filter((s) => taskBand(s) === "completed").length}/${subtasks.length}`}
            data-inspector-subtasks=""
          >
            {subtasks.map((subtask) => {
              const handoff = readOnly ? null : parentChat(subtask, index);
              return (
                <TaskLink
                  key={subtask.id}
                  task={subtask}
                  index={index}
                  nesting={nesting}
                  onPick={onPick}
                  trailing={
                    handoff ? (
                      <StartSubtask
                        subtask={subtask}
                        parent={handoff}
                        commands={commands}
                        onOpen={onOpen}
                      />
                    ) : null
                  }
                />
              );
            })}
          </Section>
        ) : null}
        {!readOnly && !done ? (
          <div
            className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2"
            data-inspector-edit=""
          >
            <span className="text-xs font-semibold text-muted-foreground">Priority</span>
            <ToggleGroup
              aria-label="Priority"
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
            {canMoveDomain ? (
              <>
                <span className="text-xs font-semibold text-muted-foreground">Domain</span>
                <ToggleGroup
                  aria-label="Domain"
                  value={[domain]}
                  disabled={busy}
                  onValueChange={(values) => {
                    const next = values[0];
                    if ((next === "factory" || next === "personal") && next !== domain)
                      void commands.submit({
                        ...graphSubject(environmentId, node),
                        action: "set_domain",
                        domain: next,
                      });
                  }}
                >
                  <Toggle value="factory">{taskDomainLabel("factory")}</Toggle>
                  <Toggle value="personal">{taskDomainLabel("personal")}</Toggle>
                </ToggleGroup>
                <p className="col-span-2 text-xs text-muted-foreground">
                  {domain === "factory"
                    ? "Starts a Factory thread · PR, merge queue & review."
                    : "Starts a normal chat in Chats."}
                </p>
              </>
            ) : null}
          </div>
        ) : null}
        {node.description ? (
          <Section label="Description">
            <TaskMarkdown text={node.description} environmentId={environmentId} />
          </Section>
        ) : null}
        {node.acceptance ? (
          <Section label="Acceptance criteria">
            <TaskMarkdown text={node.acceptance} environmentId={environmentId} />
          </Section>
        ) : null}
        {node.reportRef ||
        node.reportSummary ||
        ((done || taskPhase(node) === "review") && node.threadId) ? (
          <Report node={node} commands={commands} />
        ) : null}
        {!owner ? <AgentBrief node={node} commands={commands} agent={agent} /> : null}
        {!readOnly ? (
          <div className="flex flex-wrap gap-1 border-t border-border pt-3">
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => onCreate({ kind: "add_followup", node, domain })}
            >
              <PlusIcon />
              Add follow-up
            </Button>
            {!done ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => onCreate({ kind: "attach_child", node, domain })}
              >
                <PlusIcon />
                Add blocking child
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
                Submit report
              </Button>
            ) : null}
          </div>
        ) : null}
        {reporting && !readOnly ? (
          <SubmitReport node={node} commands={commands} onClose={() => setReporting(false)} />
        ) : null}
      </div>
      {manage ? (
        <div className={css.insFoot} data-inspector-manage="">
          {!parked && node.kind !== "errand" && node.kind !== "incident" ? (
            <>
              {domain !== "factory" ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => act(crammed ? "uncram" : "cram")}
                >
                  {crammed ? <ZapOffIcon /> : <ZapIcon />}
                  {crammed ? "Uncram" : "Cram into Now"}
                </Button>
              ) : slot ? (
                <Button
                  size="xs"
                  variant="ghost"
                  data-lineup-action="remove"
                  onClick={() => lineup.remove(rosterKey)}
                >
                  <XIcon />
                  Remove from lineup
                </Button>
              ) : offLineup ? (
                <Button
                  size="xs"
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
                    ? "Add to lineup"
                    : `Lineup full (${lineup.roster.filled}/${lineup.roster.size})`}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                disabled={busy || queued}
                onClick={() => act("promote")}
              >
                <ArrowUpIcon />
                {queued ? "Queued next" : "Queue next"}
              </Button>
            </>
          ) : null}
          {node.kind !== "incident" ? (
            <Button
              size="xs"
              variant="ghost-muted"
              className="ms-auto"
              disabled={busy}
              onClick={() => act(parked ? "unpark" : "park")}
            >
              {parked ? <ArrowDownToLineIcon /> : <MoonIcon />}
              {parked ? "Unpark" : "Park / Snooze"}
            </Button>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
