// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { isParkablePlanTask, replyAction } from "@t3tools/client-runtime/state/factory-board";
import {
  taskAnswers,
  taskAutonomy,
  taskStopKey,
} from "@t3tools/client-runtime/state/factory-overview";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { toneBorder, ToneDot, toneText } from "./factoryLook";
import type { LocatedRun } from "./factoryRun";
import type { SubmitFactoryAction } from "./FactoryTaskParts";

/** What a stop did, in the two facts a person needs before they choose. */
function Damage({ label, value }: { label: string; value: string }) {
  return (
    <View className="gap-0.5">
      <Text className="text-xs font-t3-medium text-foreground-muted">{label}</Text>
      <Text selectable className="text-sm leading-5 text-foreground">
        {value}
      </Text>
    </View>
  );
}

/**
 * The question a Factory task stopped on, answered in place: what broke, how far it reaches, and
 * the lettered answers with the recommended one first.
 */
export function FactoryDecisionCard({
  task,
  environmentId,
  readOnly,
  busy,
  submit,
  title,
  onOpenTask,
  onOpenChat,
  onSent,
}: LocatedRun & {
  readonly readOnly: boolean;
  readonly busy: boolean;
  readonly submit: SubmitFactoryAction;
  /** The task by name, where the screen around the card does not say which one stopped. */
  readonly title?: string | undefined;
  readonly onOpenTask?: (() => void) | undefined;
  readonly onOpenChat?: (() => void) | undefined;
  /** The Factory can take the task back at once, and the card goes with it. A screen can keep word of it. */
  readonly onSent?: ((answer: string) => void) | undefined;
}) {
  const [draft, setDraft] = useState<{ stop: string; text: string } | null>(null);
  const [notingState, setNotingState] = useState<{ stop: string; noting: boolean } | null>(null);
  const [sent, setSent] = useState<{ stop: string; answer: string } | null>(null);
  const answers = taskAnswers(task);
  const stop = taskStopKey(task);
  const text = draft?.stop === stop ? draft.text : "";
  const noting = notingState?.stop === stop ? notingState.noting : false;
  const mess = task.pauseKind === "mess_report";
  const tone = mess ? "critical" : "attention";
  const broke = mess ? task.whatBroke?.trim() || task.messSummary?.trim() : null;
  const blast = mess ? task.blastRadius?.trim() : null;
  const recommended = task.humanRecommended?.trim();
  const answered = sent?.stop === stop ? sent : null;
  const typing = noting || !answers.length;
  const reply = async (option?: string) => {
    const input = replyAction(environmentId, task.id, { option, text });
    if (!input || !(await submit(input))) return;
    const answer = option ?? text.trim();
    setSent({ stop, answer });
    onSent?.(answer);
    setDraft(null);
    setNotingState(null);
  };
  return (
    <View
      accessibilityLabel={mess ? "Mess report" : "Needs you"}
      className={cn(
        "gap-3 rounded-2xl border bg-card p-3.5",
        answered ? "border-border" : toneBorder[tone],
      )}
    >
      <View className="gap-1.5">
        <View className="flex-row items-center gap-2">
          <ToneDot tone={tone} />
          <Text className={cn("text-[13px] font-t3-bold", toneText[tone])}>
            {mess ? "Mess report" : "Needs you"}
          </Text>
          <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
            {taskAutonomy(task) === "auto" ? "from an autonomous task" : ""}
          </Text>
          {onOpenChat ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={title ? `Open chat for ${title}` : "Open chat"}
              className="-my-3 -mr-2 min-h-[44px] flex-row items-center gap-1.5 px-2 active:opacity-60"
              onPress={onOpenChat}
            >
              <SymbolView
                name="bubble.left"
                size={13}
                tintColorClassName="accent-foreground-muted"
              />
              <Text className="text-xs font-t3-medium text-foreground-muted">Chat</Text>
            </Pressable>
          ) : null}
        </View>
        {title ? (
          <Pressable
            accessibilityRole={onOpenTask ? "button" : "text"}
            accessibilityLabel={onOpenTask ? `Open task: ${title}` : title}
            disabled={!onOpenTask}
            className="min-h-7 flex-row items-center gap-1 active:opacity-60"
            hitSlop={{ top: 8, bottom: 8 }}
            onPress={() => onOpenTask?.()}
          >
            <Text numberOfLines={1} className="min-w-0 shrink text-[13px] text-foreground-muted">
              {title}
            </Text>
            {onOpenTask ? (
              <SymbolView
                name="chevron.right"
                size={10}
                tintColorClassName="accent-foreground-muted"
              />
            ) : null}
          </Pressable>
        ) : null}
        <Text selectable className="text-base leading-[22px] font-t3-bold text-foreground">
          {task.humanQuestion?.trim() ||
            "The agent stopped and is waiting on your answer in its chat."}
        </Text>
      </View>
      {broke || blast ? (
        <View className="gap-2.5 border-y border-border py-3">
          {broke ? <Damage label="What broke" value={broke} /> : null}
          {blast ? <Damage label="Blast radius" value={blast} /> : null}
        </View>
      ) : null}
      {answered ? (
        <View className="gap-1">
          <View accessibilityLiveRegion="polite" className="flex-row items-start gap-2">
            <View className="h-5 justify-center">
              <SymbolView
                name="checkmark"
                size={14}
                tintColorClassName="accent-adaptive-emerald-700-300"
              />
            </View>
            <Text className="min-w-0 flex-1 text-sm leading-5 text-foreground-muted">
              Sent: <Text className="font-t3-medium text-foreground">{answered.answer}</Text>. The
              agent picks it up from here.
            </Text>
          </View>
          <Button size="compact" tone="text" label="Change answer" onPress={() => setSent(null)} />
        </View>
      ) : (
        <>
          {answers.length ? (
            <View className="gap-2">
              {answers.map(({ option, letter, recommended: best }) => (
                <Pressable
                  key={option}
                  accessibilityRole="button"
                  accessibilityLabel={`${letter}: ${option}${best ? ", recommended" : ""}`}
                  accessibilityState={{ disabled: busy || readOnly }}
                  disabled={busy || readOnly}
                  className={cn(
                    "min-h-[48px] flex-row items-center gap-3 rounded-xl border px-3 py-2.5 active:opacity-70",
                    best ? "border-primary bg-primary" : "border-foreground-muted/35 bg-secondary",
                    (busy || readOnly) && "opacity-50",
                  )}
                  onPress={() => void reply(option)}
                >
                  <Text
                    className={cn(
                      "w-4 text-center text-sm font-t3-bold",
                      best ? "text-primary-foreground" : "text-foreground-muted",
                    )}
                  >
                    {letter}
                  </Text>
                  <View className="min-w-0 flex-1">
                    <Text
                      className={cn(
                        "text-[15px] leading-5 font-t3-medium",
                        best ? "text-primary-foreground" : "text-foreground",
                      )}
                    >
                      {option}
                    </Text>
                    {best ? (
                      <Text className="text-xs text-primary-foreground">Recommended</Text>
                    ) : null}
                  </View>
                </Pressable>
              ))}
            </View>
          ) : null}
          {recommended && !answers.some(({ option }) => option === recommended) ? (
            <Text selectable className="text-[13px] leading-[18px] text-foreground-muted">
              The agent recommends: <Text className="text-foreground">{recommended}</Text>
            </Text>
          ) : null}
          {readOnly ? null : typing ? (
            <View className="gap-2">
              <AppTextInput
                accessibilityLabel="Reply to the agent"
                placeholder={
                  answers.length ? "A note to go with your answer, or instead of it" : "Your answer"
                }
                value={text}
                onChangeText={(value) => setDraft({ stop, text: value })}
                editable={!busy}
                multiline
                autoFocus={noting}
                textAlignVertical="top"
                className="min-h-[72px] rounded-xl border border-border bg-secondary/50 px-3 py-2.5 text-sm text-foreground"
              />
              <Button
                label={answers.length ? "Send note only" : "Send reply"}
                fullWidth
                tone={answers.length ? "secondary" : "primary"}
                disabled={busy || !text.trim()}
                onPress={() => void reply()}
              />
            </View>
          ) : null}
          {!readOnly && (!typing || isParkablePlanTask(task)) ? (
            <View className="-my-1 flex-row flex-wrap items-center">
              {typing ? null : (
                <Button
                  size="compact"
                  tone="text"
                  icon="square.and.pencil"
                  label="Add a note"
                  disabled={busy}
                  onPress={() => setNotingState({ stop, noting: true })}
                />
              )}
              {isParkablePlanTask(task) ? (
                <Button
                  size="compact"
                  tone="text"
                  label="Park plan"
                  disabled={busy}
                  onPress={() =>
                    void submit({
                      environmentId,
                      nodeId: task.id,
                      action: "park",
                      ...(typeof task.revision === "number"
                        ? { expectedRevision: task.revision }
                        : {}),
                    })
                  }
                />
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}
