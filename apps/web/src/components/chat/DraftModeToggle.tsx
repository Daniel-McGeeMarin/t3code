import { useAtomValue } from "@effect/atom-react";
import { canStartFactoryChat } from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { FactoryIcon, MessageSquareIcon } from "lucide-react";
import { useRef } from "react";

import { useComposerDraftStore, type DraftId } from "~/composerDraftStore";
import { cn } from "~/lib/utils";
import { focusEnvironment } from "~/state/focus";

/**
 * Chooses the world a new thread starts in: a normal chat, or a Factory thread that follows the
 * plan, review and merge queue rules. Hidden on a machine without the Factory.
 */
export function DraftModeToggle({
  draftId,
  environmentId,
}: {
  readonly draftId: DraftId;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const supported = useAtomValue(focusEnvironment.servers, (servers) =>
    canStartFactoryChat(servers, environmentId),
  );
  const isFactory = useComposerDraftStore((store) => {
    const draft = store.getDraftSession(draftId);
    return draft && !draft.promotedTo && !draft.factoryTask ? draft.isFactory === true : null;
  });
  const chat = useRef<HTMLButtonElement>(null);
  const factory = useRef<HTMLButtonElement>(null);
  if (isFactory === null || !supported) return null;
  const select = (next: boolean) =>
    useComposerDraftStore.getState().setDraftFactoryMode(draftId, next);
  const options = [
    {
      factory: false,
      ref: chat,
      Icon: MessageSquareIcon,
      label: gt({ context: "new thread mode: a normal chat" })`Chat`,
    },
    {
      factory: true,
      ref: factory,
      Icon: FactoryIcon,
      label: gt({ context: "new thread mode: a tracked code task" })`Factory`,
    },
  ];
  return (
    <div className="pointer-events-auto mt-4 flex flex-col items-center gap-2">
      <div
        role="radiogroup"
        aria-label={gt`New thread mode`}
        data-draft-mode={isFactory ? "factory" : "chat"}
        className="relative grid w-64 max-w-full grid-cols-2 rounded-full bg-input/40 p-1"
        onKeyDown={(event) => {
          // Two options, so every arrow key moves to the other one.
          if (!event.key.startsWith("Arrow")) return;
          event.preventDefault();
          select(!isFactory);
          (isFactory ? chat : factory).current?.focus();
        }}
      >
        <span
          aria-hidden
          className={cn(
            "absolute inset-y-1 start-1 w-[calc(50%-0.25rem)] rounded-full transition-[translate,background-color,box-shadow] duration-200 ease-out motion-reduce:transition-none",
            isFactory
              ? "translate-x-full bg-primary shadow-sm rtl:-translate-x-full"
              : "bg-background shadow-xs/10 dark:bg-input/72",
          )}
        />
        {options.map(({ factory: value, ref, Icon, label }) => {
          const checked = value === isFactory;
          return (
            <button
              key={value ? "factory" : "chat"}
              ref={ref}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              data-draft-mode-option={value ? "factory" : "chat"}
              className={cn(
                // The transparent border becomes a visible outline of the choice in forced colors.
                "relative flex h-9 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-transparent px-4 text-sm font-medium outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-inset motion-reduce:transition-none forced-colors:not-aria-checked:border-none",
                checked
                  ? value
                    ? "text-primary-foreground focus-visible:ring-primary-foreground"
                    : "text-foreground focus-visible:ring-ring"
                  : "text-muted-foreground hover:text-foreground focus-visible:ring-ring",
              )}
              onClick={() => select(value)}
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </div>
      <p
        aria-live="polite"
        className="h-4 max-w-full truncate px-4 text-center text-xs/4 text-muted-foreground [@media(max-height:34rem)]:hidden"
      >
        {isFactory
          ? gt`Code tasks · PR, merge queue & task graph`
          : gt`Normal T3 chat · no factory rules`}
      </p>
    </div>
  );
}
