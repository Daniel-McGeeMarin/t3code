// oxlint-disable t3code/no-untranslated-copy -- Factory regeneration uses shared English fork copy.
import { useState } from "react";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  factoryRegeneration,
  findTaskLink,
  focusPriority,
  isFactoryThread,
  rosterHasOpenSlot,
  settlementTask,
  taskPriorityTag,
  threadRosterKey,
} from "@t3tools/client-runtime/state/focus";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  taskDomain,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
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
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useFactoryLineup } from "./useFactoryRoster";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly hasSubagents?: boolean;
  readonly onOpenAgentsInspector?: () => void;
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
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const agentsVisible = props.inspectorMode === "agents" && panes.auxiliaryPaneVisible;
  const navigation = useNavigation();
  const threadId = String(props.gitControls.threadId);
  const ref =
    props.draft || !threadId ? null : { environmentId, threadId: ThreadId.make(threadId) };
  const shell = useQuietThreadShell(ref);
  const task = useAtomValue(focusEnvironment.servers, (servers) =>
    ref ? (findTaskLink(servers, ref)?.link ?? null) : null,
  );
  const factory = useAtomValue(focusEnvironment.servers, (servers) =>
    task ? taskDomain(task) === "factory" : !!shell && isFactoryThread(shell, servers),
  );
  const priority = task ? taskPriorityTag(focusPriority(task.priority), task.errand) : undefined;
  const priorityLabel = priority === "errand" ? gt`Errand` : priority?.toUpperCase();
  const graph: AppBarAction | null =
    task || factory
      ? {
          accessibilityLabel: priorityLabel
            ? gt`Open in Graph, ${{ priority: priorityLabel }}`
            : gt`Open in Graph`,
          icon: "arrow.triangle.branch",
          ...(priorityLabel ? { badge: priorityLabel } : {}),
          tone: priority === "p0" || priority === "p1" ? "accent" : "neutral",
          separateBackground: false,
          onPress: () =>
            navigation.navigate("TaskGraph", {
              environmentId,
              ...(task ? { nodeId: task.nodeId } : {}),
            }),
        }
      : null;
  const tools: AppBarAction[] = [];
  if (props.hasSubagents && props.onOpenAgentsInspector) {
    tools.push({
      accessibilityLabel: gt`Agents`,
      icon: "person.2",
      selected: agentsVisible,
      separateBackground: false,
      onPress: agentsVisible ? toggleAuxiliaryPane : props.onOpenAgentsInspector,
    });
  }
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
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  const menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);
  const bar = {
    title: props.title,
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
  if (ref && factory && graph) {
    return (
      <FactoryThreadBar
        bar={bar}
        environmentId={environmentId}
        threadId={ref.threadId}
        shell={shell}
        linked={!!task}
        finished={
          task
            ? task.phase === "completed"
            : shell?.settledOverride === "settled" || !!shell?.settledAt
        }
        // The lineup holds tasks. An errand runs beside it.
        rosterEligible={task?.errand !== true}
        graph={graph}
        tools={tools}
        menus={menus}
        canOperate={canOperate}
      />
    );
  }
  return <AppBar {...bar} actions={graph ? [graph, ...tools] : tools} menus={menus} />;
}

/**
 * A Factory chat's bar leads with the Factory's own moves: its task in the Graph, its place in
 * the lineup, and finishing it. Files, git and the terminal fold into one More menu.
 */
function FactoryThreadBar(props: {
  readonly bar: AppBarProps;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly shell: ReturnType<typeof useQuietThreadShell>;
  readonly linked: boolean;
  readonly finished: boolean;
  readonly rosterEligible: boolean;
  readonly graph: AppBarAction;
  readonly tools: ReadonlyArray<AppBarAction>;
  readonly menus: ReadonlyArray<AppBarMenu>;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const { environmentId, threadId, finished } = props;
  const preferred = useAtomValue(defaultGraphEnvironmentAtom);
  const lineup = useFactoryLineup(preferred ?? environmentId);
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
    threadRosterKey({ environmentId, id: threadId }, servers),
  );
  const inLineup = lineup.settings.locked.includes(key);
  const open = rosterHasOpenSlot(lineup.roster);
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
              : gt`Lineup full (${{ filled: lineup.roster.filled }}/${{ size: lineup.roster.size }})`,
            label: gt`Lineup`,
            icon: "plus",
            disabled: !open,
            onPress: () => lineup.add(key),
          },
    );
  if (finished) {
    // A finished member holds its slot until it is unlocked, then moves to Recently done.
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
          try {
            const result = await graphAction(regeneration);
            if (result._tag === "Success" && result.value.threadId) {
              openThread({
                environmentId: result.value.environmentId,
                threadId: result.value.threadId,
              });
            } else {
              Dialog.alert("Couldn’t regenerate the task chat. Check the latest graph.");
            }
          } finally {
            setRegenerating(false);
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
          message: gt`This finishes the task in Check-In.`,
          confirmText: gt`Mark done`,
          onConfirm: () =>
            void graphAction({
              environmentId: settlement.doneInput.environmentId,
              input: settlement.doneInput,
            }).then((result) => {
              if (result._tag === "Failure")
                Dialog.alert(gt`Couldn’t confirm the task update. Check the latest graph.`);
            }),
        });
      },
    });
  }
  const tucked: AppBarMenuItem[] = [
    ...props.tools.map((tool) => ({
      id: tool.accessibilityLabel,
      title: tool.accessibilityLabel,
      icon: typeof tool.icon === "string" ? tool.icon : tool.icon.ios,
      ...(tool.subtitle ? { subtitle: tool.subtitle } : {}),
      ...(tool.disabled ? { disabled: true } : {}),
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
    <AppBar
      {...props.bar}
      // A finished task says so where the project sat, so it costs the chat no row.
      subtitle={finished && !props.bar.subtitleAccent ? gt`Task is finished` : props.bar.subtitle}
      subtitleAccent={finished || props.bar.subtitleAccent}
      actions={actions}
      menus={
        tucked.length
          ? [{ title: gt`More`, icon: "ellipsis", separateBackground: false, items: tucked }]
          : []
      }
    />
  );
}
