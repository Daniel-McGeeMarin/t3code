import { useNavigation } from "@react-navigation/native";
import {
  factoryLogFilters,
  factoryLogStatus,
  lineupHistoryStatus,
  type FactoryHistoryStatus,
  type FactoryHistoryTone,
  type FactoryLogFilter,
} from "@t3tools/client-runtime/state/factory-board";
import { focusTime, type FocusLineupHistoryRow } from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SearchRange } from "@t3tools/shared/paletteSearch";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import type { OpenThread } from "../home/HostPressurePill";
import {
  FactorySearchExcerptLine,
  factorySearchExcerptLabel,
  SearchHighlight,
} from "./factory-search-match";
import {
  factoryHistoryLabels as labels,
  factoryHistoryTitle,
  factoryLogDestination,
  factoryLogSearchHint,
  HISTORY_FILTER_THRESHOLD,
  lineupHistoryDestination,
  searchLineupHistory,
  type FactoryHistoryDestination,
  type FactorySearchExcerpt,
} from "./factoryHistory";
import { ThreadShelfButton } from "./thread-list-items";
import type { FactoryReaddResult } from "./useFactoryRoster";
import { useTaskPages } from "./useTaskPages";

type Pane = "screen" | "sidebar";

const toneClassName: Record<FactoryHistoryTone, string> = {
  success: "bg-adaptive-emerald-700-300/15 text-adaptive-emerald-700-300",
  info: "bg-adaptive-blue-600-400/15 text-adaptive-blue-600-400",
  warning: "bg-adaptive-amber-700-300/15 text-adaptive-amber-700-300",
  muted: "bg-subtle-strong text-foreground-muted",
};
const pillClassName =
  "shrink-0 overflow-hidden rounded px-1.5 py-px text-[11px] leading-[15px] font-t3-medium";

/** Opens a row's chat, or its task in Factory when it has none. */
function useOpenDestination(
  onOpenThread: OpenThread,
  /** Set on the Factory screen itself, which shows a task without navigating to itself. */
  onOpenTask?: (nodeId: string) => void,
) {
  const navigation = useNavigation();
  return (destination: FactoryHistoryDestination) => {
    if (destination.kind === "thread") return onOpenThread(destination);
    if (onOpenTask) return onOpenTask(destination.nodeId);
    navigation.navigate("TaskGraph", {
      environmentId: destination.environmentId,
      nodeId: destination.nodeId,
      // The row names the Factory that owns this task, so the graph must not swap servers.
      explicit: true,
    });
  };
}

function StatusPill({ status }: { status: FactoryHistoryStatus }) {
  return (
    <>
      <Text numberOfLines={1} className={cn(pillClassName, toneClassName[status.tone])}>
        {status.label}
      </Text>
      {/* There is no hover on a phone, so how a finished task ended sits beside its pill. */}
      {status.detail ? (
        <Text numberOfLines={1} className="shrink-0 text-xs text-foreground-muted">
          {status.detail}
        </Text>
      ) : null}
    </>
  );
}

function HistoryRow({
  pane,
  title,
  ranges,
  status,
  lane,
  at,
  hint,
  failure,
  onOpen,
  children,
}: {
  pane: Pane;
  title: string;
  /** The parts of the title a search matched. */
  ranges?: ReadonlyArray<SearchRange> | undefined;
  status: FactoryHistoryStatus;
  lane?: string | null | undefined;
  at: string;
  /** A third line: where a search matched when the title does not show it. */
  hint?: FactorySearchExcerpt | undefined;
  /** Why the row's action was refused. */
  failure?: string | undefined;
  onOpen: () => void;
  /** Actions at the trailing edge, each a full touch target. */
  children?: ReactNode;
}) {
  const time = focusTime(at, true);
  return (
    <View className={pane === "sidebar" ? "ps-3 pe-0.5" : "ps-5 pe-2"}>
      <View className="flex-row items-center">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[
            title,
            status.label,
            status.detail,
            lane,
            time,
            hint && factorySearchExcerptLabel(hint),
          ]
            .filter(Boolean)
            .join(", ")}
          className="min-h-[44px] min-w-0 flex-1 justify-center gap-1 py-1.5 active:opacity-60"
          onPress={onOpen}
        >
          <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
            <SearchHighlight
              text={title}
              ranges={ranges}
              className="text-sm font-t3-medium text-foreground"
            />
          </Text>
          <View className="flex-row items-center gap-1.5">
            <StatusPill status={status} />
            {lane ? (
              <Text
                numberOfLines={1}
                className={cn(pillClassName, "border border-border py-0 text-foreground-muted")}
              >
                {lane}
              </Text>
            ) : null}
            {time ? (
              <Text
                numberOfLines={1}
                className="min-w-0 shrink text-xs text-foreground-muted"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {time}
              </Text>
            ) : null}
          </View>
          {hint ? <FactorySearchExcerptLine excerpt={hint} /> : null}
        </Pressable>
        {children}
      </View>
      {failure ? (
        <Text accessibilityLiveRegion="polite" className="pb-2 text-xs text-danger-foreground">
          {failure}
        </Text>
      ) : null}
    </View>
  );
}

function RowAction({
  symbol,
  label,
  busy,
  disabled,
  onPress,
}: {
  symbol: AppSymbolName;
  label: string;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled === true, busy: busy === true }}
      disabled={disabled}
      className={cn(
        "size-[44px] shrink-0 items-center justify-center active:opacity-60",
        disabled && !busy && "opacity-40",
      )}
      onPress={onPress}
    >
      {busy ? (
        <AppActivityIndicator size="small" />
      ) : (
        <SymbolView name={symbol} size={15} tintColorClassName="accent-foreground-muted" />
      )}
    </Pressable>
  );
}

export function ShelfNote({ pane, children }: { pane: Pane; children: ReactNode }) {
  return (
    <Text
      accessibilityRole="text"
      className={cn("py-2 text-xs text-foreground-muted", pane === "sidebar" ? "px-3" : "px-5")}
    >
      {children}
    </Text>
  );
}

export function ShelfSearch({
  pane,
  label,
  value,
  onChangeText,
}: {
  pane: Pane;
  label: string;
  value: string;
  onChangeText: (value: string) => void;
}) {
  return (
    <View className={pane === "sidebar" ? "px-3" : "px-5"}>
      <AppTextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={label}
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
        className="min-h-[44px] rounded-lg border-0 bg-secondary px-3 py-0 text-sm"
      />
    </View>
  );
}

function ShelfLink({ pane, label, onPress }: { pane: Pane; label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      className={cn(
        "min-h-[44px] justify-center active:opacity-60",
        pane === "sidebar" ? "px-3" : "px-5",
      )}
      onPress={onPress}
    >
      <Text className="text-xs text-foreground-muted">{label}</Text>
    </Pressable>
  );
}

interface ShelfProps {
  readonly pane: Pane;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onOpenThread: OpenThread;
}

interface LineupHistoryProps {
  readonly rows: readonly FocusLineupHistoryRow[];
  /** Where a chat lives when its row does not say. */
  readonly fallbackEnvironmentId: EnvironmentId | null;
  /** Resolves once the task is back in the lineup, or the attempt was refused. */
  readonly onReadd: (row: FocusLineupHistoryRow) => Promise<FactoryReaddResult>;
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
  readonly onOpenThread: OpenThread;
}

/** The search over a lineup history, and the one re-add that can be in flight at a time. */
export function useLineupHistory({ rows, onReadd }: Pick<LineupHistoryProps, "rows" | "onReadd">) {
  // Ranking asks how recent a task is, so it reads the clock when a person types and not each minute.
  const [search, setSearch] = useState({ text: "", at: 0 });
  const pending = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ nodeId: string; message: string } | null>(null);
  return {
    text: search.text,
    setText: (text: string) => setSearch({ text, at: Date.now() }),
    shown: searchLineupHistory(rows, search.text, search.at),
    busy,
    failure,
    readd: async (row: FocusLineupHistoryRow) => {
      // A second tap lands before the first one's state has drawn.
      if (pending.current) return;
      pending.current = true;
      setBusy(row.nodeId);
      setFailure(null);
      const result = await onReadd(row);
      pending.current = false;
      setBusy(null);
      if (!result.ok) setFailure({ nodeId: row.nodeId, message: result.message });
    },
  };
}
export type LineupHistoryState = ReturnType<typeof useLineupHistory>;

/** One task that left the lineup, with the way back in. */
export function LineupHistoryEntry({
  entry: { row, ranges, hint },
  history: { busy, failure, readd },
  fallbackEnvironmentId,
  canOperate,
  pane,
  onOpenThread,
  onOpenTask,
  spelledOut = false,
  renderReopen,
}: Omit<LineupHistoryProps, "rows" | "onReadd"> & {
  entry: LineupHistoryState["shown"][number];
  history: LineupHistoryState;
  pane: Pane;
  /** On a page of its own the action is a word. */
  spelledOut?: boolean;
  /** Under a finished task, which only a new turn brings back. */
  renderReopen?: (row: FocusLineupHistoryRow) => ReactNode;
  onOpenTask?: (nodeId: string) => void;
}) {
  const open = useOpenDestination(onOpenThread, onOpenTask);
  const title = factoryHistoryTitle(row);
  const disabled = busy !== null || !canOperate(row.factoryEnvironmentId);
  return (
    <View>
      <HistoryRow
        pane={pane}
        title={title}
        ranges={ranges}
        status={lineupHistoryStatus(row)}
        at={row.lastActivityAt}
        hint={hint}
        failure={failure?.nodeId === row.nodeId ? failure.message : undefined}
        onOpen={() => open(lineupHistoryDestination(row, fallbackEnvironmentId))}
      >
        {row.state === "done" ? null : spelledOut ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${labels.restore} ${title}`}
            className="min-h-[44px] justify-center px-2 active:opacity-60 disabled:opacity-40"
            disabled={disabled}
            onPress={() => void readd(row)}
          >
            <Text className="text-sm font-t3-medium text-primary-text">
              {busy === row.nodeId ? labels.restoring : labels.restore}
            </Text>
          </Pressable>
        ) : (
          <RowAction
            symbol="arrow.uturn.backward"
            label={`${labels.readd}: ${title}`}
            busy={busy === row.nodeId}
            disabled={disabled}
            onPress={() => void readd(row)}
          />
        )}
      </HistoryRow>
      {row.state === "done" && renderReopen ? (
        <View className="px-3 pb-2">{renderReopen(row)}</View>
      ) : null}
    </View>
  );
}

/** Rows a sidebar shelf mounts at once. It sits inside another list, so it cannot recycle its own. */
const SHELF_ROWS = 20;

function LineupHistoryList({
  rows,
  onReadd,
  ...entry
}: LineupHistoryProps & {
  pane: Pane;
}) {
  const { pane } = entry;
  const history = useLineupHistory({ rows, onReadd });
  const { shown, text, setText } = history;
  const [limit, setLimit] = useState(SHELF_ROWS);
  return (
    <>
      {/* A typed search keeps its field when the history shrinks, so it can still be cleared. */}
      {rows.length > HISTORY_FILTER_THRESHOLD || text ? (
        <ShelfSearch
          pane={pane}
          label={labels.searchLineupHistory}
          value={text}
          onChangeText={setText}
        />
      ) : null}
      {rows.length === 0 ? (
        <ShelfNote pane={pane}>{labels.lineupHistoryEmpty}</ShelfNote>
      ) : shown.length === 0 ? (
        <ShelfNote pane={pane}>{labels.noTasksMatch}</ShelfNote>
      ) : null}
      {shown.slice(0, limit).map((found) => (
        <LineupHistoryEntry key={found.row.nodeId} entry={found} history={history} {...entry} />
      ))}
      {shown.length > limit ? (
        <ShelfLink
          pane={pane}
          label={labels.showMore}
          onPress={() => setLimit(limit + SHELF_ROWS)}
        />
      ) : null}
    </>
  );
}

/** Everything that has ever sat in the lineup and left it, most recently active first. */
export function LineupHistoryShelf({
  expanded,
  onToggle,
  ...list
}: ShelfProps & LineupHistoryProps) {
  return (
    <View>
      <ThreadShelfButton
        pane={list.pane}
        label={labels.lineupHistory}
        count={`(${list.rows.length})`}
        expanded={expanded}
        onToggle={onToggle}
      />
      {expanded ? <LineupHistoryList {...list} /> : null}
    </View>
  );
}

/** A log filter: one of the status set (radio), or an independent toggle (checkbox). */
function LogPill({
  role,
  label,
  checked,
  onPress,
}: {
  role: "radio" | "checkbox";
  label: string;
  checked: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={{ checked }}
      className="min-h-[44px] justify-center px-1.5 active:opacity-60"
      onPress={onPress}
    >
      <View className={cn("rounded-full px-3 py-1", checked && "bg-secondary")}>
        <Text
          className={cn(
            "text-xs font-t3-medium",
            checked ? "text-foreground" : "text-foreground-muted",
          )}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

/** Every task that has gone through the Factory, newest first, with search and a status filter. */
export function FactoryLogsShelf({
  environmentId,
  pane,
  expanded,
  onToggle,
  onOpenThread,
}: ShelfProps & { environmentId: EnvironmentId }) {
  const open = useOpenDestination(onOpenThread);
  const [text, setText] = useState("");
  const [q, search] = useState("");
  const [status, setStatus] = useState<FactoryLogFilter>("all");
  const [includeTelemetry, setIncludeTelemetry] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce the log request while typing.
  useEffect(() => {
    const timer = setTimeout(() => search(text.trim()), 200);
    return () => clearTimeout(timer);
  }, [text]);
  // A collapsed shelf asks the server for nothing.
  const page = useTaskPages(
    {
      environmentId,
      status,
      domain: "factory",
      q,
      limit: 20,
      ...(includeTelemetry ? { includeTelemetry: true } : {}),
    },
    expanded ? "" : null,
  );
  const now = useNowMinuteMs();
  return (
    <View>
      <ThreadShelfButton
        pane={pane}
        label={labels.factoryLogs}
        count={expanded && page.total !== undefined ? `(${page.total})` : null}
        expanded={expanded}
        onToggle={onToggle}
      />
      {expanded ? (
        <>
          <ShelfSearch
            pane={pane}
            label={labels.searchFactoryLogs}
            value={text}
            onChangeText={setText}
          />
          <View
            className={cn(
              "flex-row flex-wrap items-center",
              pane === "sidebar" ? "px-1.5" : "px-3.5",
            )}
          >
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={labels.filterFactoryLogs}
              className="flex-row"
            >
              {factoryLogFilters.map((filter) => (
                <LogPill
                  key={filter.status}
                  role="radio"
                  label={filter.label}
                  checked={status === filter.status}
                  onPress={() => setStatus(filter.status)}
                />
              ))}
            </View>
            <LogPill
              role="checkbox"
              label={labels.telemetryGlances}
              checked={includeTelemetry}
              onPress={() => setIncludeTelemetry(!includeTelemetry)}
            />
          </View>
          {page.items.map((node) => {
            const title = factoryHistoryTitle(node);
            const serverMatch = Object.hasOwn(page.matches, node.id)
              ? page.matches[node.id]
              : undefined;
            // Rows stay up while the next query loads, so each explains the query that found it.
            const match = factoryLogSearchHint(node, page.settledQuery, serverMatch, now);
            const destination = factoryLogDestination(node, environmentId, serverMatch);
            const inFactory = () => open({ kind: "task", environmentId, nodeId: node.id });
            return (
              <HistoryRow
                key={node.id}
                pane={pane}
                title={title}
                ranges={match.ranges}
                status={factoryLogStatus(node)}
                lane={node.lane}
                at={node.doneAt ?? node.updatedAt}
                hint={match.hint}
                onOpen={() => open(destination)}
              >
                {destination.kind === "thread" ? (
                  <RowAction
                    symbol="arrow.triangle.branch"
                    label={`${labels.openInFactory}: ${title}`}
                    onPress={inFactory}
                  />
                ) : null}
              </HistoryRow>
            );
          })}
          {page.loading ? (
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className={cn(
                "my-3 h-3 w-3/5 rounded bg-secondary",
                pane === "sidebar" ? "mx-3" : "mx-5",
              )}
            />
          ) : null}
          {page.items.length === 0 && !page.loading && !page.error ? (
            <ShelfNote pane={pane}>{labels.noTasksMatch}</ShelfNote>
          ) : null}
          {page.error ? (
            <ShelfLink pane={pane} label={labels.retry} onPress={page.retry} />
          ) : page.more ? (
            <ShelfLink pane={pane} label={labels.showMore} onPress={page.more} />
          ) : null}
        </>
      ) : null}
    </View>
  );
}
