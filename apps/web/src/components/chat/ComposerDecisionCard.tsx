import { useAtomValue } from "@effect/atom-react";
import {
  threadActions,
  decisionNote,
  decisionSummary,
  focusTime,
} from "@t3tools/client-runtime/state/focus";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { DECISION_NOTE_MAX_LENGTH, type FocusItem, type ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MessageCircleQuestionIcon,
  PauseIcon,
  RotateCcwIcon,
  type LucideIcon,
} from "lucide-react";
import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { focusEnvironment } from "../../state/focus";
import { useAtomCommand } from "../../state/use-atom-command";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { TaskMarkdown } from "../graph/TaskMarkdown";
import { ComposerBanner } from "./ComposerBanner";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { ThreadGraphButton } from "./ThreadGraphButton";

type Choice = FocusItem["options"][number];
type Request = ReturnType<typeof threadActions>["pages"][number];

/** A banner narrower than this can't hold a review's four answers as buttons on one row. */
const REVIEW_BUTTONS_MIN_WIDTH = 420;
/** The answers a review row shows as icons once even four short labels can't share it. */
const reviewRowIcons: Record<string, LucideIcon> = {
  continue: RotateCcwIcon,
  park: PauseIcon,
};

export interface ComposerDecisionCardHandle {
  /** True while a plan or review bar is showing an answer `submitPrimary` would claim. */
  hasPrimary: () => boolean;
  /**
   * Runs the plan or review bar's primary answer, as its button would.
   * False when no such bar is showing, so the key that asked keeps its usual meaning.
   * A held key (`repeat`) is claimed without answering again.
   */
  submitPrimary: (options?: { readonly repeat?: boolean }) => boolean;
}

export function ComposerDecisionCard({
  threadRef,
  canOperateThread,
  draftText = "",
  onNoteSubmitted,
  handleRef,
}: {
  threadRef: ScopedThreadRef;
  canOperateThread: boolean;
  /** The composer's text. A plan or review answer that starts, ships or replans takes it as its note. */
  draftText?: string;
  /** The server accepted an answer carrying `submitted`, the draft text exactly as it was sent. */
  onNoteSubmitted?: (submitted: string) => void;
  handleRef?: Ref<ComposerDecisionCardHandle>;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const [selected, setSelected] = useState<string | null>(null);
  const { task, pages, index, current, incident, watch } = threadActions(
    servers,
    threadRef,
    selected,
  );
  const gt = useGT();
  if (!current && !watch?.brief) return null;
  return (
    <>
      {watch?.brief ? (
        <ComposerBanner.Attachment>
          <ComposerBanner.Root variant="info">
            <details
              key={watch.generation}
              open={
                (watch.verdict !== "resolved" && watch.verdict !== "false_alarm") ||
                watch.hotpatch?.active === true
              }
              className="px-3 py-1.5"
            >
              <summary className="cursor-pointer text-xs font-medium">{gt`Customer Watch`}</summary>
              <ComposerBanner.Scroll className="max-h-[min(15rem,30dvh)]">
                <TaskMarkdown text={watch.brief} environmentId={threadRef.environmentId} compact />
              </ComposerBanner.Scroll>
            </details>
          </ComposerBanner.Root>
        </ComposerBanner.Attachment>
      ) : null}
      {current ? (
        <DecisionRequest
          key={current.item.id + ":" + current.item.revision}
          request={current}
          nodeId={task?.nodeId}
          canOperateThread={canOperateThread}
          draftText={draftText}
          onNoteSubmitted={onNoteSubmitted}
          handleRef={handleRef}
          incident={incident}
          index={index}
          count={pages.length}
          onMove={(delta) =>
            setSelected(pages[(index + delta + pages.length) % pages.length]?.item.id ?? null)
          }
        />
      ) : null}
    </>
  );
}

function DecisionRequest({
  request: { item, fresh },
  nodeId,
  canOperateThread,
  draftText,
  onNoteSubmitted,
  handleRef,
  incident,
  index,
  count,
  onMove,
}: {
  request: Request;
  nodeId: string | undefined;
  canOperateThread: boolean;
  draftText: string;
  onNoteSubmitted: ((submitted: string) => void) | undefined;
  handleRef: Ref<ComposerDecisionCardHandle> | undefined;
  incident: FocusItem | undefined;
  index: number;
  count: number;
  onMove: (direction: number) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const summary = decisionSummary(item, m, draftText.trim().length > 0);
  const answer = useAtomCommand(focusEnvironment.answer, { reportFailure: false });
  const recommended = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const [confirm, setConfirm] = useState<Choice | null>(null);
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "changed">("idle");
  const [error, setError] = useState<string | null>(null);
  const review = item.kind === "review_budget";
  // A plan has one answer and nothing to read, so it stays a single bar.
  const plan = item.kind === "send_to_work";
  const full = plan || summary.actions.length > 1;
  const [narrow, setNarrow] = useState(false);
  const measure = (banner: HTMLDivElement | null) => {
    if (!banner || !review) return;
    const update = () => setNarrow(banner.clientWidth < REVIEW_BUTTONS_MIN_WIDTH);
    update();
    return observeResize(banner, update);
  };
  const open = plan ? confirm !== null || error !== null : expanded;
  const disabled = !fresh || !canOperateThread || status !== "idle";
  const blocked = !canOperateThread ? (
    <T>You have read-only access</T>
  ) : !fresh ? (
    <T>Waiting for current data</T>
  ) : null;
  const submit = async (option: Choice) => {
    if (disabled || inFlight.current || (option.requireReason && !reason.trim())) return;
    const note = decisionNote(item, option.id, draftText);
    // The server rejects a longer note, so say why before sending instead of failing vaguely after.
    if (note && note.length > DECISION_NOTE_MAX_LENGTH) {
      setExpanded(true);
      setError(
        gt`This note is too long to send with your answer. Shorten it, or send it as a message first.`,
      );
      return;
    }
    inFlight.current = true;
    setStatus("saving");
    setError(null);
    const { environmentId, threadId, id, revision } = item;
    const result = await answer({
      environmentId,
      input: {
        environmentId,
        threadId,
        id,
        revision,
        optionId: option.id,
        ...(note ? { note } : {}),
        ...(option.requireReason ? { reason: reason.trim() } : {}),
      },
    });
    inFlight.current = false;
    if (result._tag === "Success") {
      if (note) onNoteSubmitted?.(draftText);
      setStatus("saved");
      return;
    }
    setExpanded(true);
    const failure = squashAtomCommandFailure(result);
    setStatus(isFocusRequestError(failure) && failure.status === 409 ? "changed" : "idle");
    setError(
      isFocusRequestError(failure)
        ? failure.message
        : gt`Couldn’t confirm the response. Check the latest request before trying again.`,
    );
  };

  const choose = (option: Choice) => {
    if (option.requireReason) {
      setExpanded(true);
      setConfirm(option);
      setError(null);
    } else void submit(option);
  };
  const primaryId = plan ? "work" : review ? "finish" : null;
  const primary = summary.options.find((option) => option.id === primaryId);
  const hasPrimary = primary !== undefined && status !== "saved";
  useImperativeHandle(handleRef, () => ({
    hasPrimary: () => hasPrimary,
    submitPrimary: (options) => {
      if (!primary || !hasPrimary) return false;
      if (options?.repeat) return true;
      if (!disabled && !confirm) choose(primary);
      else if (blocked) setExpanded(true);
      return true;
    },
  }));
  if (status === "saved") return null;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root
        variant="info"
        role="group"
        aria-label={summary.title}
        tabIndex={0}
        data-pending-decision=""
        ref={measure}
        className="rounded-t-2xl outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.target === event.currentTarget) {
            event.preventDefault();
            event.stopPropagation();
            if (recommended.current) recommended.current.focus();
            else setExpanded(true);
          }
        }}
      >
        <Collapsible open={open} onOpenChange={setExpanded}>
          {/* The answers come last, so a narrow composer wraps them whole onto their own row. */}
          <div className={cn("flex min-w-0 items-center gap-1 px-1", full && "flex-wrap")}>
            {nodeId ? <ThreadGraphButton nodeId={nodeId} /> : null}
            {plan ? (
              <ComposerBanner.Row className="min-w-16 flex-1">
                <ComposerBanner.Icon>
                  <MessageCircleQuestionIcon className="size-3.5" />
                </ComposerBanner.Icon>
                <ComposerBanner.Content>
                  <span className="shrink-0 font-medium" dir="auto">
                    {summary.title}
                  </span>
                  {blocked ? (
                    <>
                      <ComposerBanner.Separator />
                      <span role="status" className="truncate text-muted-foreground">
                        {blocked}
                      </span>
                    </>
                  ) : null}
                </ComposerBanner.Content>
              </ComposerBanner.Row>
            ) : (
              <CollapsibleTrigger
                render={<ComposerBanner.Row render={<button type="button" />} />}
                className={cn("flex-1", full && "min-w-40")}
                aria-label={summary.title}
                title={summary.title}
              >
                <ComposerBanner.Icon>
                  <MessageCircleQuestionIcon className="size-3.5" />
                </ComposerBanner.Icon>
                <ComposerBanner.Content>
                  <span
                    className={
                      expanded ? "text-sm font-medium wrap-anywhere" : "truncate font-medium"
                    }
                    dir="auto"
                  >
                    {summary.title}
                  </span>
                </ComposerBanner.Content>
                <ComposerBanner.Actions>
                  <ComposerBanner.ToggleIcon expanded={expanded} />
                </ComposerBanner.Actions>
              </CollapsibleTrigger>
            )}
            {count > 1 ? (
              <span className="flex flex-none items-center gap-1">
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  className="@max-[400px]:hidden"
                  aria-label={gt`Previous request`}
                  onClick={() => onMove(-1)}
                  disabled={status === "saving"}
                >
                  <ChevronLeftIcon />
                </Button>
                <ComposerBanner.Count>
                  {index + 1}/{count}
                </ComposerBanner.Count>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Next request`}
                  onClick={() => onMove(1)}
                  disabled={status === "saving"}
                >
                  <ChevronRightIcon />
                </Button>
              </span>
            ) : null}
            {!confirm && !expanded && review && narrow && summary.actions.length > 0 ? (
              // Four answers share one row here, so they join into one control and split its width.
              // Its outline is a ring, not a border, so each answer keeps the row's full height.
              <div className="flex h-11 w-full min-w-0 divide-x divide-input overflow-hidden rounded-(--control-radius) bg-popover inset-ring inset-ring-input sm:h-8 dark:bg-input/32">
                {summary.actions.map(({ option, label }) => {
                  const Icon = reviewRowIcons[option.id];
                  return (
                    <button
                      key={option.id}
                      type="button"
                      ref={option.recommended ? recommended : undefined}
                      aria-label={label}
                      disabled={disabled}
                      className={cn(
                        "flex min-w-0 flex-auto cursor-pointer items-center justify-center px-px text-center text-xs/3.5 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:opacity-64",
                        Icon && "@max-[280px]:w-11 @max-[280px]:flex-none",
                        option.recommended
                          ? "bg-primary text-primary-foreground hover:bg-primary/90 focus-visible:ring-primary-foreground"
                          : "text-foreground hover:bg-accent/50",
                      )}
                      onClick={() => choose(option)}
                    >
                      {Icon ? <Icon className="size-4 @min-[280px]:hidden" /> : null}
                      <span className={cn(Icon && "@max-[280px]:sr-only")}>{label}</span>
                    </button>
                  );
                })}
              </div>
            ) : !confirm && (plan || !expanded) && summary.actions.length > 0 ? (
              <div
                className={
                  full ? "ms-auto flex max-w-full flex-wrap justify-end gap-1" : "contents"
                }
              >
                {summary.actions.map(({ option, label }) => (
                  <Button
                    key={option.id}
                    size="xs"
                    variant={option.recommended || plan ? "default" : "outline"}
                    className={full ? "flex-none" : "max-w-[40%]"}
                    ref={option.recommended || plan ? recommended : undefined}
                    aria-label={label}
                    title={label}
                    disabled={disabled}
                    onClick={() => choose(option)}
                  >
                    <span className="truncate">{label}</span>
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
          <CollapsiblePanel>
            <ComposerBanner.Scroll>
              <ComposerBanner.Body className="space-y-1.5 ps-10 pe-5 pt-1 pb-2 text-xs/5 wrap-anywhere sm:ps-9.5">
                {incident && incident !== item ? (
                  <p className="text-muted-foreground" dir="auto">
                    {incident.recommendation}
                  </p>
                ) : null}
                {item.deadlineAt ? (
                  <p className="text-muted-foreground">{focusTime(item.deadlineAt, true)}</p>
                ) : null}
                {plan ? null : review ? (
                  <p className="text-foreground/90">{summary.description}</p>
                ) : item.recommendation ? (
                  <p className="whitespace-pre-line text-foreground/90">
                    {item.options.length && item.kind !== "needs_human" ? (
                      <span className="me-2 font-medium text-muted-foreground">
                        <T>Recommendation</T>
                      </span>
                    ) : null}
                    <bdi>{item.recommendation}</bdi>
                  </p>
                ) : null}
                {!review && !plan && item.consequenceOfDelay ? (
                  <p className="text-foreground/90">
                    <span className="me-2 font-medium text-muted-foreground">
                      <T>If this waits</T>
                    </span>
                    <bdi>{item.consequenceOfDelay}</bdi>
                  </p>
                ) : null}
                {item.options.length > 0 && !confirm && !plan ? (
                  <div className="pt-1">
                    {!review ? (
                      <p className="mb-1 text-muted-foreground">
                        <T>Choose a response</T>
                      </p>
                    ) : null}
                    <div className="flex flex-wrap gap-1.5">
                      {summary.options.map((option) => (
                        <Button
                          key={option.id}
                          ref={option.recommended ? recommended : undefined}
                          size="sm-multiline"
                          variant={option.recommended ? "default" : "outline"}
                          className="max-w-full text-start wrap-anywhere"
                          disabled={disabled}
                          onClick={() => choose(option)}
                        >
                          {option.label}
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : null}
                {confirm ? (
                  <div className="space-y-2 pt-1">
                    <label className="grid gap-1 text-muted-foreground">
                      <span>
                        <T>Reason for choosing</T>{" "}
                        <bdi className="font-medium text-foreground">{confirm.label}</bdi>
                      </span>
                      <Textarea
                        size="sm"
                        rows={2}
                        maxLength={2000}
                        value={reason}
                        disabled={disabled}
                        onChange={(e) => setReason(e.currentTarget.value)}
                        onKeyDown={(e) => e.stopPropagation()}
                      />
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm-multiline"
                        className="max-w-full wrap-anywhere"
                        disabled={disabled || !reason.trim()}
                        onClick={() => void submit(confirm)}
                      >
                        <T>Confirm</T>
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost-muted"
                        disabled={status === "saving"}
                        onClick={() => {
                          setConfirm(null);
                          setReason("");
                          setError(null);
                        }}
                      >
                        <T>Cancel</T>
                      </Button>
                    </div>
                  </div>
                ) : null}
                <div role="status" className="text-muted-foreground empty:hidden">
                  {(plan ? null : blocked) ?? (status === "saving" ? <T>Submitting…</T> : null)}
                </div>
                {error ? (
                  <div role="alert" className="text-destructive">
                    {error}
                  </div>
                ) : null}
              </ComposerBanner.Body>
            </ComposerBanner.Scroll>
          </CollapsiblePanel>
        </Collapsible>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
