import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  defaultFocusExpansion,
  focusTime,
  focusCountdown,
  supportsFocus,
  type FocusLane,
  type FocusMode,
  type FocusShelf,
  type FocusRow,
  type CustomerWatchItem,
} from "@t3tools/client-runtime/state/focus";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { OpenThread } from "../home/HostPressurePill";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { steadyFocusThreadShellsAtom } from "../../state/threads";
import { useSidebarRowThreadKey } from "./useSidebarRowThreadKey";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { appAtomRegistry } from "../../state/atom-registry";
import { useNowMinuteMs } from "../../lib/clock";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { openSettings } from "../settings/settings-navigation";
import { TaskMarkdown } from "./TaskMarkdown";
import { ThreadShelfButton } from "./thread-list-v2-items";
import type { FocusListItem } from "./threadListV2";

const noThreads = Atom.make<readonly never[]>([]);
export function useThreadFocus(
  searchQuery: string,
  openThreadKey: string | null,
  environmentId: EnvironmentId | null,
) {
  const servers = useAtomValue(focusEnvironment.servers);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const preferred = useAtomValue(defaultGraphEnvironmentAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const [expanded, setExpanded] = useState(defaultFocusExpansion);
  const available = supportsFocus(servers, environmentId) && searchQuery.trim() === "";
  const selected =
    AsyncResult.isSuccess(preferences) && preferences.value.threadListFocus === false
      ? "all"
      : "focus";
  const active = available && selected === "focus";
  useAtomMount(active ? focusEnvironment.mountRows : focusEnvironment.inactive);
  const allThreads = useAtomValue(active ? steadyFocusThreadShellsAtom : noThreads);
  const ancestor = useSidebarRowThreadKey(openThreadKey);
  const direct =
    active &&
    openThreadKey &&
    servers.some((server) =>
      server.board?.needsYou.some((item) => scopedThreadKey(item) === openThreadKey),
    );
  return {
    available,
    environmentId: environmentId ?? preferred,
    explicit: environmentId !== null,
    selected,
    selectedThreadKey: direct ? openThreadKey : ancestor,
    layout: active ? { servers, expanded, allThreads } : undefined,
    select: (value: FocusMode) =>
      void save({ transform: () => ({ threadListFocus: value === "focus" }) }),
    toggle: (lane: FocusLane | "extraBlocked") =>
      setExpanded((previous) => ({ ...previous, [lane]: !previous[lane] })),
  } as const;
}

export function ThreadFocusSwitch({
  focus,
  compact,
}: {
  focus: ReturnType<typeof useThreadFocus>;
  compact?: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  if (!focus.available) return null;
  return (
    <View className={compact ? "px-2.5 pt-1 pb-1.5" : "px-4 pt-1.5 pb-2"}>
      <SegmentedControl<FocusMode | "graph">
        role="tab"
        size="compact"
        options={[
          { value: "focus", label: gt`Focus` },
          { value: "all", label: gt`All` },
          { value: "graph", label: gt`Graph` },
        ]}
        selected={focus.selected}
        onSelect={(v) => {
          if (v !== "graph") focus.select(v);
          else if (focus.environmentId)
            navigation.navigate("TaskGraph", {
              environmentId: focus.environmentId,
              explicit: focus.explicit,
            });
        }}
      />
    </View>
  );
}

function useShelfStatus() {
  const gt = useGT();
  return (shelf: FocusShelf) => {
    switch (shelf.status) {
      case "loading":
      case "unauthorized":
        return null;
      case "partial":
        return gt`Partial`;
      case "offline":
        return gt`Offline`;
      case "stale":
        return shelf.asOf ? gt`as of ${{ time: focusTime(shelf.asOf) }}` : gt`Offline`;
      case "live":
        return shelf.over
          ? gt`${{ count: shelf.rows.length }} · ${{ over: shelf.over }} over`
          : shelf.rows.length;
    }
  };
}

export function ThreadFocusShelf({
  item,
  onToggle,
  pane,
  ...actions
}: MobileActions & {
  item: FocusListItem;
  onToggle: (lane: FocusLane | "extraBlocked") => void;
  pane: "screen" | "sidebar";
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const status = useShelfStatus();
  const { kind, view, expanded } = item;
  if (kind === "empty")
    return (
      <Text className="px-4 py-5 text-center text-sm text-foreground-muted">{gt`Nothing needs you`}</Text>
    );
  if (kind === "actions")
    return (
      <View className="flex-row gap-2 px-3">
        {view.signIn.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            className="px-2 py-3"
            onPress={() => {
              if (hasCloudPublicConfig()) navigation.navigate("SettingsAuth");
              else openSettings(navigation, "SettingsEnvironments");
            }}
          >
            <Text className="text-sm font-t3-medium text-foreground">{gt`Sign in`}</Text>
          </Pressable>
        ) : null}
        {view.retry.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            className="px-2 py-3"
            onPress={() => {
              for (const id of view.retry) appAtomRegistry.refresh(focusEnvironment.board(id));
            }}
          >
            <Text className="text-sm font-t3-medium text-foreground">{gt`Retry`}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  if (kind === "watch") return <MobileWatch items={view.watch} actions={actions} />;
  if (kind === "brief")
    return item.brief ? <MobileBrief key={item.key} row={item.brief} actions={actions} /> : null;
  if (kind === "extraBlocked")
    return (
      <Pressable
        accessibilityRole="button"
        className="px-4 py-2"
        onPress={() => onToggle("extraBlocked")}
      >
        <Text className="text-foreground-muted text-xs">
          {expanded.extraBlocked
            ? gt`Show fewer requests`
            : gt`Show ${{ count: view.extraBlocked.length }} more requests`}
        </Text>
      </Pressable>
    );
  const shelf = view.shelves[kind];
  const label = {
    blocked: gt`Blocked`,
    now: gt`Now`,
    review: gt`Ready for review`,
    working: gt`Working`,
  }[kind];
  return (
    <>
      <ThreadShelfButton
        pane={pane}
        label={label}
        count={status(shelf)}
        warning={shelf.status === "live" && shelf.over > 0}
        expanded={expanded[kind]}
        onToggle={() => onToggle(kind)}
      />
      {shelf.status === "loading" ? (
        <View className="mx-4 my-3 h-3 w-3/5 rounded bg-secondary" />
      ) : null}
    </>
  );
}

interface MobileActions {
  onOpen: OpenThread;
  onSettle: (thread: EnvironmentThreadShell) => Promise<boolean>;
  onSnooze: (thread: EnvironmentThreadShell, until: string) => void;
  canOperate: (id: EnvironmentId) => boolean;
}

function MobileWatch({
  items,
  actions,
}: {
  items: readonly CustomerWatchItem[];
  actions: MobileActions;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const preferred = useAtomValue(defaultGraphEnvironmentAtom);
  const now = new Date(useNowMinuteMs()).toISOString();
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const open = async (item: CustomerWatchItem) => {
    const { incident, thread, stale, tone } = item;
    const environmentId =
      preferred && item.replicas.includes(preferred) ? preferred : item.environmentId;
    const nodeId = incident.hotpatch?.wave2TodoId;
    if (tone === "green" && nodeId) {
      navigation.navigate("TaskGraph", { environmentId, nodeId });
      return;
    }
    if (tone !== "green" && thread) return actions.onOpen(thread);
    if (tone === "green" || stale || !actions.canOperate(environmentId)) {
      setDetails(details === incident.generation ? null : incident.generation);
      return;
    }
    if (busy) return;
    setBusy(true);
    setFailure(null);
    const result = await command({
      environmentId,
      input: {
        environmentId,
        action: "incident_chat",
        generation: incident.generation,
        evidenceRev: incident.evidenceRev,
      },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value.threadId)
      actions.onOpen({ environmentId, threadId: result.value.threadId });
    else setFailure(incident.generation);
  };
  return (
    <View className="mx-3 mb-2 gap-0.5 border-b border-border pb-2">
      {items.some((i) => i.tone !== "green") ? (
        <Text className="px-1 py-2 text-sm font-t3-medium text-foreground">{gt`Customer Watch`}</Text>
      ) : null}
      {items.map((item) => {
        const { incident, tone, stale } = item;
        const customer = incident.customerName ?? incident.title;
        const expiry = focusCountdown(incident.hotpatch?.expiresAt ?? null, now, m);
        return (
          <Pressable
            accessibilityRole="button"
            key={incident.generation}
            className="rounded-lg px-1 py-1.5 active:bg-secondary"
            onPress={() => void open(item)}
          >
            {tone === "green" ? (
              <Text className="text-xs text-adaptive-emerald-700-300" numberOfLines={2}>
                {expiry && !expiry.late
                  ? gt`${{ customer }} · Hotpatch active (expires ${{ duration: expiry.text }})`
                  : gt`${{ customer }} · Hotpatch active`}
              </Text>
            ) : (
              <>
                <Text className="text-sm font-t3-medium text-foreground" numberOfLines={2}>
                  {incident.title}
                </Text>
                <View className="flex-row items-center">
                  <ConnectionStatusDot
                    state={tone === "red" ? "error" : "connecting"}
                    size={6}
                    pulse={tone === "amber"}
                  />
                  <Text
                    className={
                      tone === "red"
                        ? "text-xs text-danger-foreground"
                        : "text-xs text-warning-foreground"
                    }
                  >
                    {tone === "red" ? gt`Needs you` : gt`Diagnosing`}
                    {stale ? gt` · Last known` : null}
                  </Text>
                </View>
              </>
            )}
            {details === incident.generation ? (
              <TaskMarkdown
                text={incident.hotpatch?.summary || incident.impact || incident.whatBroke}
              />
            ) : null}
            {failure === incident.generation ? (
              <Text className="text-xs text-danger-foreground">{gt`Couldn’t open incident chat`}</Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
function MobileBrief({ row, actions }: { row: FocusRow; actions: MobileActions }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { overview, thread } = row;
  const safe = overview?.safeToClose ?? null;
  const readOnly = row.receded || !actions.canOperate(thread.environmentId);
  return (
    <View className="mx-3 mb-2 rounded-xl bg-secondary/60 px-3">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        className="flex-row flex-wrap items-center justify-between gap-1 py-2.5"
        onPress={() => setExpanded(!expanded)}
      >
        <Text className="text-sm font-t3-medium text-foreground">{gt`Overview`}</Text>
        {safe === null ? null : (
          <Text
            className={
              safe ? "text-xs text-adaptive-emerald-700-300" : "text-xs text-warning-foreground"
            }
          >
            {safe ? gt`Safe to close` : gt`Check risk`}
          </Text>
        )}
      </Pressable>
      {expanded ? (
        <View className="gap-3 border-t border-border pt-3 pb-2">
          {[
            [gt`Goal`, overview?.goal ?? thread.title],
            [gt`What changed`, overview?.whatChanged],
            [gt`Verified`, overview?.verifiedStatus],
            [gt`Sharpest risk`, overview?.sharpestRisk],
          ].map(([label, body]) => (
            <View key={label} className="gap-1">
              <Text className="text-xs font-t3-medium text-foreground-muted">{label}</Text>
              <TaskMarkdown text={body || gt`Not reported`} />
            </View>
          ))}
          <View className="flex-row flex-wrap justify-between gap-1">
            {!readOnly ? (
              <Pressable
                accessibilityRole="button"
                className="grow items-center rounded-lg bg-card/60 p-2.5"
                onPress={() => void actions.onSettle(thread)}
              >
                <Text className="text-sm font-t3-medium text-foreground">{gt`Approve & settle`}</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              className="grow items-center p-2.5"
              onPress={() =>
                actions.onOpen({ environmentId: thread.environmentId, threadId: thread.id })
              }
            >
              <Text className="text-sm text-foreground">{gt`Open chat`}</Text>
            </Pressable>
            {!readOnly ? (
              <Pressable
                accessibilityRole="button"
                className="grow items-center p-2.5"
                accessibilityLabel={gt`Snooze for one hour`}
                onPress={() =>
                  actions.onSnooze(thread, new Date(Date.now() + 3600000).toISOString())
                }
              >
                <Text className="text-sm text-foreground">{gt`Snooze`}</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}
