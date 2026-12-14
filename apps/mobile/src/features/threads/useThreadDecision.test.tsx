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
  title: "Review cap",
  id: "review",
  revision: "rev",
  recommendation: "",
  consequenceOfDelay: "Reviews are paused.",
  incidentId: null,
  deadlineAt: null,
  options: [
    { id: "finish", label: "Wrap up & settle", recommended: true, requireReason: false },
    { id: "park", label: "Snooze / Park", recommended: false, requireReason: false },
    { id: "allow_one", label: "Allow 1 extra review", recommended: false, requireReason: false },
  ],
};

it("starts collapsed, toggles the full mobile review, and submits a quick action only once", async () => {
  const answers: FactoryOpsAction[] = [];
  let panel!: ReturnType<typeof useThreadDecision>;
  function Probe({ enabled }: { enabled: boolean }) {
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
  act(() => root.render(<Probe enabled={false} />));
  expect(panel.expanded).toBe(false);
  expect(panel.quickActions.map((a) => a.label)).toEqual(["Wrap up", "Park"]);
  const park = panel.quickActions[1]!.option;
  await act(async () => {
    await panel.choose(park);
  });
  act(() => root.render(<Probe enabled />));
  act(panel.toggle);
  expect(panel.expanded).toBe(true);
  expect(panel.quickActions).toEqual([]);
  act(panel.toggle);
  expect(panel.expanded).toBe(false);
  expect(answers).toEqual([]);
  await act(async () => {
    await Promise.all([panel.choose(park), panel.choose(park)]);
  });
  expect(answers).toEqual([{ ...thread, id: "review", revision: "rev", optionId: "park" }]);
  expect(panel.quickActions).toEqual([]);
});
