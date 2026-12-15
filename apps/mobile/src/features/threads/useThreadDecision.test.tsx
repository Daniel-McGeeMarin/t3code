import { EnvironmentId, ThreadId, type FactoryOpsAction, type FocusItem } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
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

it.each(["finish", "continue", "park", "work"])(
  "starts collapsed and submits the mobile stage action %s once",
  async (id) => {
    const plan = id === "work";
    const prompt: FocusItem = plan
      ? {
          ...request,
          id: "plan",
          title: "Plan",
          kind: "send_to_work",
          options: [{ id: "work", label: "Send to work", recommended: true, requireReason: false }],
        }
      : request;
    const answers: FactoryOpsAction[] = [];
    let panel!: ReturnType<typeof useThreadDecision>;
    function Harness({ enabled }: { enabled: boolean }) {
      const current = useThreadDecision(prompt, enabled, async (input) => {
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
    const labels = plan ? ["Send to work"] : ["Ship & settle", "Another round", "Park"];
    expect(panel.quickActions.map((a) => a.label)).toEqual(labels);
    const option = panel.options.find((o) => o.id === id)!;
    await act(async () => {
      await panel.choose(option);
    });
    act(() => root.render(<Harness enabled />));
    act(panel.toggle);
    expect(panel.expanded).toBe(!plan);
    expect(panel.quickActions.map((a) => a.label)).toEqual(plan ? labels : []);
    expect(panel.options.map((o) => o.label)).toEqual(labels);
    expect(answers).toEqual([]);
    await act(async () => {
      await Promise.all([panel.choose(option), panel.choose(option)]);
    });
    expect(answers).toEqual([{ ...thread, id: prompt.id, revision: "rev", optionId: id }]);
    expect(panel.state).toBe("saved");
    expect(panel.quickActions).toEqual([]);
  },
);

it.each(["work", "finish", "continue", "park"])(
  "attaches a mobile draft to %s only after a successful answer",
  async (id) => {
    const prompt: FocusItem =
      id === "work"
        ? {
            ...request,
            kind: "send_to_work",
            options: [{ id, label: "Send to work", recommended: true, requireReason: false }],
          }
        : request;
    const answers: FactoryOpsAction[] = [];
    const submitted: string[] = [];
    const text = "  Keep the mobile checks.  ";
    let panel!: ReturnType<typeof useThreadDecision>;
    function Harness() {
      const current = useThreadDecision(
        prompt,
        true,
        async (input) => {
          answers.push(input);
          return answers.length === 1
            ? AsyncResult.failure(Cause.fail("offline"))
            : AsyncResult.success(thread);
        },
        { text, onSubmitted: (value) => submitted.push(value) },
      );
      useLayoutEffect(() => {
        panel = current;
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() => root.render(<Harness />));
    expect(panel.quickActions.map((a) => a.label)).toEqual(
      id === "work" ? ["Send & start work"] : ["Send & ship", "Send & replan", "Park"],
    );
    const option = panel.options.find((o) => o.id === id)!;
    await act(async () => {
      await panel.choose(option);
    });
    expect(submitted).toEqual([]);
    expect(panel.error).toBeTruthy();
    await act(async () => {
      await panel.choose(option);
    });
    expect(answers).toEqual(
      Array.from({ length: 2 }, () => ({
        ...thread,
        id: prompt.id,
        revision: "rev",
        optionId: id,
        ...(id === "park" ? {} : { note: text.trim() }),
      })),
    );
    expect(submitted).toEqual(id === "park" ? [] : [text]);
  },
);
