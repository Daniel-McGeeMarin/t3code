import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

/**
 * Chooses the world a new thread starts in: a normal chat, or a Factory thread that follows the
 * plan, review and merge queue rules.
 */
export function DraftModeToggle(props: {
  readonly isFactory: boolean;
  readonly disabled?: boolean;
  readonly onChange: (isFactory: boolean) => void;
}) {
  const gt = useGT();
  const options = [
    {
      factory: false,
      icon: "bubble.left",
      label: gt({ context: "new thread mode: a normal chat" })`Chat`,
    },
    {
      factory: true,
      icon: "arrow.triangle.branch",
      label: gt({ context: "new thread mode: a tracked code task" })`Factory`,
    },
  ] as const;
  return (
    <View className="w-full items-center gap-1.5" testID="new-task-mode">
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={gt`New thread mode`}
        className="w-64 max-w-full flex-row rounded-full bg-secondary p-1"
      >
        {options.map(({ factory, icon, label }) => {
          const checked = factory === props.isFactory;
          return (
            <Pressable
              key={icon}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked, disabled: props.disabled === true }}
              disabled={props.disabled}
              testID={factory ? "new-task-mode-factory" : "new-task-mode-chat"}
              className={cn(
                "min-h-[44px] min-w-0 flex-1 flex-row items-center justify-center gap-1.5 rounded-full px-3 active:opacity-70",
                checked && (factory ? "bg-primary" : "bg-card"),
              )}
              onPress={() => props.onChange(factory)}
            >
              <SymbolView
                name={icon}
                size={16}
                tintColorClassName={
                  checked
                    ? factory
                      ? "accent-primary-foreground"
                      : "accent-foreground"
                    : "accent-foreground-muted"
                }
              />
              <Text
                numberOfLines={1}
                className={cn(
                  "shrink text-sm font-t3-medium",
                  checked
                    ? factory
                      ? "text-primary-foreground"
                      : "text-foreground"
                    : "text-foreground-muted",
                )}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text
        accessibilityLiveRegion="polite"
        numberOfLines={1}
        className="max-w-full text-center text-xs text-foreground-muted"
      >
        {props.isFactory
          ? gt`Code tasks · PR, merge queue & task graph`
          : gt`Normal T3 chat · no factory rules`}
      </Text>
    </View>
  );
}
