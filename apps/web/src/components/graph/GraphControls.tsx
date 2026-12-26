import { turnThread } from "@t3tools/client-runtime/state/factory-board";
import {
  graphResumeInput,
  graphSubject,
  landmark,
  taskBand,
  taskDomainLabel,
  taskKindLabel,
  type Task,
  type GraphIndex,
} from "@t3tools/client-runtime/state/task-graph";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryGraphAction,
  FactoryGraphActionResult,
  TaskDomain,
} from "@t3tools/contracts/factory";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CornerDownRightIcon,
  LoaderCircleIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { rankTaskPickerItems } from "@t3tools/shared/factorySearch";
import { cn, randomUUID } from "../../lib/utils";
import { HighlightedSearchText } from "../ThreadSearchMatch";
import { FactorySearchHintLine } from "./astra/FactorySearchMatch";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { isEditableFocused } from "../../lib/editableFocus";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Kbd } from "../ui/kbd";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export interface GraphCommands {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
  readonly busy: boolean;
  readonly dismissEmergency: (taskId: string, dismissed?: boolean) => Promise<boolean>;
  readonly submit: (input: FactoryGraphAction) => Promise<FactoryGraphActionResult | null>;
}
export type Creation =
  | { kind: "create"; domain: TaskDomain }
  | { kind: "add_followup" | "attach_child"; node: Task; domain: TaskDomain };

export function workerThread(node: Pick<Task, "execution" | "threadId">) {
  return node.execution?.threadId ?? node.threadId;
}

/** A past thread is history, not a destination for a task between turns. */
export function hasTurnChat(node: Task, environmentId: EnvironmentId) {
  return (
    (!node.state || node.state === "running" || node.state === "waiting_human") &&
    !!(turnThread(node, environmentId) ?? workerThread(node))
  );
}

export async function openTurnChat(
  node: Task,
  commands: GraphCommands,
  onOpen: (ref: ScopedThreadRef, draft?: string) => void,
) {
  if (!hasTurnChat(node, commands.environmentId)) return;
  const threadId = workerThread(node);
  const environmentId =
    node.execution?.environmentId ?? node.environmentId ?? commands.environmentId;
  const ref = turnThread(node, commands.environmentId);
  if (ref && (ref.threadId !== threadId || ref.environmentId !== environmentId)) {
    return onOpen(ref);
  }
  if (!threadId) return;
  const resume =
    node.state || commands.readOnly ? null : graphResumeInput(commands.environmentId, node);
  if (resume) {
    const result = await commands.submit(resume);
    if (!result) return;
    if (result.threadId)
      return onOpen({ environmentId: result.environmentId, threadId: result.threadId });
  }
  onOpen({ environmentId, threadId });
}

/**
 * The two ways to begin a subtask whose parent already has a chat: hand it to that chat,
 * or start a separate agent that knows how to reach it.
 */
export function ParentChatChoices({
  subtask,
  parent,
  commands,
  onOpen,
  onDone,
}: {
  subtask: Task;
  parent: Task;
  commands: GraphCommands;
  onOpen: (ref: ScopedThreadRef, draft?: string) => void;
  onDone?: () => void;
}) {
  const gt = useGT();
  const { environmentId, busy, readOnly } = commands;
  const run = async (input: FactoryGraphAction) => {
    const result = await commands.submit(input);
    if (!result) return;
    onDone?.();
    if (result.threadId)
      onOpen({ environmentId: result.environmentId, threadId: result.threadId }, result.draft);
  };
  const subject = graphSubject(environmentId, subtask);
  const choice =
    "group/choice flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none";
  const blocked = subtask.blockedBy.length > 0;
  return (
    <div data-parent-chat-choices="" className="flex min-w-0 flex-col gap-0.5">
      <button
        type="button"
        className={choice}
        disabled={busy || readOnly}
        onClick={() => void run({ ...subject, action: "send_to_parent" })}
      >
        <CornerDownRightIcon
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-info-foreground"
        />
        <span className="min-w-0">
          <span className="block text-sm font-medium">{gt`Send to parent chat`}</span>
          <span className="block text-xs wrap-anywhere text-muted-foreground">
            {gt`${{ parent: landmark(parent) }} takes it on. No new thread.`}
          </span>
        </span>
      </button>
      <button
        type="button"
        className={choice}
        disabled={busy || readOnly || blocked}
        onClick={() =>
          void run({
            ...subject,
            action: "start",
            ...(parent.threadId ? { parentThreadId: parent.threadId } : {}),
          })
        }
      >
        <PlayIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          <span className="block text-sm font-medium">{gt`Start as linked agent`}</span>
          <span className="block text-xs wrap-anywhere text-muted-foreground">
            {blocked
              ? gt`Finish the prerequisites first.`
              : gt`A new agent that reports back to the parent chat.`}
          </span>
        </span>
      </button>
    </div>
  );
}

export const GraphSearchContext = createContext<((query: string) => void) | null>(null);
export function GraphSearch({
  value,
  onChange,
  loading = false,
  onMove,
  onOpen,
}: {
  value: string;
  onChange: (query: string) => void;
  /** The server is still searching chats and ledgers for this query. */
  loading?: boolean | undefined;
  /** Moves the highlighted result while the caret stays in the box. */
  onMove?: ((step: 1 | -1) => void) | undefined;
  /** Opens the highlighted result. */
  onOpen?: (() => void) | undefined;
}) {
  const gt = useGT();
  const input = useRef<HTMLInputElement>(null);
  const search = useContext(GraphSearchContext);
  const q = value.trim();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce the network query while the graph filters its loaded nodes immediately.
  useEffect(() => {
    const timer = setTimeout(() => search?.(q.length >= 2 ? q : ""), q.length >= 2 ? 180 : 0);
    return () => clearTimeout(timer);
  }, [q, search]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listen while the Graph route owns the workspace, including before the first card receives focus.
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    const doc = field.ownerDocument;
    const graph = field.closest("[data-workspace-area]");
    const focus = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        isEditableFocused(event.target) ||
        (doc.activeElement !== doc.body && !graph?.contains(doc.activeElement)) ||
        !field.checkVisibility({ visibilityProperty: true })
      )
        return;
      event.preventDefault();
      field.focus();
    };
    doc.addEventListener("keydown", focus);
    return () => doc.removeEventListener("keydown", focus);
  }, []);
  const label = gt`Search tasks…`;
  return (
    <div className="w-56 max-w-80 min-w-36 grow">
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon aria-hidden className="size-3.5" />
        </InputGroupAddon>
        <InputGroupInput
          ref={input}
          type="search"
          size="compact"
          placeholder={label}
          aria-label={label}
          aria-keyshortcuts="/"
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || !value) return;
            if (event.key === "Escape") {
              // The first Escape empties the box. The next one is the board's.
              event.preventDefault();
              event.stopPropagation();
              onChange("");
            } else if (!q || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
              return;
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              if (!onMove) return;
              event.preventDefault();
              onMove(event.key === "ArrowDown" ? 1 : -1);
            } else if (event.key === "Enter" && onOpen) {
              event.preventDefault();
              onOpen();
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          {loading && q ? (
            <LoaderCircleIcon
              aria-hidden
              data-graph-search-loading=""
              className="size-3.5 text-muted-foreground motion-safe:animate-spin"
            />
          ) : null}
          {value ? (
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Clear search`}
              onClick={() => {
                onChange("");
                input.current?.focus();
              }}
            >
              <XIcon />
            </Button>
          ) : (
            <Kbd aria-hidden>/</Kbd>
          )}
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

export function Choice<TValue extends string>({
  label,
  options,
  value,
  onChange,
  placeholder,
  disabled = false,
}: {
  label: string;
  options: readonly { value: TValue; label: string }[];
  value: TValue | null;
  onChange: (value: TValue) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
      disabled={disabled}
    >
      <SelectTrigger size="sm" className="w-full min-w-0" aria-label={label}>
        <SelectValue>{options.find((o) => o.value === value)?.label ?? placeholder}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <span className="block text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

export function TaskPicker({
  label,
  items,
  disabled,
  onChoose,
}: {
  label: string;
  items: readonly Task[];
  disabled: boolean;
  onChoose: (task: Task) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Recency only breaks ties here, so the clock is read once, as the picker opens.
  const [now, setNow] = useState(() => Date.now());
  const filtered = rankTaskPickerItems(items, query, now);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
        if (next) setNow(Date.now());
      }}
    >
      <PopoverTrigger
        render={<Button variant="ghost-muted" size="xs" disabled={disabled} aria-label={label} />}
      >
        <PlusIcon />
        {label}
      </PopoverTrigger>
      <PopoverPopup align="start" width="md" padding="compact" aria-label={label}>
        <div className="flex items-center gap-1.5 px-1 py-1">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <Input
            size="sm"
            aria-label={gt`Find a task`}
            placeholder={gt`Find a task`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="max-h-[38dvh] overflow-y-auto py-1">
          {filtered.length ? (
            filtered.map(({ item: node, ranges, hint }) => (
              <button
                key={node.id}
                type="button"
                data-task-choice={node.id}
                className="flex w-full items-start gap-2 rounded-md px-2 py-2 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => {
                  setOpen(false);
                  setQuery("");
                  onChoose(node);
                }}
              >
                <span className="font-mono text-2xs text-muted-foreground">
                  {node.effectivePriority.toUpperCase()}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span
                    dir="auto"
                    className={cn(
                      "line-clamp-2 wrap-anywhere",
                      ranges.length > 0 && "text-foreground/75",
                    )}
                  >
                    <HighlightedSearchText text={landmark(node)} ranges={ranges} />
                  </span>
                  {hint ? <FactorySearchHintLine hint={hint} className="text-2xs" /> : null}
                </span>
              </button>
            ))
          ) : (
            <p className="px-2 py-2 text-xs text-muted-foreground">
              <T>No matching tasks</T>
            </p>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function Dependencies({
  label,
  items,
  selected,
  onChange,
}: {
  label: string;
  items: readonly Task[];
  selected: readonly string[];
  onChange: (ids: readonly string[]) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-wrap items-center gap-1">
      <TaskPicker
        label={label}
        items={items.filter((n) => !selected.includes(n.id))}
        disabled={!items.length}
        onChoose={(n) => onChange([...selected, n.id])}
      />
      {items
        .filter((n) => selected.includes(n.id))
        .map((n) => (
          <Button
            key={n.id}
            size="xs-multiline"
            variant="secondary"
            aria-label={gt`Remove ${{ title: n.title }}`}
            onClick={() => onChange(selected.filter((id) => id !== n.id))}
          >
            {n.title}
            <XIcon />
          </Button>
        ))}
    </div>
  );
}
type Priority = "p0" | "p1" | "p2" | "p3";
export function TaskDialog({
  creation,
  index,
  commands,
  onClose,
  onCreated,
}: {
  creation: Creation;
  index: GraphIndex;
  commands: GraphCommands;
  onClose: () => void;
  onCreated: (id: string, domain: TaskDomain) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const parent = creation.kind === "create" ? null : creation.node;
  const [chosenDomain, setDomain] = useState(creation.domain);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [acceptance, setAcceptance] = useState("");
  const [starterPrompt, setStarter] = useState("");
  const [kind, setKind] = useState<Task["kind"]>("task");
  const [mode, setMode] = useState<Task["mode"]>(parent?.mode ?? "probe");
  const [icon, setIcon] = useState("auto");
  const [priority, setPriority] = useState<Priority>(
    parent?.priority === "p0" || parent?.priority === "p1" || parent?.priority === "p3"
      ? parent.priority
      : "p2",
  );
  const [dependsOn, setDependsOn] = useState<readonly string[]>([]);
  const [blocks, setBlocks] = useState<readonly string[]>([]);
  const [requestId] = useState(() => randomUUID());
  const { environmentId, busy, readOnly } = commands;
  // An incident always belongs to the Factory.
  const domain = kind === "incident" ? "factory" : chosenDomain;
  const submit = async () => {
    if (!title.trim() || busy || readOnly) return;
    const fields = {
      requestId,
      title: title.trim(),
      description: description.trim(),
      acceptance: acceptance.trim() || null,
      starterPrompt: starterPrompt.trim() || null,
      priority,
      kind,
      domain,
      mode,
      icon: icon === "auto" ? null : icon,
    };
    const result = await commands.submit(
      creation.kind === "create"
        ? { environmentId, action: "create", ...fields, dependsOn, blocks }
        : {
            ...graphSubject(environmentId, creation.node),
            action: creation.kind,
            ...fields,
            project: creation.node.project,
          },
    );
    if (result?.nodeId) onCreated(result.nodeId, domain);
  };
  const items = [...index.tasks.values()].filter((n) => taskBand(n) !== "completed");
  const titleLabel =
    creation.kind === "create"
      ? gt`New task`
      : creation.kind === "add_followup"
        ? gt`Add follow-up`
        : gt`Add blocking child`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{titleLabel}</DialogTitle>
          {parent ? (
            <p className="text-xs wrap-anywhere text-muted-foreground">
              {creation.kind === "add_followup"
                ? gt`Starts after ${{ title: parent.title }}`
                : gt`Must finish before ${{ title: parent.title }}`}
            </p>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          <Field label={gt`Title`}>
            <Input
              aria-label={gt`Task title`}
              placeholder={gt`A short, recognizable title`}
              maxLength={300}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
              }}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <ToggleGroup
              aria-label={gt`Domain`}
              value={[domain]}
              disabled={kind === "incident"}
              onValueChange={(values) => {
                if (values[0] === "factory" || values[0] === "personal") setDomain(values[0]);
              }}
            >
              <Toggle value="factory">{taskDomainLabel("factory", m)}</Toggle>
              <Toggle value="personal">{taskDomainLabel("personal", m)}</Toggle>
            </ToggleGroup>
            <p className="min-w-0 text-2xs text-muted-foreground">
              {domain === "factory"
                ? gt`Starts a Factory thread · PR, merge queue & review.`
                : gt`Starts a normal chat in Chats.`}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label={gt`Kind`}>
              <Choice
                label={gt`Kind`}
                value={kind}
                onChange={setKind}
                options={(["task", "lever", "goal", "incident"] as const).map((value) => ({
                  value,
                  label: taskKindLabel(value, m),
                }))}
              />
            </Field>
            <Field label={gt`Priority`}>
              <Choice
                label={gt`Priority`}
                value={priority}
                onChange={setPriority}
                options={(["p0", "p1", "p2", "p3"] as const).map((value) => ({
                  value,
                  label: value.toUpperCase(),
                }))}
              />
            </Field>
            <Field label={gt`Mode`}>
              <Choice
                label={gt`Mode`}
                value={mode}
                onChange={setMode}
                options={[
                  { value: "probe", label: gt`Review first` },
                  { value: "ship", label: gt`Auto-ship` },
                ]}
              />
            </Field>
            <Field label={gt`Icon`}>
              <Choice
                label={gt`Icon`}
                value={icon}
                onChange={setIcon}
                options={[
                  { value: "auto", label: gt`Automatic` },
                  { value: "target", label: gt`Target` },
                  { value: "zap", label: gt`Bolt` },
                  { value: "shield-check", label: gt`Shield` },
                  { value: "check-circle", label: gt`Check` },
                ]}
              />
            </Field>
          </div>
          <Field label={gt`Description`}>
            <Textarea
              aria-label={gt`Description`}
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={gt`What should change, and why?`}
            />
          </Field>
          <Field label={gt`Acceptance criteria`}>
            <Textarea
              aria-label={gt`Acceptance criteria`}
              rows={2}
              value={acceptance}
              onChange={(e) => setAcceptance(e.target.value)}
              placeholder={gt`What evidence will prove this is done?`}
            />
          </Field>
          <Field label={gt`Starter prompt`}>
            <Textarea
              aria-label={gt`Starter prompt`}
              rows={2}
              value={starterPrompt}
              onChange={(e) => setStarter(e.target.value)}
              placeholder={gt`Optional instructions for the agent`}
            />
          </Field>
          {!parent ? (
            <div className="space-y-1">
              <Dependencies
                label={gt`Depends on`}
                items={items.filter((n) => !blocks.includes(n.id))}
                selected={dependsOn}
                onChange={setDependsOn}
              />
              <Dependencies
                label={gt`Blocks`}
                items={items.filter((n) => !dependsOn.includes(n.id))}
                selected={blocks}
                onChange={setBlocks}
              />
            </div>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={busy || readOnly || !title.trim()} onClick={() => void submit()}>
            <CheckIcon />
            <T>Create task</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
