import { EnvironmentId, ThreadId, type FactoryOpsAction, type FocusItem } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import { useThreadDecision } from "./useThreadDecision";

const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat") };
const request: FocusItem = {
  ...thread,
  kind: "review_budget",
  source: "threads",
  title: "Ready for review",
  id: "review",
  revision: "rev",
  recommendation: "",
  consequenceOfDelay: "Reviews are paused.",
  incidentId: null,
  deadlineAt: null,
  options: [
    { id: "finish", label: "Ship & settle", recommended: true, requireReason: false },
    { id: "continue", label: "Another round", recommended: false, requireReason: false },
    { id: "park", label: "Park", recommended: false, requireReason: false },
  ],
};

it.each(["finish", "continue", "park"])(
  "starts collapsed and submits the mobile review action %s once",
  async (id) => {
    const answers: FactoryOpsAction[] = [];
    let panel!: ReturnType<typeof useThreadDecision>;
    function Harness({ enabled }: { enabled: boolean }) {
      const current = useThreadDecision(request, enabled, async (input) => {
        answers.push(input);
        return AsyncResult.success(thread);
      });
      useLayoutEffect(() => {
        panel = current;
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() => root.render(<Harness enabled={false} />));
    expect(panel.expanded).toBe(false);
    expect(panel.quickActions.map((a) => a.label)).toEqual(["Ship & settle", "Park"]);
    const option = panel.options.find((o) => o.id === id)!;
    await act(async () => {
      await panel.choose(option);
    });
    act(() => root.render(<Harness enabled />));
    act(panel.toggle);
    expect(panel.expanded).toBe(true);
    expect(panel.quickActions).toEqual([]);
    expect(panel.options.map((o) => o.label)).toEqual(["Ship & settle", "Another round", "Park"]);
    expect(answers).toEqual([]);
    await act(async () => {
      await Promise.all([panel.choose(option), panel.choose(option)]);
    });
    expect(answers).toEqual([{ ...thread, id: "review", revision: "rev", optionId: id }]);
    expect(panel.state).toBe("saved");
    expect(panel.quickActions).toEqual([]);
  },
);
