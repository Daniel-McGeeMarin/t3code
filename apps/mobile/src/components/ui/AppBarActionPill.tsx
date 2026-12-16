import { Pressable, View } from "react-native";

import { cn } from "../../lib/cn";
import type { AppBarAction } from "./AppBar.types";
import { SymbolView } from "./AppSymbol";
import { AppText } from "./AppText";

const TONES = {
  neutral: ["bg-secondary", "text-foreground", "accent-foreground"],
  accent: ["bg-primary/15", "text-primary-text", "accent-primary-text"],
  success: [
    "bg-adaptive-emerald-700-300/15",
    "text-adaptive-emerald-700-300",
    "accent-adaptive-emerald-700-300",
  ],
} as const;

/** A labelled or badged bar action: a 32pt pill inside a 44pt target. */
export function AppBarActionPill({ action }: { readonly action: AppBarAction }) {
  const [surface, text, tint] = TONES[action.tone ?? "neutral"];
  const disabled = Boolean(action.disabled || action.loading);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={action.accessibilityLabel}
      accessibilityState={{ disabled, selected: action.selected, busy: Boolean(action.loading) }}
      disabled={disabled}
      className="min-h-[44px] justify-center px-0.5 active:opacity-60"
      onPress={action.onPress}
    >
      <View
        className={cn(
          "h-8 flex-row items-center gap-1 rounded-full px-2.5",
          surface,
          disabled && "opacity-45",
        )}
      >
        <SymbolView name={action.icon} size={14} tintColorClassName={tint} />
        <AppText
          numberOfLines={1}
          className={cn("text-[13px] leading-[17px] font-t3-medium", text)}
        >
          {action.label ?? action.badge}
        </AppText>
      </View>
    </Pressable>
  );
}
