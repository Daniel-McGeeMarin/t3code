import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { lazy, Suspense } from "react";

const ChatMarkdown = lazy(() => import("../ChatMarkdown"));

export function TaskMarkdown({
  text,
  environmentId,
  compact = false,
}: {
  text: string;
  environmentId: EnvironmentId;
  compact?: boolean;
}) {
  return (
    <div dir="auto" className="min-w-0 max-w-full">
      <Suspense fallback={<div className="wrap-anywhere">{text}</div>}>
        <ChatMarkdown
          text={text}
          cwd={undefined}
          environmentId={environmentId}
          parseRawHtml={false}
          headingLevelOffset={3}
          className={
            compact
              ? "text-xs leading-relaxed text-inherit [&_:is(h1,h2,h3)]:text-sm!"
              : "text-sm leading-relaxed [&_:is(h1,h2,h3)]:text-base!"
          }
        />
      </Suspense>
    </div>
  );
}
