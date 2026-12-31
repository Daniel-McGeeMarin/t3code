// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Incident Command copy stays in English.
import {
  cleanEmergencyTitle,
  deliveryPhaseLabel,
  deliveryPrLink,
} from "@t3tools/client-runtime/state/factory-board";
import {
  buildIncidentGraphTopology,
  chatThreadRef,
  fixPipelineSteps,
  fixStageLabel,
  formatIncidentTimePt,
  formatModelBadge,
} from "@t3tools/client-runtime/state/incident-command";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  UnifiedIncident,
  UnifiedIncidentChat,
  UnifiedIncidentEdgeKind,
  UnifiedIncidentFix,
} from "@t3tools/contracts/factory";
import { ArrowUpRightIcon, ChevronDownIcon, ZapIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { IncidentPill, plural, ToneDot, toneText } from "./incidentLook";
import { Connectors, useNodeBoxes, type DrawnEdge, type MeasuredEdge } from "./measuredGraph";
import { StageRail } from "./StageRail";

const MAX_CHATS = 5;
const FOLDED_CHATS = 4;
const FOLD_NODE = "fold";
const PLACEHOLDER_NODE = "no-fix";

interface GraphEdge extends MeasuredEdge {
  readonly kind: UnifiedIncidentEdgeKind;
}

const edgeLabel: Record<UnifiedIncidentEdgeKind, string> = {
  absorbed_into: "Folded into",
  repaired_by: "Repaired by",
  audited_by: "Audited by",
};

/** Every folded chat shares one label, centered on its fan. */
function edgeLabels(drawn: readonly DrawnEdge<GraphEdge>[]) {
  const folded = drawn.filter((edge) => edge.kind === "absorbed_into");
  return [
    ...(folded.length
      ? [
          {
            ...folded[0]!,
            y: folded.reduce((total, edge) => total + edge.y, 0) / folded.length,
          },
        ]
      : []),
    ...drawn.filter((edge) => edge.kind !== "absorbed_into" && !edge.dashed),
  ].map((edge) => ({
    key: `${edge.from}>${edge.to}`,
    x: edge.x,
    y: edge.y,
    text: edgeLabel[edge.kind],
  }));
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
  const title = cleanEmergencyTitle(chat.title);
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
              aria-label={ref ? `Open ${role} chat: ${title}` : `${role}: ${title}. No chat yet`}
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
            {title}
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
      {secondary ? null : (
        <StageRail
          label="Remediation stages"
          steps={fixPipelineSteps(fix, incident)}
          className="mt-3.5"
        />
      )}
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
        <Connectors edges={edges} boxes={boxes} labels={edgeLabels} />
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
                  {fixes.length > 0
                    ? "No active fix running"
                    : incident.status === "recovered"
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
