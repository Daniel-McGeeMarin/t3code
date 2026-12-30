import { useLayoutEffect, useRef, useState } from "react";
import { observeResize } from "../../lib/observeResize";

export interface MeasuredEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly live?: boolean;
  readonly dashed?: boolean;
  /** Drawn when the columns stack. Only neighbors are, or a line would run behind a node. */
  readonly stacked: boolean;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
type Boxes = Readonly<Record<string, Box>>;

const sameBoxes = (a: Boxes, b: Boxes) => {
  const ids = Object.keys(b);
  return (
    ids.length === Object.keys(a).length &&
    ids.every((id) => {
      const [before, after] = [a[id], b[id]!];
      return (
        before?.x === after.x &&
        before.y === after.y &&
        before.width === after.width &&
        before.height === after.height
      );
    })
  );
};

/** Node text wraps with the column and the font, so edges follow measured nodes. */
export function useNodeBoxes(nodeKey: string) {
  const canvas = useRef<HTMLDivElement>(null);
  const [boxes, setBoxes] = useState<Boxes>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Node positions exist only in the browser's layout.
  useLayoutEffect(() => {
    const root = canvas.current;
    if (!root) return;
    const listed = new Set(nodeKey.split("\n"));
    const nodes = [...root.querySelectorAll<HTMLElement>("[data-graph-node]")].filter((node) =>
      listed.has(node.dataset.graphNode ?? ""),
    );
    return observeResize([root, ...nodes], () => {
      const next: Record<string, Box> = {};
      for (const node of nodes)
        next[node.dataset.graphNode!] = {
          x: node.offsetLeft,
          y: node.offsetTop,
          width: node.offsetWidth,
          height: node.offsetHeight,
        };
      setBoxes((current) => (sameBoxes(current, next) ? current : next));
    });
  }, [nodeKey]);
  return { canvas, boxes };
}

/** How far a rail sits inside the node it leaves or enters when the columns stack. */
const RAIL = 11;

function edgeGeometry(edge: MeasuredEdge, boxes: Boxes) {
  const from = boxes[edge.from];
  const to = boxes[edge.to];
  if (!from || !to) return null;
  if (to.x >= from.x + from.width) {
    const [x1, y1] = [from.x + from.width, from.y + from.height / 2];
    const [x2, y2] = [to.x - 3, to.y + to.height / 2];
    const bend = (x2 - x1) / 2;
    return {
      line: `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`,
      head: `M${x2 - 6} ${y2 - 4}L${x2} ${y2}L${x2 - 6} ${y2 + 4}`,
      x: (x1 + x2) / 2,
      y: (y1 + y2) / 2,
      across: true,
    };
  }
  // An indented node hangs off a rail, which runs beside its siblings and never behind them.
  if (to.x > from.x + RAIL) {
    const [x1, y1] = [from.x + RAIL, from.y + from.height];
    const [x2, y2] = [to.x - 3, to.y + to.height / 2];
    return {
      line: `M${x1} ${y1}V${y2 - 6}Q${x1} ${y2} ${x1 + 6} ${y2}H${x2}`,
      head: `M${x2 - 4} ${y2 - 3.5}L${x2} ${y2}L${x2 - 4} ${y2 + 3.5}`,
      x: x1,
      y: (y1 + y2) / 2,
      across: false,
    };
  }
  if (from.x > to.x + RAIL) {
    const [x1, y1] = [from.x, from.y + from.height / 2];
    const [x2, y2] = [to.x + RAIL, to.y - 3];
    return {
      line: `M${x1} ${y1}H${x2 + 6}Q${x2} ${y1} ${x2} ${y1 + 6}V${y2}`,
      head: `M${x2 - 3.5} ${y2 - 4}L${x2} ${y2}L${x2 + 3.5} ${y2 - 4}`,
      x: x2,
      y: (y1 + y2) / 2,
      across: false,
    };
  }
  if (!edge.stacked) return null;
  const [x1, y1] = [from.x + from.width / 2, from.y + from.height];
  const [x2, y2] = [to.x + to.width / 2, to.y - 3];
  const bend = (y2 - y1) / 2;
  return {
    line: `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`,
    head: `M${x2 - 4} ${y2 - 6}L${x2} ${y2}L${x2 + 4} ${y2 - 6}`,
    x: (x1 + x2) / 2,
    y: (y1 + y2) / 2,
    across: false,
  };
}

export type DrawnEdge<E extends MeasuredEdge> = E & NonNullable<ReturnType<typeof edgeGeometry>>;

interface EdgeLabel {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly text: string;
}

export function Connectors<E extends MeasuredEdge>({
  edges,
  boxes,
  labels,
}: {
  edges: readonly E[];
  boxes: Boxes;
  labels?: (drawn: readonly DrawnEdge<E>[]) => readonly EdgeLabel[];
}) {
  // Siblings share a rail. A live line covers a quiet one, never the other way around.
  const drawn = edges
    .flatMap((edge): DrawnEdge<E>[] => {
      const geometry = edgeGeometry(edge, boxes);
      return geometry ? [{ ...edge, ...geometry }] : [];
    })
    .sort((a, b) => Number(!!a.live) - Number(!!b.live));
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      <svg className="absolute inset-0 size-full overflow-visible" fill="none">
        {drawn.map((edge) => (
          <g
            key={`${edge.from}>${edge.to}`}
            data-graph-edge={edge.kind}
            className={edge.live ? "stroke-(--incident-live)" : "stroke-(--incident-edge)"}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={edge.line} strokeDasharray={edge.dashed ? "4 5" : undefined} />
            <path d={edge.head} />
          </g>
        ))}
      </svg>
      {labels?.(drawn).map(({ key, x, y, text }) => (
        <span
          key={key}
          className="absolute -translate-1/2 bg-(--incident-ground) px-1 text-2xs/4 whitespace-nowrap text-secondary-label"
          style={{ left: x, top: y }}
        >
          {text}
        </span>
      ))}
    </div>
  );
}
