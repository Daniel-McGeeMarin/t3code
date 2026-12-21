import { splitSearchText, type SearchRange } from "@t3tools/shared/paletteSearch";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { FactorySearchExcerpt } from "./factoryHistory";

/** The tint a matched part of a title takes, on any title weight. */
const searchTitleHighlightClassName = "font-t3-bold text-primary-text";

/**
 * `text` for a parent `<Text>`, with the matched ranges set apart. Every part repeats `className`,
 * because a nested text starts again from the app's default face and color.
 */
export function SearchHighlight({
  text,
  ranges,
  className,
  highlightClassName = searchTitleHighlightClassName,
}: {
  text: string;
  ranges: ReadonlyArray<SearchRange> | undefined;
  className: string;
  highlightClassName?: string;
}) {
  if (!ranges?.length) return text;
  return splitSearchText(text, ranges).map((part) => (
    <Text key={part.start} className={cn(className, part.highlighted && highlightClassName)}>
      {part.text}
    </Text>
  ));
}

const sourceClassName: Record<FactorySearchExcerpt["source"], string> = {
  user: "text-adaptive-blue-600-400",
  assistant: "text-adaptive-emerald-600-400",
  ledger: "text-adaptive-amber-700-300",
  field: "text-foreground-muted",
};

/** What a screen reader says for an excerpt. */
export function factorySearchExcerptLabel(excerpt: FactorySearchExcerpt) {
  return `${excerpt.label}: ${excerpt.text}`;
}

/** One line saying where a search matched: who said it or which field holds it, then the words. */
export function FactorySearchExcerptLine({
  excerpt,
  className,
}: {
  excerpt: FactorySearchExcerpt;
  className?: string;
}) {
  return (
    <Text numberOfLines={1} className={cn("text-xs text-foreground-muted", className)}>
      <Text className={cn("text-xs font-t3-medium", sourceClassName[excerpt.source])}>
        {excerpt.label}:{" "}
      </Text>
      <SearchHighlight
        text={excerpt.text}
        ranges={excerpt.ranges}
        className="text-xs text-foreground-muted"
        highlightClassName="font-t3-bold text-foreground"
      />
    </Text>
  );
}
