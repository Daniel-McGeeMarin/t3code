import { directionalTaskChain, type GraphIndex } from "@t3tools/client-runtime/state/task-graph";

const mark = (element: HTMLElement | SVGElement, name: string, value: string | null) => {
  if ((element.getAttribute(name) ?? null) === value) return;
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
};

/**
 * Lights what a task waits on and what it unlocks, straight on the DOM.
 * Tracing follows the pointer, so it must not cost a React render: only the cards and links
 * on the traced path are touched, and nothing is laid out again.
 */
export function paintTrace(root: HTMLElement | null, graph: GraphIndex, id: string | null) {
  if (!root) return;
  const chain = directionalTaskChain(graph, id);
  const up = chain.upstreamNodes;
  const down = chain.downstreamNodes;
  const traced = id !== null && up.size + down.size > 0;
  for (const element of root.querySelectorAll<HTMLElement>("[data-trace-node]")) {
    const node = element.dataset.traceNode!;
    mark(
      element,
      "data-spot",
      !traced ? null : node === id ? "focus" : up.has(node) ? "up" : down.has(node) ? "down" : null,
    );
  }
  for (const element of root.querySelectorAll<SVGElement>("[data-link-from]")) {
    const from = element.dataset.linkFrom!;
    const to = element.dataset.linkTo!;
    mark(
      element,
      "data-lit",
      !traced
        ? null
        : up.has(from) && (to === id || up.has(to))
          ? "up"
          : down.has(to) && (from === id || down.has(from))
            ? "down"
            : null,
    );
  }
}

/** The card under the pointer, or null between cards. */
export function tracedCard(target: EventTarget | null) {
  return target instanceof Element
    ? (target.closest<HTMLElement>("[data-trace-node]")?.dataset.traceNode ?? null)
    : null;
}
