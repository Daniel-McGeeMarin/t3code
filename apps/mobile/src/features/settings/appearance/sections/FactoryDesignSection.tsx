import { useAtomValue } from "@effect/atom-react";
import {
  factoryUiVariantOption,
  factoryUiVariants,
} from "@t3tools/client-runtime/state/factory-ui-variant";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../../../components/ui/AppText";
import { SegmentedControl } from "../../../../components/ui/SegmentedControl";
import { factoryUiVariantAtom, saveMobilePreferences } from "../../../../state/preferences";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { SettingsSection } from "../../components/SettingsSection";

export function FactoryDesignSection() {
  const gt = useGT();
  const variant = useAtomValue(factoryUiVariantAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  return (
    <SettingsSection title={gt`Factory UI design`}>
      <View className="gap-3 p-4">
        <SegmentedControl
          variant="card"
          options={factoryUiVariants.map(({ value, name, shortName }) => ({
            value,
            label: shortName,
            accessibilityLabel: name,
          }))}
          selected={variant}
          onSelect={(factoryUiVariant) => void savePreferences({ factoryUiVariant })}
        />
        <Text className="text-sm leading-5 text-foreground-muted">
          {factoryUiVariantOption(variant).mobileDescription}
        </Text>
      </View>
    </SettingsSection>
  );
}
