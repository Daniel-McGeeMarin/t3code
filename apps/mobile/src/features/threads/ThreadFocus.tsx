import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  defaultFocusExpansion,
  focusTime,
  supportsFocus,
  type FocusLane,
  type FocusMode,
  type FocusShelf,
} from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { steadyFocusThreadShellsAtom } from "../../state/threads";
import { useSidebarRowThreadKey } from "./useSidebarRowThreadKey";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { appAtomRegistry } from "../../state/atom-registry";
import { focusEnvironment } from "../../state/focus";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { openSettings } from "../settings/settings-navigation";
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
    selected,
    selectedThreadKey: direct ? openThreadKey : ancestor,
    layout: active ? { servers, expanded, allThreads } : undefined,
    select: (value: FocusMode) =>
      void save({ transform: () => ({ threadListFocus: value === "focus" }) }),
    toggle: (lane: FocusLane) =>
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
  if (!focus.available) return null;
  return (
    <View className={compact ? "px-2.5 pt-1 pb-1.5" : "px-4 pt-1.5 pb-2"}>
      <SegmentedControl<FocusMode>
        role="tab"
        size="compact"
        options={[
          { value: "focus", label: gt`Focus` },
          { value: "all", label: gt`All` },
        ]}
        selected={focus.selected}
        onSelect={focus.select}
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
}: {
  item: FocusListItem;
  onToggle: (lane: FocusLane) => void;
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
  const shelf = view.shelves[kind];
  const label = { needs: gt`Needs you`, now: gt`Now`, waiting: gt`Waiting` }[kind];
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
