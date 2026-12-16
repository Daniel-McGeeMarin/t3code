import { useGT } from "gt-react";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { GRAPH_SKIN_IDS, isGraphSkinId, type GraphSkinId } from "./graphSkin";

const SKIN_LABELS: Record<GraphSkinId, string> = {
  original: "Original",
  originalPlus: "Original+",
  fable: "Fable",
  astra: "Astra",
};

export function GraphSkinSelect({
  skin,
  onSelectSkin,
  className,
}: {
  skin: GraphSkinId;
  onSelectSkin: (skin: GraphSkinId) => void;
  className?: string;
}) {
  const gt = useGT();
  return (
    <Select
      value={skin}
      onValueChange={(value) => {
        if (isGraphSkinId(value) && value !== skin) onSelectSkin(value);
      }}
    >
      <SelectTrigger
        size="compact"
        variant="default"
        aria-label={gt`Graph skin`}
        data-graph-skin-select=""
        className={className ?? "w-auto min-w-24 shrink-0"}
      >
        <SelectValue>{SKIN_LABELS[skin]}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end">
        {GRAPH_SKIN_IDS.map((id) => (
          <SelectItem key={id} value={id} data-graph-skin={id}>
            {SKIN_LABELS[id]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
