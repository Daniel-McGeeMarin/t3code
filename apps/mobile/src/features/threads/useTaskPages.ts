import {
  nextTaskPage,
  receiveTaskPage,
  taskPageRequest,
} from "@t3tools/client-runtime/state/task-graph";
import type { FactorySearchTasksInput } from "@t3tools/contracts/factory";
import { useState } from "react";

import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";

/**
 * Pages through a Factory task search, keeping the pages already read. A `null` start asks the
 * server for nothing, so a collapsed shelf costs no request.
 */
export function useTaskPages(input: FactorySearchTasksInput, start: string | null = "") {
  const [state, set] = useState(() => taskPageRequest(input, start));
  const request = taskPageRequest(input, start, state);
  const { cursor } = request;
  const result = useEnvironmentQuery(
    cursor === null
      ? null
      : focusEnvironment.searchTasks({
          environmentId: input.environmentId,
          input: { ...input, ...(cursor ? { cursor } : {}) },
        }),
  );
  const current = receiveTaskPage(request, result.data);
  if (current !== state) set(current);
  const next = nextTaskPage(current);
  return {
    ...current.shown,
    error: result.error,
    loading: result.isPending,
    more: next ? () => set(next) : null,
    retry: result.refresh,
  };
}
