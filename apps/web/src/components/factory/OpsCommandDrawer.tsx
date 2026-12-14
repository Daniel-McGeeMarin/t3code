import { T, useGT, useMessages, Var } from "gt-react";
import { Undo2Icon, WrenchIcon } from "lucide-react";
import { useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

import type {
  ActiveSlotItem,
  HandoffItem,
  IncidentSummary,
  LedgerRow,
  NeedsYouItem,
  OpsAction,
  OpsActionResult,
  OpsStripSnapshot,
} from "../../lib/factoryApi";
import { cn } from "../../lib/utils";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { ScrollArea } from "../ui/scroll-area";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import {
  formatCountdown,
  groupIncidentsWithLedger,
  needsYouAction,
  reduceNeedsYouKey,
  type NeedsYouKeyState,
  type OpsTab,
} from "./factory.logic";

export type OpsActionOutcome =
  | { readonly ok: true; readonly result: OpsActionResult }
  | { readonly ok: false; readonly message: string | null };

interface OpsActions {
  /** The key of the action in flight, so only its own button shows as busy. */
  readonly pendingKey: string | null;
  readonly failure: { readonly key: string; readonly message: string | null } | null;
  readonly run: (key: string, action: OpsAction) => Promise<OpsActionOutcome>;
  readonly openThread: (threadId: string) => void;
}

const TAB_ORDER: ReadonlyArray<OpsTab> = ["incidents", "needsYou", "handoffs", "health"];

function Countdown(props: { readonly at: string | null; readonly nowMs: number }) {
  const messages = useMessages();
  const countdown = formatCountdown(props.at, props.nowMs, messages);
  if (countdown === null) return null;
  return (
    <span
      data-countdown={countdown.overdue ? "overdue" : "running"}
      className={cn(
        "shrink-0 font-mono text-2xs whitespace-nowrap tabular-nums",
        countdown.overdue ? "text-warning-foreground" : "text-muted-foreground",
      )}
    >
      {countdown.label}
    </span>
  );
}

function Section(props: {
  readonly title: string;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex items-baseline justify-between gap-2 text-2xs font-medium text-muted-foreground">
        <span>{props.title}</span>
        {props.aside}
      </h3>
      {props.children}
    </section>
  );
}

function EmptyNote(props: { readonly children: ReactNode }) {
  return <p className="py-1 text-xs text-muted-foreground">{props.children}</p>;
}

function ActionFailure(props: { readonly actions: OpsActions; readonly actionKey: string }) {
  if (props.actions.failure?.key !== props.actionKey) return null;
  return (
    <p role="alert" className="text-2xs text-destructive-foreground">
      {props.actions.failure.message === null ? (
        <T>That did not go through. The operations backend is not answering.</T>
      ) : (
        <T>
          That did not go through: <Var>{props.actions.failure.message}</Var>
        </T>
      )}
    </p>
  );
}

function LedgerRowView(props: {
  readonly row: LedgerRow;
  readonly nowMs: number;
  readonly actions: OpsActions;
}) {
  const { row, actions } = props;
  const [confirming, setConfirming] = useState(false);
  const key = `revert:${row.id}`;
  const active = row.status === "active";
  return (
    <div data-ledger-row={row.id} data-ledger-status={row.status} className="flex flex-col gap-1">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-xs text-foreground">
          <span className="text-muted-foreground">
            <T>Wave-1 auto-fix</T>
          </span>{" "}
          {row.summary}
        </p>
        {active ? (
          <Countdown at={row.expiresAt} nowMs={props.nowMs} />
        ) : (
          <Badge variant="outline" size="sm">
            {row.status === "reverted" ? (
              <T>Reverted</T>
            ) : row.status === "expired" ? (
              <T>Expired</T>
            ) : (
              <T>Superseded</T>
            )}
          </Badge>
        )}
      </div>
      {active && row.revertible ? (
        confirming ? (
          <div className="flex flex-wrap items-center gap-2 text-2xs">
            <span className="text-warning-foreground">
              <T>Undo this hot patch? Whatever it was holding back returns.</T>
            </span>
            <Button
              variant="destructive-outline"
              size="compact"
              disabled={actions.pendingKey === key}
              onClick={async () => {
                const outcome = await actions.run(key, {
                  action: "ledger_revert",
                  payload: { ledgerId: row.id },
                });
                if (outcome.ok) setConfirming(false);
              }}
            >
              <T>Undo it</T>
            </Button>
            <Button variant="ghost-muted" size="compact" onClick={() => setConfirming(false)}>
              <T>Keep</T>
            </Button>
          </div>
        ) : (
          <div>
            <Button variant="ghost-muted" size="compact" onClick={() => setConfirming(true)}>
              <Undo2Icon />
              <T>Undo</T>
            </Button>
          </div>
        )
      ) : null}
      <ActionFailure actions={actions} actionKey={key} />
    </div>
  );
}

function PermanentFixButton(props: {
  readonly incidentId: string | null;
  readonly ledgerId: string | null;
  readonly threadId: string | null;
  readonly actions: OpsActions;
}) {
  const { actions } = props;
  const key = `wave2:${props.incidentId ?? props.ledgerId ?? ""}`;
  return (
    <>
      <div>
        <Button
          variant="outline"
          size="compact"
          data-open-wave2={props.incidentId ?? props.ledgerId ?? ""}
          disabled={actions.pendingKey === key}
          onClick={async () => {
            if (props.threadId !== null) {
              actions.openThread(props.threadId);
              return;
            }
            const outcome = await actions.run(key, {
              action: "open_wave2_neon_thread",
              payload: { incidentId: props.incidentId, ledgerId: props.ledgerId },
            });
            if (outcome.ok && outcome.result.threadId !== null) {
              actions.openThread(outcome.result.threadId);
            }
          }}
        >
          <WrenchIcon />
          <T>Open Wave-2 permanent fix (Neon)</T>
        </Button>
      </div>
      <ActionFailure actions={actions} actionKey={key} />
    </>
  );
}

function IncidentCard(props: {
  readonly incident: IncidentSummary;
  readonly ledger: ReadonlyArray<LedgerRow>;
  readonly nowMs: number;
  readonly actions: OpsActions;
}) {
  const { incident } = props;
  const activeRow = props.ledger.find((row) => row.status === "active") ?? null;
  return (
    <article
      data-incident={incident.id}
      data-incident-status={incident.status}
      className={cn(
        "flex flex-col gap-2 rounded-md border p-2.5",
        incident.status === "uncontained"
          ? "border-destructive/32 bg-destructive/4"
          : incident.status === "contained"
            ? "border-warning/32 bg-warning-surface"
            : "border-border/60",
      )}
    >
      <header className="flex items-start justify-between gap-2">
        <h4 className="min-w-0 text-sm font-medium text-foreground">{incident.title}</h4>
        <span className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
          <Badge
            variant={
              incident.status === "uncontained"
                ? "error"
                : incident.status === "contained"
                  ? "warning"
                  : "success"
            }
            size="sm"
          >
            {incident.status === "uncontained" ? (
              <T>Not contained</T>
            ) : incident.status === "contained" ? (
              <T>Contained</T>
            ) : (
              <T>Resolved</T>
            )}
          </Badge>
          <RelativeTime timestamp={incident.startedAt} />
        </span>
      </header>
      {incident.whatBroke.length > 0 ? (
        <p className="text-xs text-foreground/80">
          <span className="text-muted-foreground">
            <T>What broke</T>
          </span>{" "}
          {incident.whatBroke}
        </p>
      ) : null}
      {props.ledger.length === 0 && incident.wave1Summary !== null ? (
        <p className="text-xs text-foreground/80">
          <span className="text-muted-foreground">
            <T>Wave-1 auto-fix</T>
          </span>{" "}
          {incident.wave1Summary}
        </p>
      ) : null}
      {props.ledger.map((row) => (
        <LedgerRowView key={row.id} row={row} nowMs={props.nowMs} actions={props.actions} />
      ))}
      <PermanentFixButton
        incidentId={incident.id}
        ledgerId={activeRow?.id ?? null}
        threadId={incident.wave2ThreadId ?? activeRow?.wave2ThreadId ?? null}
        actions={props.actions}
      />
    </article>
  );
}

function IncidentsTab(props: {
  readonly snapshot: OpsStripSnapshot;
  readonly nowMs: number;
  readonly actions: OpsActions;
}) {
  const gt = useGT();
  const { incidents, unattachedLedger } = groupIncidentsWithLedger(props.snapshot);
  return (
    <>
      <Section title={gt`Incidents`}>
        {incidents.length === 0 ? (
          <EmptyNote>
            <T>No active or recent incidents.</T>
          </EmptyNote>
        ) : (
          incidents.map(({ incident, ledger }) => (
            <IncidentCard
              key={incident.id}
              incident={incident}
              ledger={ledger}
              nowMs={props.nowMs}
              actions={props.actions}
            />
          ))
        )}
      </Section>
      {unattachedLedger.length > 0 ? (
        <Section title={gt`Mitigation ledger`}>
          {unattachedLedger.map((row) => (
            <div
              key={row.id}
              className="flex flex-col gap-2 rounded-md border border-border/60 p-2.5"
            >
              <LedgerRowView row={row} nowMs={props.nowMs} actions={props.actions} />
              {row.status === "active" ? (
                <PermanentFixButton
                  incidentId={null}
                  ledgerId={row.id}
                  threadId={row.wave2ThreadId}
                  actions={props.actions}
                />
              ) : null}
            </div>
          ))}
        </Section>
      ) : null}
    </>
  );
}

function NeedsYouCard(props: {
  readonly item: NeedsYouItem;
  readonly focused: boolean;
  readonly armedOptionId: string | null;
  readonly nowMs: number;
  readonly actions: OpsActions;
  readonly onArm: (optionId: string) => void;
  readonly onCommit: (optionId: string, reason?: string) => void;
}) {
  const { item, actions } = props;
  const key = `needs-you:${item.id}`;
  const needsReason = item.options.find((o) => o.id === props.armedOptionId)?.requireReason;
  return (
    <article
      data-needs-you={item.id}
      data-focused={props.focused ? "true" : undefined}
      className={cn(
        "flex flex-col gap-2 rounded-md border p-2.5",
        props.focused ? "border-ring/60 bg-accent/40" : "border-border/60",
      )}
    >
      <header className="flex items-start justify-between gap-2">
        <h4 className="min-w-0 text-sm font-medium text-foreground">{item.title}</h4>
        <span className="flex shrink-0 items-center gap-1.5">
          {item.kind === "review_budget" ? (
            <Badge variant="warning" size="sm">
              <T>Review budget</T>
            </Badge>
          ) : null}
          <Countdown at={item.deadlineAt} nowMs={props.nowMs} />
        </span>
      </header>
      {item.recommendation.length > 0 ? (
        <p className="text-xs text-foreground">
          <span className="text-muted-foreground">
            <T>Recommended</T>
          </span>{" "}
          {item.recommendation}
        </p>
      ) : null}
      {item.consequenceOfDelay.length > 0 ? (
        <p className="text-xs text-foreground/80">
          <span className="text-muted-foreground">
            <T>If this waits</T>
          </span>{" "}
          {item.consequenceOfDelay}
        </p>
      ) : null}
      {item.evidence.length > 0 || item.threadId !== null ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs">
          <span className="text-muted-foreground">
            <T>Evidence</T>
          </span>
          {item.evidence.map((evidence) =>
            evidence.threadId !== null ? (
              <InlineButton
                key={evidence.label}
                onClick={() => actions.openThread(evidence.threadId!)}
              >
                {evidence.label}
              </InlineButton>
            ) : evidence.url !== null ? (
              <InlineButton
                key={evidence.label}
                render={<a href={evidence.url} target="_blank" rel="noreferrer" />}
              >
                {evidence.label}
              </InlineButton>
            ) : (
              <span key={evidence.label} className="text-foreground/80">
                {evidence.label}
              </span>
            ),
          )}
          {item.threadId !== null ? (
            <InlineButton tone="muted" onClick={() => actions.openThread(item.threadId!)}>
              <T>Open thread</T>
            </InlineButton>
          ) : null}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {item.options.map((option, index) => {
          const armed = props.armedOptionId === option.id;
          return (
            <Button
              key={option.id}
              variant={armed ? "default" : "outline"}
              size="compact"
              data-option={option.id}
              data-armed={armed ? "true" : undefined}
              disabled={actions.pendingKey === key || (armed && needsReason)}
              onClick={() => (armed ? props.onCommit(option.id) : props.onArm(option.id))}
            >
              {index < 9 ? <span className="font-mono opacity-70">{index + 1}</span> : null}
              {option.label}
              {option.recommended ? (
                <span className="opacity-70">
                  <T>(recommended)</T>
                </span>
              ) : null}
            </Button>
          );
        })}
        {props.armedOptionId !== null && !needsReason ? (
          <span className="flex items-center gap-1 text-2xs text-muted-foreground">
            <Kbd>Enter</Kbd>
            <T>to confirm</T>
          </span>
        ) : null}
      </div>
      {needsReason && props.armedOptionId !== null ? (
        <form
          key={props.armedOptionId}
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
            if (reason && props.armedOptionId) props.onCommit(props.armedOptionId, reason);
          }}
        >
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
            <T>Reason for this decision</T>
            <Input size="compact" name="reason" required pattern=".*\S.*" autoFocus />
          </label>
          <Button type="submit" size="compact" disabled={actions.pendingKey === key}>
            <T>Confirm</T>
          </Button>
        </form>
      ) : null}
      <ActionFailure actions={actions} actionKey={key} />
    </article>
  );
}

function NeedsYouTab(props: {
  readonly items: ReadonlyArray<NeedsYouItem>;
  readonly nowMs: number;
  readonly actions: OpsActions;
}) {
  const gt = useGT();
  const [keys, setKeys] = useState<NeedsYouKeyState>({ index: 0, armedOptionId: null });
  const index = Math.min(keys.index, Math.max(props.items.length - 1, 0));
  const commit = (item: NeedsYouItem, optionId: string, reason?: string) => {
    const option = item.options.find((candidate) => candidate.id === optionId);
    if (option === undefined || (option.requireReason && !reason?.trim())) return;
    setKeys({ index, armedOptionId: null });
    void props.actions.run(`needs-you:${item.id}`, needsYouAction(item, option, reason));
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.target instanceof HTMLInputElement)
      return;
    // Enter on a focused button is that button's own click.
    if (event.key === "Enter" && event.target instanceof HTMLButtonElement) return;
    const next = reduceNeedsYouKey({ ...keys, index }, event.key, props.items);
    if (!next.handled) return;
    event.preventDefault();
    event.stopPropagation();
    if (next.commit) commit(next.commit.item, next.commit.option.id);
    else setKeys(next.state);
  };
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={gt`Decisions that need you`}
      data-needs-you-list
      className="flex flex-col gap-2 outline-none"
      onKeyDown={onKeyDown}
      ref={(node) => {
        // The keys act on this list, so it takes focus when its tab opens.
        if (node && !node.contains(document.activeElement)) node.focus({ preventScroll: true });
      }}
    >
      {props.items.length === 0 ? (
        <EmptyNote>
          <T>Nothing is waiting on you.</T>
        </EmptyNote>
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-1 text-2xs text-muted-foreground">
            <Kbd>J</Kbd>
            <Kbd>K</Kbd>
            <T>move</T>
            <Kbd>1-9</Kbd>
            <T>pick an option</T>
            <Kbd>Enter</Kbd>
            <T>confirm</T>
          </p>
          {props.items.map((item, itemIndex) => (
            <NeedsYouCard
              key={item.id}
              item={item}
              focused={itemIndex === index}
              armedOptionId={itemIndex === index ? keys.armedOptionId : null}
              nowMs={props.nowMs}
              actions={props.actions}
              onArm={(optionId) => setKeys({ index: itemIndex, armedOptionId: optionId })}
              onCommit={(optionId, reason) => commit(item, optionId, reason)}
            />
          ))}
        </>
      )}
    </div>
  );
}

function SlotRow(props: {
  readonly slot: ActiveSlotItem;
  readonly nowMs: number;
  readonly actions: OpsActions;
}) {
  const { slot } = props;
  return (
    <li data-slot-thread={slot.threadId} className="flex min-w-0 items-center gap-2 text-xs">
      <span className="min-w-0 flex-1 truncate">
        {slot.threadId ? (
          <InlineButton onClick={() => props.actions.openThread(slot.threadId!)}>
            {slot.title}
          </InlineButton>
        ) : (
          slot.title
        )}
      </span>
      {slot.isIncident ? (
        <Badge variant="error" size="sm">
          <T>Incident</T>
        </Badge>
      ) : null}
      {slot.lane === "waiting" ? (
        <span className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
          {slot.owner !== null ? (
            <span>
              <T>
                on <Var>{slot.owner}</Var>
              </T>
            </span>
          ) : null}
          <Countdown at={slot.deadlineAt} nowMs={props.nowMs} />
          {slot.unblocks > 0 ? (
            <span data-unblocks={slot.unblocks}>
              <T>
                unblocks <Var>{slot.unblocks}</Var>
              </T>
            </span>
          ) : null}
        </span>
      ) : null}
    </li>
  );
}

function HandoffRow(props: {
  readonly handoff: HandoffItem;
  readonly nowMs: number;
  readonly actions: OpsActions;
}) {
  const { handoff, actions } = props;
  const ackKey = `handoff-ack:${handoff.id}`;
  const delegateKey = `handoff-delegate:${handoff.id}`;
  const busy = actions.pendingKey === ackKey || actions.pendingKey === delegateKey;
  return (
    <li
      data-handoff={handoff.id}
      data-handoff-status={handoff.status}
      className="flex flex-col gap-1.5 rounded-md border border-border/60 p-2.5"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-xs text-foreground">{handoff.title}</p>
        <span className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
          <Badge variant={handoff.direction === "waiting_on_ben" ? "warning" : "info"} size="sm">
            {handoff.direction === "waiting_on_ben" ? <T>Waiting on Ben</T> : <T>From Ben</T>}
          </Badge>
          <Countdown at={handoff.deadlineAt} nowMs={props.nowMs} />
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {handoff.direction === "from_ben" && handoff.status === "open" ? (
          <>
            <Button
              variant="outline"
              size="compact"
              disabled={busy}
              onClick={() =>
                void actions.run(ackKey, {
                  action: "handoff_ack",
                  payload: { handoffId: handoff.id },
                })
              }
            >
              <T>Ack</T>
            </Button>
            <Button
              variant="ghost-muted"
              size="compact"
              disabled={busy}
              onClick={() =>
                void actions.run(delegateKey, {
                  action: "handoff_delegate",
                  payload: { handoffId: handoff.id },
                })
              }
            >
              <T>Delegate to an agent</T>
            </Button>
          </>
        ) : handoff.status === "acked" ? (
          <span className="text-2xs text-muted-foreground">
            <T>Acknowledged</T>
          </span>
        ) : handoff.status === "delegated" ? (
          <span className="text-2xs text-muted-foreground">
            <T>Delegated</T>
          </span>
        ) : null}
        {handoff.unblocks > 0 ? (
          <span className="text-2xs text-muted-foreground" data-unblocks={handoff.unblocks}>
            <T>
              unblocks <Var>{handoff.unblocks}</Var>
            </T>
          </span>
        ) : null}
        {handoff.threadId !== null ? (
          <InlineButton tone="muted" onClick={() => actions.openThread(handoff.threadId!)}>
            <T>Open thread</T>
          </InlineButton>
        ) : null}
      </div>
      <ActionFailure actions={actions} actionKey={ackKey} />
      <ActionFailure actions={actions} actionKey={delegateKey} />
    </li>
  );
}

function HandoffsTab(props: {
  readonly snapshot: OpsStripSnapshot;
  readonly nowMs: number;
  readonly actions: OpsActions;
}) {
  const gt = useGT();
  const { activeSlots, handoffs } = props.snapshot;
  const lanes = [
    { lane: "now", title: gt({ context: "attention slots in use right now" })`Now` },
    { lane: "waiting", title: gt`Waiting on a blocking contract` },
    { lane: "next", title: gt({ context: "attention slots queued next" })`Next` },
  ] as const;
  const open = handoffs.filter((handoff) => handoff.status !== "done");
  return (
    <>
      <Section
        title={gt`Active slots`}
        aside={
          <span className="font-mono tabular-nums" data-slots-used>
            {`${activeSlots.used}/${activeSlots.cap}`}
            {activeSlots.incidentUsed > 0 ? (
              <span className="ml-1.5 text-warning-foreground">
                <T>
                  Incidents <Var>{activeSlots.incidentUsed}</Var> · reserved{" "}
                  <Var>{activeSlots.incidentCap}</Var>
                </T>
                {activeSlots.incidentBorrowed > 0 ? (
                  <T>
                    {" "}
                    · borrowed <Var>{activeSlots.incidentBorrowed}</Var>
                  </T>
                ) : null}
                {activeSlots.incidentOverflow > 0 ? (
                  <T>
                    {" "}
                    · overflow <Var>{activeSlots.incidentOverflow}</Var>
                  </T>
                ) : null}
              </span>
            ) : null}
          </span>
        }
      >
        {activeSlots.items.length === 0 ? (
          <EmptyNote>
            <T>No thread holds an attention slot.</T>
          </EmptyNote>
        ) : (
          lanes.map(({ lane, title }) => {
            const slots = activeSlots.items.filter((slot) => slot.lane === lane);
            if (slots.length === 0) return null;
            return (
              <div key={lane} data-slot-lane={lane} className="flex flex-col gap-1">
                <p className="text-2xs text-muted-foreground">{title}</p>
                <ul className="flex flex-col gap-1">
                  {slots.map((slot) => (
                    <SlotRow
                      key={slot.id}
                      slot={slot}
                      nowMs={props.nowMs}
                      actions={props.actions}
                    />
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </Section>
      <Section title={gt`Ben handoffs`}>
        {open.length === 0 ? (
          <EmptyNote>
            <T>No open handoffs.</T>
          </EmptyNote>
        ) : (
          <ul className="flex flex-col gap-2">
            {open.map((handoff) => (
              <HandoffRow
                key={handoff.id}
                handoff={handoff}
                nowMs={props.nowMs}
                actions={props.actions}
              />
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

const formatUsd = (value: number) =>
  new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);

function HealthTab(props: { readonly snapshot: OpsStripSnapshot }) {
  const gt = useGT();
  const { customerHealth, vipSignons } = props.snapshot;
  const overBudget =
    customerHealth.dailySpendUsd !== null &&
    customerHealth.dailySpendBudgetUsd !== null &&
    customerHealth.dailySpendUsd > customerHealth.dailySpendBudgetUsd;
  return (
    <>
      <Section title={gt`Customer health`}>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">
            <T>Healthy customers</T>
          </dt>
          <dd className="text-end font-mono tabular-nums">
            {`${customerHealth.healthyCustomers}/${customerHealth.totalCustomers}`}
          </dd>
          <dt className="text-muted-foreground">
            <T>Spend today</T>
          </dt>
          <dd
            data-daily-spend={overBudget ? "over" : "within"}
            className={cn(
              "text-end font-mono tabular-nums",
              overBudget && "text-warning-foreground",
            )}
          >
            {customerHealth.dailySpendUsd === null
              ? gt`Unavailable`
              : customerHealth.dailySpendBudgetUsd === null
                ? formatUsd(customerHealth.dailySpendUsd)
                : `${formatUsd(customerHealth.dailySpendUsd)} / ${formatUsd(customerHealth.dailySpendBudgetUsd)}`}
          </dd>
        </dl>
        {customerHealth.alerts.length === 0 ? (
          <EmptyNote>
            <T>No customer alerts.</T>
          </EmptyNote>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {customerHealth.alerts.map((alert) => (
              <li
                key={alert.id}
                data-health-alert={alert.id}
                className={cn(
                  "flex items-start justify-between gap-2 rounded-md border p-2 text-xs",
                  alert.severity === "critical"
                    ? "border-destructive/32 bg-destructive/4"
                    : "border-warning/32 bg-warning-surface",
                )}
              >
                <span className="min-w-0">
                  <span className="font-medium text-foreground">{alert.customer}</span>{" "}
                  <span className="text-foreground/80">{alert.summary}</span>
                </span>
                <span className="shrink-0 text-2xs text-muted-foreground">
                  <RelativeTime timestamp={alert.at} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={gt`VIP sign-ons`}>
        {vipSignons.length === 0 ? (
          <EmptyNote>
            <T>No VIP onboarding in flight.</T>
          </EmptyNote>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {vipSignons.map((vip) => (
              <li
                key={vip.id}
                data-vip={vip.id}
                className="flex items-start justify-between gap-2 text-xs"
              >
                <span className="min-w-0">
                  <span className="font-medium text-foreground">{vip.customer}</span>{" "}
                  <span className="text-foreground/80">{vip.detail ?? vip.stage}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
                  {vip.needsAttention ? (
                    <Badge variant="warning" size="sm">
                      <T>Needs you</T>
                    </Badge>
                  ) : (
                    <span>{vip.stage}</span>
                  )}
                  <RelativeTime timestamp={vip.at} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

export function OpsCommandDrawerView(props: {
  readonly tab: OpsTab | null;
  readonly snapshot: OpsStripSnapshot | null;
  readonly staleReason: string | null;
  readonly nowMs: number;
  readonly onTabChange: (tab: OpsTab) => void;
  readonly onClose: () => void;
  readonly onAction: (action: OpsAction) => Promise<OpsActionOutcome>;
  readonly onOpenThread: (threadId: string) => void;
}) {
  const gt = useGT();
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [failure, setFailure] = useState<OpsActions["failure"]>(null);
  const actions: OpsActions = {
    pendingKey,
    failure,
    openThread: props.onOpenThread,
    run: async (key, action) => {
      setPendingKey(key);
      setFailure(null);
      const outcome = await props.onAction(action);
      setPendingKey(null);
      if (!outcome.ok) setFailure({ key, message: outcome.message });
      return outcome;
    },
  };
  const { snapshot } = props;
  const tab = props.tab ?? "incidents";
  const counts: Record<OpsTab, number> = {
    incidents: snapshot?.incidents.filter((incident) => incident.status !== "resolved").length ?? 0,
    needsYou: snapshot?.needsYou.length ?? 0,
    handoffs:
      snapshot?.handoffs.filter(
        (handoff) => handoff.status === "open" || handoff.status === "acked",
      ).length ?? 0,
    health:
      (snapshot?.customerHealth.alerts.length ?? 0) +
      (snapshot?.vipSignons.filter((vip) => vip.needsAttention).length ?? 0),
  };
  // The strip is narrow, so a tab shows a short name and is announced by its full one.
  const tabs: Record<OpsTab, { readonly short: string; readonly full: string }> = {
    incidents: { short: gt`Incidents`, full: gt`Incidents & Ledger` },
    needsYou: { short: gt`Needs you`, full: gt`Needs You` },
    handoffs: { short: gt`Handoffs & slots`, full: gt`Handoffs & Slots` },
    health: { short: gt`Health`, full: gt`Customer Health & VIP` },
  };
  return (
    <Sheet
      open={props.tab !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <SheetPopup side="right" data-ops-drawer={tab}>
        <SheetHeader>
          <SheetTitle>
            <T>Operations</T>
          </SheetTitle>
          <SheetDescription>
            {props.staleReason !== null ? (
              <span className="text-warning-foreground">
                <T>
                  Showing the last good snapshot. The newest update failed:{" "}
                  <Var>{props.staleReason}</Var>
                </T>
              </span>
            ) : snapshot !== null && snapshot.degradedSources.length > 0 ? (
              <span className="text-warning-foreground">
                <T>
                  Partial data. No answer from: <Var>{snapshot.degradedSources.join(", ")}</Var>
                </T>
              </span>
            ) : snapshot !== null && snapshot.updatedAt.length > 0 ? (
              <T>
                Updated <RelativeTime timestamp={snapshot.updatedAt} />
              </T>
            ) : null}
          </SheetDescription>
          <div role="tablist" aria-label={gt`Operations sections`} className="flex gap-1">
            {TAB_ORDER.map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={tab === name}
                aria-label={tabs[name].full}
                data-ops-tab={name}
                onClick={() => props.onTabChange(name)}
                className={cn(
                  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  tab === name
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                {tabs[name].short}
                {counts[name] > 0 ? (
                  <span className="font-mono text-2xs tabular-nums">{counts[name]}</span>
                ) : null}
              </button>
            ))}
          </div>
        </SheetHeader>
        <ScrollArea>
          <div
            role="tabpanel"
            aria-label={tabs[tab].full}
            data-slot="sheet-panel"
            className="flex flex-col gap-5 px-6 pb-6"
          >
            {snapshot === null ? (
              <EmptyNote>
                <T>Operations data is not available from this server yet.</T>
              </EmptyNote>
            ) : tab === "incidents" ? (
              <IncidentsTab snapshot={snapshot} nowMs={props.nowMs} actions={actions} />
            ) : tab === "needsYou" ? (
              <NeedsYouTab items={snapshot.needsYou} nowMs={props.nowMs} actions={actions} />
            ) : tab === "handoffs" ? (
              <HandoffsTab snapshot={snapshot} nowMs={props.nowMs} actions={actions} />
            ) : (
              <HealthTab snapshot={snapshot} />
            )}
          </div>
        </ScrollArea>
      </SheetPopup>
    </Sheet>
  );
}
