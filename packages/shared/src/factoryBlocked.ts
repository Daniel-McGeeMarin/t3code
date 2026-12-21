interface Turn {
  readonly role: string;
  readonly turnSeq?: number;
}

interface FactoryWait {
  readonly state: string;
  readonly inLineup?: boolean;
  readonly autonomy?: string | undefined;
  readonly autoStart?: boolean;
  readonly starterTurn?: string | null;
  readonly turns?: readonly Turn[];
  readonly activeAgent?: Turn | null;
  readonly isEmergency?: boolean;
  readonly deliveryStage?: string | null;
  readonly deliveryIntentId?: string | null;
  readonly mergedSha?: string | null;
  readonly prUrl?: string | null;
  readonly prNumber?: number | null;
  readonly blockingDownstreamCount?: number | undefined;
  readonly blocksDownstream?: boolean;
  readonly stage?: string | null | undefined;
  readonly phase?: string | null | undefined;
}

const progressedRoles = new Set(["execute", "repair", "rollout", "review", "emergency"]);

function hasProgressedPastPlanning(task: FactoryWait) {
  const { turns, activeAgent, stage, phase } = task;
  if (turns?.some((turn) => progressedRoles.has(turn.role))) return true;
  if (
    activeAgent &&
    progressedRoles.has(activeAgent.role) &&
    !turns?.some((turn) => (turn.turnSeq ?? 0) > (activeAgent.turnSeq ?? 0))
  )
    return true;
  return (
    !turns?.length &&
    (stage === "review" ||
      stage === "shipping" ||
      phase === "ready_for_review" ||
      phase === "proving")
  );
}

/** A human plan can start automatically. Only autonomy describes who owns the next step. */
export function isUnexpectedlyBlockedTask(task: FactoryWait): boolean {
  if (task.inLineup || task.state !== "waiting_human") return false;
  return (
    task.autonomy === "auto" ||
    task.isEmergency === true ||
    task.blocksDownstream === true ||
    (task.blockingDownstreamCount ?? 0) > 0 ||
    task.deliveryStage != null ||
    !!task.deliveryIntentId?.trim() ||
    !!task.mergedSha?.trim() ||
    !!task.prUrl?.trim() ||
    (task.prNumber ?? 0) > 0 ||
    hasProgressedPastPlanning(task)
  );
}
