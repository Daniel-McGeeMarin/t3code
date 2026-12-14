import { useAtomValue } from "@effect/atom-react";
import { pendingDecisions, focusTime } from "@t3tools/client-runtime/state/focus";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { FocusItem, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, MessageCircleQuestionIcon } from "lucide-react";
import { useRef, useState } from "react";
import { focusEnvironment } from "../../state/focus";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { ComposerBanner } from "./ComposerBanner";

type Choice = FocusItem["options"][number];
type Request = ReturnType<typeof pendingDecisions>[number];

export function ComposerDecisionCard({
  threadRef,
  canOperateThread,
}: {
  threadRef: ScopedThreadRef;
  canOperateThread: boolean;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const [selected, setSelected] = useState<string | null>(null);
  const requests = pendingDecisions(servers, threadRef.environmentId, threadRef.threadId);
  const pages = requests.filter(({ item }) => item.options.length > 0);
  const index = Math.max(
    0,
    pages.findIndex((r) => r.item.id === selected),
  );
  const page = pages[index];
  if (!page) return null;
  const incident = page.item.incidentId
    ? requests.find((r) => r.item.kind === "incident" && r.item.incidentId === page.item.incidentId)
        ?.item
    : undefined;
  return (
    <DecisionRequest
      key={page.item.revision}
      request={page}
      canOperateThread={canOperateThread}
      incident={incident}
      index={index}
      count={pages.length}
      onMove={(delta) =>
        setSelected(pages[(index + delta + pages.length) % pages.length]?.item.id ?? null)
      }
    />
  );
}

function DecisionRequest({
  request: { item, fresh },
  canOperateThread,
  incident,
  index,
  count,
  onMove,
}: {
  request: Request;
  canOperateThread: boolean;
  incident: FocusItem | undefined;
  index: number;
  count: number;
  onMove: (direction: number) => void;
}) {
  const gt = useGT();
  const answer = useAtomCommand(focusEnvironment.answer, { reportFailure: false });
  const recommended = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const [confirm, setConfirm] = useState<Choice | null>(null);
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "changed">("idle");
  const [error, setError] = useState<string | null>(null);
  const review = item.kind === "review_budget";
  const disabled = !fresh || !canOperateThread || status !== "idle";
  const submit = async (option: Choice) => {
    if (disabled || inFlight.current || (option.requireReason && !reason.trim())) return;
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
        ...(option.requireReason ? { reason: reason.trim() } : {}),
      },
    });
    inFlight.current = false;
    if (result._tag === "Success") {
      setStatus("saved");
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setStatus(isFocusRequestError(failure) && failure.status === 409 ? "changed" : "idle");
    setError(
      isFocusRequestError(failure)
        ? failure.message
        : gt`Couldn’t confirm the response. Check the latest request before trying again.`,
    );
  };

  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root
        variant="info"
        density="comfortable"
        role="group"
        aria-label={item.title}
        tabIndex={0}
        data-pending-decision=""
        className="rounded-t-2xl outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.target === event.currentTarget) {
            event.preventDefault();
            event.stopPropagation();
            recommended.current?.focus();
          }
        }}
      >
        <ComposerBanner.Row className="px-2.5 pt-1">
          <ComposerBanner.Icon>
            <MessageCircleQuestionIcon className="size-3.5" />
          </ComposerBanner.Icon>
          <ComposerBanner.Content>
            <span className="text-sm font-medium wrap-anywhere" dir="auto">
              {item.title}
            </span>
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            {count > 1 ? (
              <>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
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
              </>
            ) : null}
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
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
            {review ? (
              <p className="text-foreground/90">
                <T>
                  The agent reached its review limit. Settle this chat, keep working without another
                  review, or snooze for 24 hours. One extra review applies only to this chat.
                </T>
              </p>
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
            {!review && item.consequenceOfDelay ? (
              <p className="text-foreground/90">
                <span className="me-2 font-medium text-muted-foreground">
                  <T>If this waits</T>
                </span>
                <bdi>{item.consequenceOfDelay}</bdi>
              </p>
            ) : null}
            {item.options.length > 0 && !confirm ? (
              <div className="pt-1">
                {!review ? (
                  <p className="mb-1 text-muted-foreground">
                    <T>Choose a response</T>
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-1.5">
                  {item.options.map((option) => (
                    <Button
                      key={option.id}
                      ref={option.recommended ? recommended : undefined}
                      size="sm-multiline"
                      variant={option.recommended ? "default" : "outline"}
                      className="max-w-full text-start wrap-anywhere"
                      disabled={disabled}
                      onClick={() => {
                        if (option.requireReason) {
                          setConfirm(option);
                          setError(null);
                        } else void submit(option);
                      }}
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
              {!canOperateThread ? (
                <T>You have read-only access</T>
              ) : !fresh ? (
                <T>Waiting for current data</T>
              ) : status === "saving" ? (
                <T>Submitting…</T>
              ) : status === "saved" ? (
                <T>Response submitted</T>
              ) : null}
            </div>
            {error ? (
              <div role="alert" className="text-destructive">
                {error}
              </div>
            ) : null}
          </ComposerBanner.Body>
        </ComposerBanner.Scroll>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
