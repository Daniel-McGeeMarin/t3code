// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import {
  nonPrimaryWorkChatNotice,
  taskOwnsThread,
} from "@t3tools/client-runtime/state/factory-board";
import { findTaskLink } from "@t3tools/client-runtime/state/focus";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { PillButton } from "./factoryLook";
import { needsRunDetail, nodeRun } from "./factoryRun";
import { useFactoryRun } from "./useFactoryRun";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

/**
 * Says that the open chat is a review or an earlier turn of its Factory task, and leads to the one
 * that carries the work. It sits above the composer, where it covers no messages and also shows
 * in an inspector pane, which has no thread header.
 */
export function FactoryChatNotice({ environmentId, threadId }: ScopedThreadRef) {
  const chat: ScopedThreadRef = { environmentId, threadId };
  const run = useFactoryRun(chat);
  const linkedId = useAtomValue(
    focusEnvironment.servers,
    (servers) => findTaskLink(servers, chat)?.link.nodeId,
  );
  const openChat = useOpenLinkedThread();
  // A chat since linked to another task is no longer an earlier turn of this one.
  const owner = run && (!linkedId || linkedId === run.task.id) ? run : null;
  // A summary can leave out the turn this chat belongs to. The full task names it.
  const partial =
    owner && !taskOwnsThread(owner.task, owner.environmentId, chat) && needsRunDetail(owner.task);
  const detail = useEnvironmentQuery(
    partial
      ? focusEnvironment.getTask({
          environmentId: owner.environmentId,
          input: { environmentId: owner.environmentId, nodeId: owner.task.id },
        })
      : null,
  ).data;
  if (!owner) return null;
  const task = (detail && nodeRun(detail.node)) ?? owner.task;
  const notice = nonPrimaryWorkChatNotice(task, owner.environmentId, chat);
  if (!notice) return null;
  const name = notice.kind === "review" ? "Review thread" : "Earlier turn";
  return (
    <View className="flex-row items-center gap-2 rounded-3xl border border-border bg-card pr-1 pl-3.5">
      <Text
        numberOfLines={1}
        className="min-w-0 flex-1 text-[13px] font-t3-medium tabular-nums text-foreground"
      >
        {notice.currentTurnSeq === null ? name : `${name} · Turn ${notice.currentTurnSeq}`}
      </Text>
      <PillButton
        label="Latest work chat"
        icon="bubble.left"
        onPress={() => openChat(notice.latestWorkChat)}
      />
    </View>
  );
}
