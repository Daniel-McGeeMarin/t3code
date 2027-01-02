// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import {
  nonPrimaryWorkChatNotice,
  taskOwnsThread,
} from "@t3tools/client-runtime/state/factory-board";
import { findTaskLink } from "@t3tools/client-runtime/state/focus";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { prefetchThread, warmFactoryTask } from "../../state/threadPrefetch";
import { PillButton } from "./factoryLook";
import { needsRunDetail, nodeRun, type LocatedRun } from "./factoryRun";
import { useFactoryRun } from "./useFactoryRun";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

/**
 * The Factory task a chat belongs to, on the server that owns it. A task no board or open page
 * lists is read through the chat's task link. Null for personal tasks and chats outside Factory.
 */
export function useChatFactoryRun(chat: ScopedThreadRef): LocatedRun | null {
  const indexed = useFactoryRun(chat);
  const link = useAtomValue(
    focusEnvironment.servers,
    (servers) => findTaskLink(servers, chat)?.link ?? null,
  );
  const linkEnvironmentId = useAtomValue(
    focusEnvironment.servers,
    (servers) => findTaskLink(servers, chat)?.server.environmentId ?? null,
  );
  const personal = link?.domain === "personal";
  // A chat since linked to another task is no longer an earlier turn of this one.
  const owner = indexed && (!link || link.nodeId === indexed.task.id) ? indexed : null;
  const linked = useFactoryRun(link && !personal && !owner ? link.nodeId : null);
  const listed = personal ? null : (owner ?? linked);
  // A summary can leave out the turn this chat belongs to. The full task names it.
  const wanted = listed
    ? !taskOwnsThread(listed.task, listed.environmentId, chat) && needsRunDetail(listed.task)
      ? { environmentId: listed.environmentId, nodeId: listed.task.id }
      : null
    : link && !personal && linkEnvironmentId
      ? { environmentId: linkEnvironmentId, nodeId: link.nodeId }
      : null;
  const detail = useEnvironmentQuery(
    wanted
      ? focusEnvironment.getTask({ environmentId: wanted.environmentId, input: wanted })
      : null,
  ).data;
  const full = detail ? nodeRun(detail.node) : null;
  if (!full || !wanted) return listed;
  // The board polls more often than the detail, so a listed task keeps its own state.
  const task = listed?.task.state
    ? { ...full, ...listed.task, ...(full.turns ? { turns: full.turns } : {}) }
    : full;
  return { environmentId: wanted.environmentId, task };
}

/**
 * Says that the open chat is a review or an earlier turn of its Factory task, and leads to the one
 * that carries the work. It sits above the composer, where it covers no messages and also shows
 * in an inspector pane, which has no thread header.
 */
export function FactoryChatNotice({ environmentId, threadId }: ScopedThreadRef) {
  const chat: ScopedThreadRef = { environmentId, threadId };
  const run = useChatFactoryRun(chat);
  const openChat = useOpenLinkedThread();
  const notice = run && nonPrimaryWorkChatNotice(run.task, run.environmentId, chat);
  if (!notice) return null;
  return (
    <View
      accessibilityRole="alert"
      className="flex-row items-center gap-2 rounded-3xl border border-border bg-card pr-1 pl-3.5"
    >
      <SymbolView name="clock" size={14} tintColorClassName="accent-foreground-muted" />
      <View className="min-w-0 flex-1 py-1.5">
        <Text numberOfLines={2} className="text-[13px] font-t3-medium text-foreground">
          {notice.kind === "review"
            ? "Viewing a read-only review thread"
            : "Viewing an earlier work thread"}
        </Text>
        {notice.currentTurnSeq === null ? null : (
          <Text className="text-xs tabular-nums text-foreground-muted">
            Turn {notice.currentTurnSeq}
          </Text>
        )}
      </View>
      <View
        onTouchStart={() => {
          prefetchThread(notice.latestWorkChat);
          warmFactoryTask(run.environmentId, run.task.id);
        }}
      >
        <PillButton
          label="Latest work chat"
          icon="bubble.left"
          onPress={() => openChat(notice.latestWorkChat)}
        />
      </View>
    </View>
  );
}
