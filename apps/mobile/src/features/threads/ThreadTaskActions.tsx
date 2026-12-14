import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import { pendingDecisions } from "@t3tools/client-runtime/state/focus";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { FocusItem, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { focusEnvironment } from "../../state/focus";
import { useAtomCommand } from "../../state/use-atom-command";

export function ThreadTaskActions({
  thread,
  canOperate,
}: {
  thread: ScopedThreadRef;
  canOperate: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const servers = useAtomValue(focusEnvironment.servers);
  const { environmentId, threadId } = thread;
  const task = servers
    .find((s) => s.environmentId === environmentId)
    ?.board?.taskLinks?.find((t) => t.threadId === threadId);
  const decisions = pendingDecisions(servers, environmentId, threadId).filter(
    (d) => d.item.options.length,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const index = Math.max(
    0,
    decisions.findIndex((d) => d.item.id === selected),
  );
  const current = decisions[index];
  if (!task && !current) return null;
  return (
    <View className="gap-1 rounded-2xl bg-secondary/70 px-3 py-1">
      <View className="flex-row flex-wrap items-center justify-between gap-1">
        {task ? (
          <Button
            tone="text"
            size="compact"
            label={gt`Open in Graph`}
            icon="arrow.triangle.branch"
            onPress={() => navigation.navigate("TaskGraph", { environmentId, nodeId: task.nodeId })}
          />
        ) : null}
        {decisions.length > 1 ? (
          <Button
            tone="text"
            size="compact"
            label={gt`Next request (${{ page: index + 1 }}/${{ total: decisions.length }})`}
            onPress={() => setSelected(decisions[(index + 1) % decisions.length]!.item.id)}
          />
        ) : null}
      </View>
      {current ? (
        <Decision
          key={current.item.id + current.item.revision}
          item={current.item}
          enabled={canOperate && current.fresh}
        />
      ) : null}
    </View>
  );
}

type DecisionOption = FocusItem["options"][number];
function Decision({ item, enabled }: { item: FocusItem; enabled: boolean }) {
  const gt = useGT();
  const answer = useAtomCommand(focusEnvironment.answer, { reportFailure: false });
  const [choice, setChoice] = useState<DecisionOption | null>(null);
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"ready" | "saving" | "saved">("ready");
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const disabled = !enabled || state !== "ready";
  const send = async (option: DecisionOption) => {
    if (disabled || inFlight.current || (option.requireReason && !reason.trim())) return;
    const { environmentId, threadId, id, revision } = item;
    setError(null);
    setState("saving");
    inFlight.current = true;
    const result = await answer({
      environmentId,
      input: {
        environmentId,
        threadId,
        id,
        revision,
        optionId: option.id,
        ...(option.requireReason ? { reason: reason.trim() } : {}),
      },
    });
    inFlight.current = false;
    if (result._tag === "Success") {
      setState("saved");
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setState("ready");
    setError(isFocusRequestError(failure) ? failure.message : gt`Couldn’t confirm your response.`);
  };
  return (
    <ScrollView className="max-h-56" nestedScrollEnabled keyboardShouldPersistTaps="handled">
      <View className="gap-2 pb-2">
        <Text className="text-sm font-t3-medium text-foreground">{item.title}</Text>
        <Text className="text-xs text-foreground-muted">
          {item.kind === "review_budget"
            ? gt`Review limit reached. Snoozing parks this chat for 24 hours. One extra review applies only here.`
            : item.recommendation}
        </Text>
        {state === "saved" ? (
          <Text className="text-xs text-foreground">{gt`Response saved`}</Text>
        ) : choice ? (
          <>
            <AppTextInput
              className="rounded-lg border border-border p-2 text-sm text-foreground"
              multiline
              placeholder={gt`Reason for choosing ${{ choice: choice.label }}`}
              value={reason}
              onChangeText={setReason}
            />
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={gt`Cancel`}
                tone="text"
                size="compact"
                onPress={() => {
                  setChoice(null);
                  setReason("");
                }}
              />
              <Button
                label={gt`Confirm`}
                tone="primary"
                size="compact"
                disabled={disabled || !reason.trim()}
                onPress={() => void send(choice)}
              />
            </View>
          </>
        ) : (
          <View className="flex-row flex-wrap gap-1">
            {item.options.map((option) => (
              <Button
                key={option.id}
                label={option.label}
                tone={option.recommended ? "primary" : "secondary"}
                size="compact"
                disabled={disabled}
                onPress={() => (option.requireReason ? setChoice(option) : void send(option))}
              />
            ))}
          </View>
        )}
        {error ? <Text className="text-xs text-danger-foreground">{error}</Text> : null}
      </View>
    </ScrollView>
  );
}
