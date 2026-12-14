import { T, useGT, Var } from "gt-react";
import { useEffect, useState } from "react";

import type { CapsuleItem, FactoryResult, ThreadCapsule } from "../../lib/factoryApi";
import { Badge } from "../ui/badge";
import { Spinner } from "../ui/spinner";

export type CapsuleLoader = (
  threadId: string,
  signal?: AbortSignal,
) => Promise<FactoryResult<ThreadCapsule>>;

/** The capsule for `threadId`, or null while it loads. Reading it never opens the thread. */
export function useThreadCapsule(
  threadId: string | null,
  load: CapsuleLoader,
): FactoryResult<ThreadCapsule> | null {
  const [loaded, setLoaded] = useState<{
    readonly threadId: string;
    readonly result: FactoryResult<ThreadCapsule>;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the capsule of the thread on screen from the server
  useEffect(() => {
    if (threadId === null) return;
    const controller = new AbortController();
    void load(threadId, controller.signal).then((result) => {
      if (!controller.signal.aborted) setLoaded({ threadId, result });
    });
    return () => controller.abort();
  }, [threadId, load]);
  return loaded !== null && loaded.threadId === threadId ? loaded.result : null;
}

function CapsuleList(props: {
  readonly title: string;
  readonly items: ReadonlyArray<CapsuleItem>;
  readonly tone?: "binding";
}) {
  if (props.items.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h4 className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
        {props.title}
        <span className="tabular-nums">{props.items.length}</span>
      </h4>
      <ul className="flex flex-col gap-1">
        {props.items.map((item) => (
          <li
            key={item.id}
            className={
              props.tone === "binding"
                ? "border-l-2 border-warning/60 pl-2 text-xs text-foreground"
                : "border-l-2 border-border pl-2 text-xs text-foreground/80"
            }
          >
            {item.text}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A thread's Living Charter and what binds it, from the capsule alone. */
export function ThreadCapsuleBody(props: { readonly result: FactoryResult<ThreadCapsule> | null }) {
  const gt = useGT();
  const { result } = props;
  if (result === null) {
    return (
      <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
        <Spinner />
        <T>Loading capsule</T>
      </div>
    );
  }
  if (result.status !== "ok") {
    return (
      <p className="text-xs text-muted-foreground" data-capsule-state={result.status}>
        {result.status === "failed" ? (
          <T>
            Capsule did not load: <Var>{result.message}</Var>
          </T>
        ) : (
          <T>This thread has no capsule yet.</T>
        )}
      </p>
    );
  }
  const capsule = result.data;
  const empty =
    capsule.latestCharter === null &&
    capsule.bindingConstraints.length === 0 &&
    capsule.advisoryItems.length === 0 &&
    capsule.openLoops.length === 0 &&
    capsule.artifacts.length === 0;
  if (empty) {
    return (
      <p className="text-xs text-muted-foreground" data-capsule-state="empty">
        <T>No charter, constraints or open loops recorded for this thread.</T>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-capsule-state="ok">
      {capsule.latestCharter !== null ? (
        <section className="flex flex-col gap-1">
          <h4 className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
            <T>Living Charter</T>
            <Badge variant="outline" size="sm">
              {`v${capsule.charterVersion}`}
            </Badge>
          </h4>
          <p className="text-xs whitespace-pre-wrap text-foreground">{capsule.latestCharter}</p>
        </section>
      ) : null}
      <CapsuleList
        title={gt`Binding constraints`}
        items={capsule.bindingConstraints}
        tone="binding"
      />
      <CapsuleList title={gt`Open loops`} items={capsule.openLoops} />
      <CapsuleList title={gt`Advisory`} items={capsule.advisoryItems} />
      <CapsuleList title={gt`Artifacts`} items={capsule.artifacts} />
    </div>
  );
}
