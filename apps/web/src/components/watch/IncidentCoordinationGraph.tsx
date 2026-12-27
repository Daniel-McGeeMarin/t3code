// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Incident Command copy stays in English.
import { deliveryPhaseLabel, deliveryPrLink } from "@t3tools/client-runtime/state/factory-board";
import {
  buildIncidentGraphTopology,
  chatThreadRef,
  fixPipelineSteps,
  fixStageLabel,
  formatIncidentTimePt,
  formatModelBadge,
  type FixPipelineStep,
} from "@t3tools/client-runtime/state/incident-command";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  UnifiedIncident,
  UnifiedIncidentChat,
  UnifiedIncidentEdgeKind,
  UnifiedIncidentFix,
} from "@t3tools/contracts/factory";
import { ArrowUpRightIcon, CheckIcon, ChevronDownIcon, XIcon, ZapIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { IncidentPill, plural, ToneDot, toneText } from "./incidentLook";

const MAX_CHATS = 5;
const FOLDED_CHATS = 4;
const FOLD_NODE = "fold";
const PLACEHOLDER_NODE = "no-fix";

interface GraphEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: UnifiedIncidentEdgeKind;
  readonly live?: boolean;
  readonly dashed?: boolean;
  /** Drawn when the columns stack. Only neighbors are, or a line would run behind a node. */
  readonly stacked: boolean;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
type Boxes = Readonly<Record<string, Box>>;

const edgeLabel: Record<UnifiedIncidentEdgeKind, string> = {
  absorbed_into: "Folded into",
  repaired_by: "Repaired by",
  audited_by: "Audited by",
};

const sameBoxes = (a: Boxes, b: Boxes) => {
  const ids = Object.keys(b);
  return (
    ids.length === Object.keys(a).length &&
    ids.every((id) => {
      const [before, after] = [a[id], b[id]!];
      return (
        before?.x === after.x &&
        before.y === after.y &&
        before.width === after.width &&
        before.height === after.height
      );
    })
  );
};

/** Node text wraps with the column and the font, so edges follow measured nodes. */
function useNodeBoxes(nodeKey: string) {
  const canvas = useRef<HTMLDivElement>(null);
  const [boxes, setBoxes] = useState<Boxes>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Node positions exist only in the browser's layout.
  useLayoutEffect(() => {
    const root = canvas.current;
    if (!root) return;
    const listed = new Set(nodeKey.split("\n"));
    const nodes = [...root.querySelectorAll<HTMLElement>("[data-graph-node]")].filter((node) =>
      listed.has(node.dataset.graphNode ?? ""),
    );
    return observeResize([root, ...nodes], () => {
      const next: Record<string, Box> = {};
      for (const node of nodes)
        next[node.dataset.graphNode!] = {
          x: node.offsetLeft,
          y: node.offsetTop,
          width: node.offsetWidth,
          height: node.offsetHeight,
        };
      setBoxes((current) => (sameBoxes(current, next) ? current : next));
    });
  }, [nodeKey]);
  return { canvas, boxes };
}

function edgeGeometry(edge: GraphEdge, boxes: Boxes) {
  const from = boxes[edge.from];
  const to = boxes[edge.to];
  if (!from || !to) return null;
  if (to.x >= from.x + from.width) {
    const [x1, y1] = [from.x + from.width, from.y + from.height / 2];
    const [x2, y2] = [to.x - 3, to.y + to.height / 2];
    const bend = (x2 - x1) / 2;
    return {
      line: `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`,
      head: `M${x2 - 6} ${y2 - 4}L${x2} ${y2}L${x2 - 6} ${y2 + 4}`,
      x: (x1 + x2) / 2,
      y: (y1 + y2) / 2,
    };
  }
  if (!edge.stacked) return null;
  const [x1, y1] = [from.x + from.width / 2, from.y + from.height];
  const [x2, y2] = [to.x + to.width / 2, to.y - 3];
  const bend = (y2 - y1) / 2;
  return {
    line: `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`,
    head: `M${x2 - 4} ${y2 - 6}L${x2} ${y2}L${x2 + 4} ${y2 - 6}`,
    x: (x1 + x2) / 2,
    y: (y1 + y2) / 2,
  };
}

function Connectors({ edges, boxes }: { edges: readonly GraphEdge[]; boxes: Boxes }) {
  const drawn = edges.flatMap((edge) => {
    const geometry = edgeGeometry(edge, boxes);
    return geometry ? [{ ...edge, ...geometry }] : [];
  });
  // Every folded chat shares one label, centered on its fan.
  const folded = drawn.filter((edge) => edge.kind === "absorbed_into");
  const labels = [
    ...(folded.length
      ? [
          {
            ...folded[0]!,
            y: folded.reduce((total, edge) => total + edge.y, 0) / folded.length,
          },
        ]
      : []),
    ...drawn.filter((edge) => edge.kind !== "absorbed_into" && !edge.dashed),
  ];
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      <svg className="absolute inset-0 size-full overflow-visible" fill="none">
        {drawn.map((edge) => (
          <g
            key={`${edge.from}>${edge.to}`}
            data-graph-edge={edge.kind}
            className={edge.live ? "stroke-(--incident-live)" : "stroke-muted-foreground/60"}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={edge.line} strokeDasharray={edge.dashed ? "4 5" : undefined} />
            <path d={edge.head} />
          </g>
        ))}
      </svg>
      {labels.map((edge) => (
        <span
          key={`${edge.from}>${edge.to}`}
          className="absolute -translate-1/2 bg-(--incident-ground) px-1 text-2xs/4 whitespace-nowrap text-secondary-label"
          style={{ left: edge.x, top: edge.y }}
        >
          {edgeLabel[edge.kind]}
        </span>
      ))}
    </div>
  );
}

interface NodeActions {
  readonly environmentId: EnvironmentId;
  readonly nowMs: number;
  readonly onOpenChat: (ref: ScopedThreadRef) => void;
}

function ChatNode({
  id,
  chat,
  role,
  aside,
  anchor = false,
  compact = false,
  environmentId,
  nowMs,
  onOpenChat,
  children,
}: NodeActions & {
  id: string;
  chat: UnifiedIncidentChat;
  role: string;
  aside?: ReactNode;
  /** The commander: every other node hangs off it. */
  anchor?: boolean;
  compact?: boolean;
  children?: ReactNode;
}) {
  const ref = chatThreadRef(chat, environmentId);
  const model = formatModelBadge(chat.model);
  const live = chat.active;
  return (
    <article
      data-graph-node={id}
      data-active={live}
      className={cn(
        "relative min-w-0 rounded-lg border bg-(--incident-panel) transition-colors duration-150",
        compact ? "px-3 py-2" : "px-4 py-3.5",
        anchor ? "border-(--incident-live)/60" : "border-(--incident-line)",
        ref && "hover:border-foreground/30 hover:bg-(--incident-well)",
      )}
    >
      {compact ? null : (
        <div className="mb-2 flex min-w-0 items-center gap-1.5 text-xs">
          <ToneDot tone={live ? "live" : "neutral"} />
          <span className="font-medium">{role}</span>
          <span className="text-secondary-label">{live ? "Live" : "Idle"}</span>
          <span className="ms-auto text-end text-secondary-label">{aside}</span>
        </div>
      )}
      <div className="flex min-w-0 items-start gap-2">
        {compact ? <ToneDot tone={live ? "live" : "neutral"} className="mt-1.5" /> : null}
        <SharedTooltipTrigger
          label="No chat linked yet"
          disabled={ref !== null}
          render={
            <button
              type="button"
              aria-label={
                ref ? `Open ${role} chat: ${chat.title}` : `${role}: ${chat.title}. No chat yet`
              }
              aria-disabled={ref ? undefined : true}
              className={cn(
                "min-w-0 flex-1 text-start outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
                compact ? "text-xs/4" : "text-sm/5 font-medium",
                ref ? "cursor-pointer" : "cursor-default",
              )}
              onClick={() => {
                if (ref) onOpenChat(ref);
              }}
            />
          }
        >
          <span
            dir="auto"
            className={cn("wrap-anywhere", compact ? "line-clamp-1" : "line-clamp-2")}
          >
            {chat.title}
          </span>
        </SharedTooltipTrigger>
        {ref ? (
          <ArrowUpRightIcon
            aria-hidden
            className={cn("shrink-0 text-muted-foreground", compact ? "size-3.5" : "mt-0.5 size-4")}
          />
        ) : null}
      </div>
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-2xs/4 text-secondary-label",
          compact ? "mt-0.5 ps-3.5" : "mt-2",
        )}
      >
        {model ? (
          compact ? (
            <span>{model}</span>
          ) : (
            <IncidentPill data-model-badge="">{model}</IncidentPill>
          )
        ) : null}
        {chat.startedAt ? (
          <time dateTime={chat.startedAt} className="font-mono tabular-nums">
            {formatIncidentTimePt(chat.startedAt, nowMs)}
          </time>
        ) : null}
        {ref ? null : <span>No chat linked yet</span>}
      </div>
      {children}
    </article>
  );
}

function StepMark({ state }: { state: FixPipelineStep["state"] }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative z-1 flex size-4 items-center justify-center rounded-full border",
        state === "completed"
          ? "border-(--incident-live) bg-(--incident-live) text-(--incident-panel)"
          : state === "active"
            ? "border-(--incident-live) bg-(--incident-panel)"
            : state === "blocked"
              ? "border-status-critical bg-(--incident-panel) text-status-critical"
              : "border-muted-foreground/50 bg-(--incident-panel)",
      )}
    >
      {state === "completed" ? (
        <CheckIcon className="size-2.5" strokeWidth={3} />
      ) : state === "blocked" ? (
        <XIcon className="size-2.5" strokeWidth={3} />
      ) : state === "active" ? (
        <span className="size-1.5 rounded-full bg-(--incident-live)" />
      ) : null}
    </span>
  );
}

function FixStageRail({ steps }: { steps: readonly FixPipelineStep[] }) {
  return (
    <ol aria-label="Remediation stages" className="mt-3.5 grid grid-cols-5">
      {steps.map((step, index) => {
        const { key, label, state } = step;
        return (
          <li
            key={key}
            data-fix-step={key}
            data-step-state={state}
            aria-current={state === "active" ? "step" : undefined}
            className="relative flex min-w-0 flex-col items-center gap-1.5"
          >
            {index > 0 ? (
              <span
                aria-hidden
                className={cn(
                  "absolute end-1/2 top-[7px] h-0.5 w-full",
                  steps[index - 1]!.state === "completed" && state !== "pending"
                    ? "bg-(--incident-live)"
                    : "bg-(--incident-line)",
                )}
              />
            ) : null}
            <StepMark state={state} />
            <span
              className={cn(
                "max-w-full truncate text-3xs/4",
                state === "blocked"
                  ? toneText.critical
                  : state === "active"
                    ? "font-semibold text-foreground"
                    : "text-secondary-label",
              )}
            >
              {label}
            </span>
            <span className="sr-only">{state}</span>
          </li>
        );
      })}
    </ol>
  );
}

const reviewLabel: Partial<Record<UnifiedIncidentFix["review"], string>> = {
  post_hoc: "Post-hoc audit",
  approved: "Approved",
  blocking: "In review",
};

function FixBody({
  fix,
  incident,
  secondary = false,
}: {
  fix: UnifiedIncidentFix;
  incident: UnifiedIncident;
  secondary?: boolean;
}) {
  const pr = deliveryPrLink(fix);
  const review = reviewLabel[fix.review];
  const paused = fix.delivery?.phase === "release_paused";
  const reason = paused ? fix.delivery?.releasePauseReason : undefined;
  return (
    <>
      {fix.repo || fix.sev1FastPath || review ? (
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5">
          {fix.sev1FastPath ? (
            <IncidentPill tone="live">
              <ZapIcon aria-hidden className="size-3" />
              SEV1 Fast-Path
            </IncidentPill>
          ) : null}
          {review ? <IncidentPill>{review}</IncidentPill> : null}
          {fix.repo ? (
            <span className="min-w-0 truncate font-mono text-2xs text-secondary-label" dir="ltr">
              {fix.repo}
            </span>
          ) : null}
        </div>
      ) : null}
      {secondary ? null : <FixStageRail steps={fixPipelineSteps(fix, incident)} />}
      {pr || fix.delivery ? (
        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2 text-xs">
          {pr ? (
            <a
              href={pr.url}
              target="_blank"
              rel="noopener noreferrer"
              className="relative z-1 inline-flex h-6 items-center gap-1.5 rounded-sm border border-(--incident-line) bg-(--incident-well) px-2 font-medium tabular-nums outline-none hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <PullRequestGlyph.pullRequest aria-hidden className="size-3.5" />
              {pr.number === null ? "View pull request" : `PR #${pr.number}`}
            </a>
          ) : null}
          {fix.delivery ? (
            <span className={paused ? toneText.attention : "text-secondary-label"}>
              {deliveryPhaseLabel[fix.delivery.phase]}
            </span>
          ) : null}
          {reason ? <span className="wrap-anywhere text-secondary-label">{reason}</span> : null}
        </div>
      ) : null}
    </>
  );
}

const chatKey = (chat: UnifiedIncidentChat) =>
  `chat:${chat.taskId}:${chat.turnId ?? chat.threadId ?? ""}`;

/**
 * Who is working the incident: chats folded into one commander, and the fix it raised.
 * Three columns when they fit, one stack when they do not.
 */
export function IncidentCoordinationGraph({
  incident,
  ...actions
}: NodeActions & { incident: UnifiedIncident }) {
  const [expanded, setExpanded] = useState(false);
  const { commander, supporting, activeFix, secondaryFixes, commanderIsActiveFix } =
    buildIncidentGraphTopology(incident);
  const chats = [...supporting].sort((a, b) => Number(b.active) - Number(a.active));
  const folds = chats.length > MAX_CHATS;
  const shown = folds && !expanded ? chats.slice(0, FOLDED_CHATS) : chats;

  // Fixes in reading order. The commander's own fix is drawn inside the commander.
  const fixes = [...(activeFix ? [activeFix] : []), ...secondaryFixes].map((fix) => ({
    fix,
    primary: fix === activeFix,
    node: fix === activeFix && commanderIsActiveFix ? null : `fix:${fix.taskId}`,
  }));
  const hasRight = !activeFix || fixes.some(({ fix, node }) => node || fix.audit);
  const last = folds ? FOLD_NODE : shown.length ? chatKey(shown.at(-1)!) : null;

  const edges: GraphEdge[] = [
    ...shown.map((chat): GraphEdge => {
      const from = chatKey(chat);
      return { from, to: "commander", kind: "absorbed_into", stacked: from === last };
    }),
    ...(folds
      ? [
          {
            from: FOLD_NODE,
            to: "commander",
            kind: "absorbed_into",
            dashed: true,
            stacked: true,
          } as const,
        ]
      : []),
    ...(activeFix
      ? []
      : [
          {
            from: "commander",
            to: PLACEHOLDER_NODE,
            kind: "repaired_by",
            dashed: true,
            stacked: true,
          } as const,
        ]),
  ];
  const rightNodes: string[] = activeFix ? [] : [PLACEHOLDER_NODE];
  for (const { fix, node } of fixes) {
    if (node) {
      edges.push({
        from: "commander",
        to: node,
        kind: "repaired_by",
        live: fix.active && fix.stage !== "blocked",
        stacked: rightNodes.length === 0,
      });
      rightNodes.push(node);
    }
    if (fix.audit) {
      const audit = `audit:${fix.taskId}`;
      edges.push({
        from: node ?? "commander",
        to: audit,
        kind: "audited_by",
        live: fix.audit.active,
        stacked: node !== null || rightNodes.length === 0,
      });
      rightNodes.push(audit);
    }
  }
  const nodeKey = [
    ...shown.map(chatKey),
    ...(folds ? [FOLD_NODE] : []),
    "commander",
    ...rightNodes,
  ].join("\n");
  const { canvas, boxes } = useNodeBoxes(nodeKey);

  const summary = [
    chats.length ? `${plural(chats.length, "chat")} folded into one commander` : "One commander",
    fixes.length ? plural(fixes.length, "fix", "fixes") : "no fix yet",
  ].join(", ");

  return (
    <section aria-label="Agent and fix coordination" className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h3 className="text-sm font-semibold">Who is on it</h3>
        <p className="text-xs text-secondary-label">{summary}</p>
      </div>
      <div ref={canvas} data-incident-graph="" className="relative">
        <Connectors edges={edges} boxes={boxes} />
        <div
          className={cn(
            "grid gap-y-10 @5xl/incident:gap-x-22",
            expanded ? "items-start" : "items-center",
            chats.length && hasRight && commanderIsActiveFix
              ? "@5xl/incident:grid-cols-[minmax(0,0.8fr)_minmax(0,1.3fr)_minmax(0,0.85fr)]"
              : chats.length && hasRight
                ? "@5xl/incident:grid-cols-[minmax(0,0.85fr)_minmax(0,0.9fr)_minmax(0,1.3fr)]"
                : chats.length
                  ? "@5xl/incident:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]"
                  : hasRight
                    ? "@5xl/incident:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]"
                    : "max-w-2xl",
          )}
        >
          {chats.length ? (
            <ul aria-label="Folded chats" className="min-w-0 space-y-2">
              {shown.map((chat) => (
                <li key={chatKey(chat)}>
                  <ChatNode {...actions} id={chatKey(chat)} chat={chat} role="folded" compact />
                </li>
              ))}
              {folds ? (
                <li>
                  <button
                    type="button"
                    data-graph-node={FOLD_NODE}
                    aria-expanded={expanded}
                    className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-muted-foreground/40 px-3 py-2 text-start text-xs text-secondary-label outline-none hover:bg-foreground/4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    onClick={() => setExpanded(!expanded)}
                  >
                    {expanded
                      ? "Show fewer chats"
                      : `+${chats.length - FOLDED_CHATS} more folded chats`}
                    <ChevronDownIcon
                      aria-hidden
                      className={cn("ms-auto size-3.5 shrink-0", expanded && "rotate-180")}
                    />
                  </button>
                </li>
              ) : null}
            </ul>
          ) : null}
          <ChatNode
            {...actions}
            id="commander"
            chat={commander}
            role="Incident commander"
            anchor
            aside={
              commanderIsActiveFix && activeFix
                ? `Own fix: ${fixStageLabel(activeFix.stage)}`
                : null
            }
          >
            {commanderIsActiveFix && activeFix ? (
              <FixBody fix={activeFix} incident={incident} />
            ) : null}
          </ChatNode>
          {hasRight ? (
            <div className="flex min-w-0 flex-col gap-10">
              {activeFix ? null : (
                <p
                  data-graph-node={PLACEHOLDER_NODE}
                  className="rounded-lg border border-dashed border-muted-foreground/40 px-4 py-6 text-center text-xs text-secondary-label"
                >
                  {incident.status === "recovered"
                    ? "No fix task was spawned"
                    : "No fix task spawned yet"}
                </p>
              )}
              {fixes.flatMap(({ fix, node, primary }) => [
                node ? (
                  <ChatNode
                    key={node}
                    {...actions}
                    id={node}
                    chat={fix}
                    role={primary ? "Active fix" : "Other fix"}
                    aside={fixStageLabel(fix.stage)}
                  >
                    <FixBody fix={fix} incident={incident} secondary={!primary} />
                  </ChatNode>
                ) : null,
                fix.audit ? (
                  <ChatNode
                    key={`audit:${fix.taskId}`}
                    {...actions}
                    id={`audit:${fix.taskId}`}
                    chat={fix.audit}
                    role="Post-hoc audit"
                  />
                ) : null,
              ])}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
