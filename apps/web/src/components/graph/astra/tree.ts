// oxlint-disable t3code/no-untranslated-copy -- The Astra skin intentionally ships English copy outside the shared translation catalogs.
import {
  graphLayers,
  type GraphFilter,
  type Task,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import type { GraphSkinProps } from "../graphSkin";

// Cards without a visible counterpart can pack into the free space below the tree.
export function partitionGraph(
  { data, index }: GraphSkinProps,
  filter: GraphFilter,
  nesting: TaskNesting,
) {
  const layers = graphLayers(data, index, filter, nesting);
  const tasks = (band: "parked" | "completed" | "frontier") =>
    layers.find((layer) => layer.band === band)?.rows.flat() ?? [];
  const frontier = tasks("frontier");
  const blocked = layers.find((layer) => layer.band === "blocked")?.rows ?? [];
  const open = new Set([...frontier, ...blocked.flat()].map((node) => node.id));
  const links = nesting.graph.edges.filter(
    (edge) => edge.kind === "blocks" && open.has(edge.from) && open.has(edge.to),
  );
  const connected = new Set(links.flatMap(({ from, to }) => [from, to]));
  const ready = frontier.filter((node) => connected.has(node.id));
  const lanes = [
    { title: "Frontier", tasks: ready, band: "frontier" },
    ...blocked.map((level, depth) => ({
      title: depth ? `Blocked · Level ${depth + 1}` : "Blocked",
      tasks: level.filter((node) => connected.has(node.id)),
      band: "blocked",
    })),
  ].filter((lane) => lane.tasks.length);
  const groups = [
    { title: ready.length ? "Also ready" : "Frontier", tasks: frontier, band: "frontier" },
    { title: "Blocked elsewhere", tasks: blocked.flat(), band: "blocked" },
    { title: "Parked", tasks: tasks("parked"), band: "parked" },
    { title: "Completed", tasks: tasks("completed").reverse(), band: "completed" },
  ].map((group) => ({ ...group, tasks: group.tasks.filter((node) => !connected.has(node.id)) }));
  return { lanes, groups: groups.filter((g) => g.tasks.length), links };
}

const GUTTER = 54;
const GAP = 14;
export const FACE = 118;
export const CHILD = 48;
type Position = { node: Task; x: number; y: number; lane: number };

export function placeTree(
  { lanes, links }: ReturnType<typeof partitionGraph>,
  nesting: TaskNesting,
  width: number,
) {
  const count = lanes.length;
  const cardWidth = Math.max(
    282,
    Math.min(370, Math.floor((width + GUTTER) / Math.max(1, count)) - GUTTER),
  );
  const positions = new Map<string, Position>();
  const headers = [];
  let height = 0;
  for (const [lane, section] of lanes.entries()) {
    const x = lane * (cardWidth + GUTTER);
    headers.push({ ...section, x });
    const ranked = section.tasks.map((node) => {
      const parents = (nesting.graph.incoming.get(node.id) ?? [])
        .filter((edge) => edge.kind === "blocks")
        .map((edge) => positions.get(edge.from))
        .filter((pos) => pos !== undefined);
      const anchor = parents.length
        ? parents.reduce((sum, pos) => sum + pos.y, 0) / parents.length
        : 0;
      return { node, anchor };
    });
    let next = 52;
    for (const { node, anchor } of ranked.sort((a, b) => a.anchor - b.anchor)) {
      const y = Math.max(next, Math.round(anchor));
      positions.set(node.id, { node, x, y, lane });
      next = y + FACE + (nesting.subtasks.get(node.id)?.length ?? 0) * CHILD + GAP;
    }
    height = Math.max(height, next);
  }
  const paths = links.map(({ from, to }) => {
    const a = positions.get(from)!;
    const b = positions.get(to)!;
    const x = a.x + cardWidth;
    const y = a.y + FACE / 2;
    const end = b.x - 2;
    const bottom = b.y + FACE / 2;
    // A long link crosses above the cards. Never run a wire through a task between its ends.
    const path =
      b.lane === a.lane + 1
        ? `M${x} ${y} C${x + 38} ${y} ${end - 38} ${bottom} ${end - 7} ${bottom} H${end}`
        : `M${x} ${y} h9 q8 0 8 -8 V49 q0 -8 -8 -8 H${end - 25} q8 0 8 8 V${bottom - 8} q0 8 8 8 H${end}`;
    return { from, to, key: JSON.stringify([from, to]), path, x, y, end, bottom };
  });
  return {
    headers,
    positions,
    paths,
    height,
    cardWidth,
    width: Math.max(0, count * (cardWidth + GUTTER) - GUTTER),
  };
}
