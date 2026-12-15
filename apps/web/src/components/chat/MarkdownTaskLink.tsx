import { useAtomValue } from "@effect/atom-react";
import { Link, useRouter } from "@tanstack/react-router";
import { phaseLabel } from "@t3tools/client-runtime/state/task-graph";
import { taskLinkIcon } from "@t3tools/client-runtime/state/taskLinks";
import { formatTaskLink } from "@t3tools/shared/taskLinks";
import { useMessages } from "gt-react";
import {
  CheckCircle2Icon,
  CircleDashedIcon,
  CircleDotIcon,
  LockIcon,
  TargetIcon,
} from "lucide-react";

import { defaultGraphEnvironmentAtom, taskLinks } from "../../state/focus";
import { textDirection } from "../../textDirection";
import { ContextChip, ContextChipLabel } from "../ContextChip";

const icons = {
  "circle-check": CheckCircle2Icon,
  "circle-dot": CircleDotIcon,
  "circle-dashed": CircleDashedIcon,
  lock: LockIcon,
  target: TargetIcon,
};

export function MarkdownTaskLink({ nodeId, label }: { nodeId: string; label: string | null }) {
  const router = useRouter();
  const messages = useMessages();
  const environmentId = useAtomValue(defaultGraphEnvironmentAtom);
  const task = useAtomValue(taskLinks.task(nodeId));
  const text = task?.label || label || nodeId;
  const title = task
    ? `${task.title} · ${phaseLabel(task.phase, messages)} · ${nodeId}`
    : label
      ? `${label} · ${nodeId}`
      : nodeId;
  const icon = taskLinkIcon(task?.phase);
  const Icon = icons[icon];
  return (
    <ContextChip
      kind="thread"
      render={
        <Link
          to="/graph"
          search={{ env: environmentId ?? undefined, node: nodeId }}
          state={{
            graphOrigin: router.state.location.state.__TSR_index,
            graphReturnOnEscape: true,
          }}
          draggable={false}
        />
      }
      title={title}
      data-markdown-copy={formatTaskLink(nodeId, text)}
      className="bg-current/5 px-1 py-px no-underline hover:bg-current/10"
    >
      <Icon
        aria-hidden
        className={
          icon === "circle-check"
            ? "text-success-foreground"
            : icon === "circle-dot"
              ? "text-info-foreground"
              : "text-muted-foreground"
        }
      />
      <ContextChipLabel dir={textDirection(text)}>{text}</ContextChipLabel>
    </ContextChip>
  );
}
