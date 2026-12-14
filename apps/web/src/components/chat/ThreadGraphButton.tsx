import { useRouter } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { WorkflowIcon } from "lucide-react";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function ThreadGraphButton({
  environmentId,
  nodeId,
}: {
  environmentId: EnvironmentId;
  nodeId: string;
}) {
  const gt = useGT();
  const router = useRouter();
  return (
    <SharedTooltipTrigger
      label={gt`Open in Graph`}
      render={
        <Button
          variant="ghost-muted"
          size="icon-xs"
          onClick={() =>
            void router.navigate({
              to: "/graph",
              search: { env: environmentId, node: nodeId },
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
