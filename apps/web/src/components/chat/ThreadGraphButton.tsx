import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { WorkflowIcon } from "lucide-react";
import { defaultGraphEnvironmentAtom } from "../../state/focus";
import { warmFactoryTask } from "../../state/threadPrefetch";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function ThreadGraphButton({ nodeId }: { nodeId: string }) {
  const gt = useGT();
  const router = useRouter();
  const preferredEnvironmentId = useAtomValue(defaultGraphEnvironmentAtom);
  return (
    <SharedTooltipTrigger
      label={gt`Open in Graph`}
      render={
        <Button
          variant="ghost-muted"
          size="icon-xs"
          onPointerEnter={() => warmFactoryTask(preferredEnvironmentId, nodeId)}
          onFocus={() => warmFactoryTask(preferredEnvironmentId, nodeId)}
          onClick={() =>
            void router.navigate({
              to: "/graph",
              search: { node: nodeId },
              state: { graphOrigin: router.state.location.state.__TSR_index },
            })
          }
          aria-label={gt`Open in Graph`}
        />
      }
    >
      <WorkflowIcon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}
