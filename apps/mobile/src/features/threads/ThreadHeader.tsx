// oxlint-disable t3code/no-untranslated-copy -- Factory regeneration uses shared English fork copy.
import { useState } from "react";
import { Pressable, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { FactoryTaskSheet, TurnProgress } from "./FactoryTurns";
import { EmergencyRolePill } from "./IncidentParts";
import { incidentRun, runLabel, type LocatedRun } from "./factoryRun";
import { useEmergencyThreadDisplay } from "./useEmergencyThreadTitle";
import { useFactoryRun } from "./useFactoryRun";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  addToRoster,
  factoryRegeneration,
  findTaskLink,
  focusPriority,
  isFactoryThread,
  settlementTask,
  taskPriorityTag,
  taskRosterKey,
  threadRosterKey,
} from "@t3tools/client-runtime/state/focus";
import {
  cleanEmergencyTitle,
  findIncidentForTaskOrThread,
} from "@t3tools/client-runtime/state/factory-board";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { taskDomain, type FactoryGraphResponse } from "@t3tools/contracts/factory";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { focusEnvironment } from "../../state/focus";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { useNowAfter } from "../../lib/clock";
import { useThreadListActions } from "../home/useThreadListActions";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { useThreadListNow } from "./use-thread-list-now";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type {
  AppBarAction,
  AppBarMenu,
  AppBarMenuItem,
  AppBarProps,
} from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { useQuietThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { warmFactoryTask } from "../../state/threadPrefetch";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useFactoryRoster } from "./useFactoryRoster";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

const noGraph = Atom.make(AsyncResult.initial<FactoryGraphResponse, never>(false)).pipe(
  Atom.withLabel("mobile-thread-header-graph:empty"),
);

function countOpenChildren(graph: FactoryGraphResponse | null, parentId: string) {
  if (!graph) return 0;
  const open = new Set<string>();
  for (const task of [...graph.nodes, ...graph.completedNodes])
    if (task.parentId === parentId && task.status !== "done") open.add(task.id);
  return open.size;
}

/** Names the agent a chat belongs to first, so a narrow bar cuts the rest. */
const withRole = (roleLabel: string | undefined, subtitle: string | null | undefined) =>
  [roleLabel, subtitle].filter(Boolean).join(" · ");

export function ThreadHeader(props: {
  readonly thread?: EnvironmentThreadShell;
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  /** The subtitle says how the connection or sync stands, which Factory progress must not cover. */
  readonly subtitleIsStatus?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly activityMenu?: AppBarMenu | null;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const thread = !denied && serverConfig ? props.thread : undefined;
  const triage = useThreadListActions();
  const [customFor, setCustomFor] = useState<string | null>(null);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, now);
  const snoozeKey = thread && menu?.snooze ? `${environmentId}:${thread.id}` : null;
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);
  const titleMenu: AppBarMenuItem[] = [];
  if (thread && menu && serverConfig) {
    const pin = menu.pin;
    titleMenu.push({
      id: pin,
      ...(pin === "pinThread"
        ? { title: gt({ context: "verb, thread action" })`Pin`, icon: "pin" }
        : { title: gt({ context: "verb, thread action" })`Unpin`, icon: "pin.slash" }),
      onPress: () => void triage[pin](thread),
    });
    if (snoozeKey) {
      const date = new Date(now);
      const choices = threadTitleSnoozes(date, serverConfig.settings.snoozePresets, m);
      titleMenu.push({
        id: `${snoozeKey}:${date.toDateString()}`,
        title: gt`Snooze until`,
        icon: "clock",
        items: [
          ...choices.map(({ pick, ...item }) => ({
            ...item,
            onPress: () => {
              const until = pick();
              if (until) void triage.snoozeThread(thread, until);
              else
                Dialog.alert(
                  gt`Could not snooze thread`,
                  gt`That snooze time has passed. Choose another time.`,
                );
            },
          })),
          {
            id: "custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
            onPress: () => setCustomFor(snoozeKey),
          },
        ],
      });
    }
    const id = menu.primary;
    const action =
      id === "unsnoozeThread"
        ? { title: gt`Wake thread`, icon: "clock" }
        : id === "unsettleThread"
          ? {
              title: gt({ context: "verb, thread action" })`Un-settle`,
              icon: "arrow.uturn.backward",
            }
          : { title: gt({ context: "verb, thread action" })`Settle`, icon: "checkmark" };
    titleMenu.push({ id, ...action, onPress: () => void triage[id](thread) });
  }
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const navigation = useNavigation();
  const threadId = String(props.gitControls.threadId);
  const ref =
    props.draft || !threadId ? null : { environmentId, threadId: ThreadId.make(threadId) };
  const shell = useQuietThreadShell(ref);
  const indexed = useFactoryRun(ref);
  const task = useAtomValue(focusEnvironment.servers, (servers) =>
    ref ? (findTaskLink(servers, ref)?.link ?? null) : null,
  );
  // Another server than the chat's own can hold the task.
  const taskEnvironmentId = useAtomValue(focusEnvironment.servers, (servers) =>
    ref ? (findTaskLink(servers, ref)?.server.environmentId ?? null) : null,
  );
  const incident = useAtomValue(focusEnvironment.servers, (servers) =>
    ref
      ? (findIncidentForTaskOrThread(servers, task?.nodeId ?? indexed?.task.id, ref) ?? null)
      : null,
  );
  const emergencyDisplay = useEmergencyThreadDisplay(ref);
  const roleLabel = emergencyDisplay?.roleLabel;
  const boardRun =
    !task || (indexed?.task.id === task.nodeId && task.domain !== "personal") ? indexed : null;
  const run = boardRun ?? (ref && incident ? incidentRun(incident, ref, task?.nodeId) : null);
  const factory = useAtomValue(focusEnvironment.servers, (servers) =>
    task ? taskDomain(task) === "factory" : !!shell && isFactoryThread(shell, servers),
  );
  const factoryEnvironmentId = run?.environmentId ?? taskEnvironmentId ?? environmentId;
  const factoryNodeId = run?.task.id ?? task?.nodeId;
  const recordedDone = run?.task.state
    ? run.task.state === "done"
    : task
      ? task.phase === "completed"
      : shell?.settledOverride === "settled" || !!shell?.settledAt;
  // A parent can be done while work split off it still runs, so it is not finished yet.
  const openChildren = useAtomValue(
    recordedDone && factoryNodeId
      ? focusEnvironment.graph({ environmentId: factoryEnvironmentId })
      : noGraph,
    (result) =>
      factoryNodeId
        ? countOpenChildren(
            AsyncResult.getOrElse(result, () => null),
            factoryNodeId,
          )
        : 0,
  );
  const priority = task ? taskPriorityTag(focusPriority(task.priority), task.errand) : undefined;
  const priorityLabel = priority === "errand" ? gt`Errand` : priority?.toUpperCase();
  const graph: AppBarAction | null =
    task || factory || run
      ? {
          accessibilityLabel: priorityLabel
            ? gt`Open in Factory, ${{ priority: priorityLabel }}`
            : gt`Open in Factory`,
          icon: "arrow.triangle.branch",
          ...(priorityLabel ? { badge: priorityLabel } : {}),
          tone: priority === "p0" || priority === "p1" ? "accent" : "neutral",
          separateBackground: false,
          onPress: () => {
            // A native bar button reports no press-in, so the page's queries start with the tap.
            warmFactoryTask(factoryEnvironmentId, factoryNodeId);
            navigation.navigate("TaskGraph", {
              environmentId: factoryEnvironmentId,
              ...(run
                ? { nodeId: run.task.id, explicit: true }
                : task
                  ? { nodeId: task.nodeId }
                  : {}),
            });
          },
        }
      : null;
  const tools: AppBarAction[] = [];
  if (props.hasThreadCwd) {
    tools.push({
      accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
      icon: "folder",
      selected: filesVisible,
      disabled: !props.gitControls.canOpenFiles,
      separateBackground: false,
      onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
    });
  }
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    tools.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, atomCommandFailureMessage(result, m));
        }
      },
    });
  }
  const threadMenu =
    gitMenu && props.activityMenu
      ? { ...gitMenu, items: [...props.activityMenu.items, ...gitMenu.items] }
      : (gitMenu ?? props.activityMenu);
  const menus = [threadMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu != null);
  const bar = {
    title: emergencyDisplay
      ? emergencyDisplay.title || cleanEmergencyTitle(props.title)
      : props.title,
    subtitle: props.subtitle,
    subtitleAccent: props.subtitleAccent,
    onBackToList: goBack,
    backInSplitView: props.onReturnToThread
      ? {
          accessibilityLabel: gt`Return to chat`,
          icon: "chevron.left",
          onPress: props.onReturnToThread,
        }
      : undefined,
    hideBottomBorder: true,
  } satisfies AppBarProps;
  if (ref && (factory || run) && graph) {
    // A Factory chat is finished and placed from its own bar, so it carries no title menu.
    return (
      <FactoryThreadBar
        bar={bar}
        roleLabel={roleLabel}
        run={run}
        environmentId={environmentId}
        threadId={ref.threadId}
        shell={shell}
        linked={!!task || !!run}
        finished={recordedDone && openChildren === 0}
        openChildren={openChildren}
        subtitleIsStatus={props.subtitleIsStatus === true}
        // The lineup holds tasks. An errand runs beside it.
        rosterEligible={task?.errand !== true}
        graph={graph}
        tools={tools}
        menus={menus}
        canOperate={canOperate}
      />
    );
  }
  const appBar = (
    <AppBar
      {...bar}
      subtitle={bar.subtitleAccent ? bar.subtitle : withRole(roleLabel, bar.subtitle)}
      titleMenu={{ items: titleMenu, paneWidth: panes.contentPaneWidth }}
      actions={graph ? [graph, ...tools] : tools}
      menus={menus}
    />
  );
  if (!thread || !customFor || customFor !== snoozeKey) return appBar;
  return (
    <>
      {appBar}
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 1 }}>
        <CustomSnoozeSheet
          onClose={() => setCustomFor(null)}
          onSnooze={(until) => void triage.snoozeThread(thread, until)}
        />
      </View>
    </>
  );
}

/**
 * A Factory chat's bar leads with the Factory's own moves: its task in Factory, its place in
 * the lineup, and finishing it. Files, git and the terminal fold into one More menu.
 */
function FactoryThreadBar(props: {
  readonly bar: AppBarProps;
  /** The emergency agent this chat belongs to, such as `Lead Commander`. */
  readonly roleLabel: string | undefined;
  readonly run: LocatedRun | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly shell: ReturnType<typeof useQuietThreadShell>;
  readonly linked: boolean;
  readonly finished: boolean;
  /** Unfinished subtasks of a task that is itself done. */
  readonly openChildren: number;
  readonly subtitleIsStatus: boolean;
  readonly rosterEligible: boolean;
  readonly graph: AppBarAction;
  readonly tools: ReadonlyArray<AppBarAction>;
  readonly menus: ReadonlyArray<AppBarMenu>;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const { environmentId, threadId, finished, openChildren, roleLabel, run } = props;
  const [inspecting, setInspecting] = useState<string | null>(null);
  const lineup = useFactoryRoster(environmentId);
  // Only whether the task can be finished is drawn. The request itself is read at the tap.
  const canFinish = useAtomValue(
    focusEnvironment.servers,
    (servers) => !finished && settlementTask(servers, environmentId, threadId) !== null,
  );
  const settle = useAtomCommand(threadEnvironment.settle);
  const graphAction = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const openThread = useOpenLinkedThread();
  const regeneration = useAtomValue(focusEnvironment.servers, (servers) =>
    factoryRegeneration(servers, props.shell),
  );
  const [regenerating, setRegenerating] = useState(false);
  const key = useAtomValue(focusEnvironment.servers, (servers) =>
    run ? taskRosterKey(run.task.id) : threadRosterKey({ environmentId, id: threadId }, servers),
  );
  const inLineup = lineup.settings.locked.includes(key);
  const { locked, size } = lineup.settings;
  // The saved seats answer this. Ranking the whole lineup would read every chat on every server.
  const open = addToRoster(lineup.settings, key) !== lineup.settings;
  const actions: AppBarAction[] = [props.graph];
  if (props.rosterEligible && (!finished || !props.linked))
    actions.push(
      inLineup
        ? {
            accessibilityLabel: gt`In lineup. Remove from lineup`,
            label: gt`Lineup`,
            icon: "checkmark",
            tone: "success",
            selected: true,
            onPress: () => lineup.remove(key),
          }
        : {
            accessibilityLabel: open
              ? gt`Add to lineup`
              : gt`Lineup full (${{ filled: locked.length }}/${{ size }})`,
            label: gt`Lineup`,
            icon: "plus",
            disabled: !open,
            onPress: () => lineup.add(key),
          },
    );
  if (finished) {
    // A finished member holds its slot until it is unlocked, then moves to Lineup history.
    if (inLineup)
      actions.push({
        accessibilityLabel: gt`Unlock from lineup`,
        label: gt({ context: "verb, releases a finished task from the Factory lineup" })`Unlock`,
        icon: "checkmark.circle",
        tone: "success",
        onPress: () => lineup.remove(key),
      });
  } else {
    if (regeneration)
      actions.push({
        accessibilityLabel: "Regenerate",
        icon: "arrow.clockwise",
        disabled: !props.canOperate || regenerating,
        loading: regenerating,
        onPress: async () => {
          if (regenerating) return;
          setRegenerating(true);
          const result = await graphAction(regeneration).finally(() => setRegenerating(false));
          if (result._tag === "Success" && result.value.threadId) {
            openThread({
              environmentId: result.value.environmentId,
              threadId: result.value.threadId,
            });
          } else {
            Dialog.alert("Couldn’t regenerate the task chat. Check Factory.");
          }
        },
      });
    actions.push({
      accessibilityLabel: gt`Mark done`,
      label: gt({ context: "verb, finish this Factory chat" })`Done`,
      icon: "checkmark",
      tone: "accent",
      disabled: !props.canOperate || (props.linked && !canFinish),
      onPress: () => {
        if (!props.linked) {
          void settle({ environmentId, input: { threadId } }).then((result) => {
            if (result._tag === "Success" && inLineup) lineup.remove(key);
          });
          return;
        }
        const settlement = settlementTask(
          appAtomRegistry.get(focusEnvironment.servers),
          environmentId,
          threadId,
        );
        if (!settlement) return;
        Dialog.confirm({
          title: gt`Mark ${{ landmark: settlement.landmark }} done?`,
          message: gt`This finishes the task in Factory.`,
          confirmText: gt`Mark done`,
          onConfirm: () =>
            void graphAction({
              environmentId: settlement.doneInput.environmentId,
              input: settlement.doneInput,
            }).then((result) => {
              if (result._tag === "Failure")
                Dialog.alert(gt`Couldn’t confirm the task update. Check Factory.`);
            }),
        });
      },
    });
  }
  const showProgress = run && !props.subtitleIsStatus && openChildren === 0;
  const factorySubtitle =
    openChildren > 0
      ? `${openChildren} ${openChildren === 1 ? "subtask" : "subtasks"} still open`
      : run
        ? runLabel(run.task)
        : finished
          ? gt`Task is finished`
          : props.bar.subtitle;
  const turns: AppBarAction | null = run
    ? {
        accessibilityLabel: gt`${{ label: runLabel(run.task) }}. Show task and turns`,
        icon: "clock",
        onPress: () => setInspecting(run.task.id),
      }
    : null;
  const tucked: AppBarMenuItem[] = [
    ...(turns ? [...actions, ...props.tools] : props.tools).map((tool) => ({
      id: tool.accessibilityLabel,
      title: tool.accessibilityLabel,
      icon: typeof tool.icon === "string" ? tool.icon : tool.icon.ios,
      ...(tool.subtitle ? { subtitle: tool.subtitle } : {}),
      ...(tool.disabled ? { disabled: true } : {}),
      ...(tool.destructive ? { destructive: true } : {}),
      ...(tool.selected ? { selected: true } : {}),
      onPress: tool.onPress,
    })),
    ...props.menus.map((menu) => ({
      id: menu.title,
      title: menu.status ?? menu.title,
      icon: typeof menu.icon === "string" ? menu.icon : menu.icon.ios,
      items: menu.items,
    })),
  ];
  return (
    <>
      <AppBar
        {...props.bar}
        titleContent={
          showProgress && turns ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                roleLabel
                  ? `${roleLabel}: ${props.bar.title}. ${turns.accessibilityLabel}`
                  : turns.accessibilityLabel
              }
              className="min-h-[44px] justify-center gap-0.5 active:opacity-60"
              onPressIn={() => warmFactoryTask(run.environmentId, run.task.id)}
              onPress={turns.onPress}
            >
              <AppText numberOfLines={1} className="text-base font-t3-bold text-header-foreground">
                {props.bar.title}
              </AppText>
              <View className="flex-row items-center gap-1.5">
                {roleLabel ? <EmergencyRolePill label={roleLabel} /> : null}
                <View className="min-w-0 shrink">
                  <TurnProgress
                    task={run.task}
                    chat={{
                      ref: { environmentId, threadId },
                      environmentId: run.environmentId,
                    }}
                  />
                </View>
              </View>
            </Pressable>
          ) : undefined
        }
        subtitle={
          props.subtitleIsStatus ? props.bar.subtitle : withRole(roleLabel, factorySubtitle)
        }
        subtitleAccent={
          props.subtitleIsStatus ? props.bar.subtitleAccent : !!run || finished || openChildren > 0
        }
        actions={turns ? [turns] : actions}
        menus={
          tucked.length
            ? [{ title: gt`More`, icon: "ellipsis", separateBackground: false, items: tucked }]
            : []
        }
      />
      {run && inspecting === run.task.id ? (
        <FactoryTaskSheet
          {...run}
          chat={{ environmentId, threadId }}
          onClose={() => setInspecting(null)}
        />
      ) : null}
    </>
  );
}
