import { ARMORCOAT_FLAKE_COLORS, filterFlakeColors } from "@serviceprolink/shared";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { colors } from "../theme";
import { useRevealFocusedInput } from "./KeyboardScroll";
import { ui } from "./ui";

/** Description, color / flake, and notes for one existing line item. */
export function LineItemFields({
  description,
  color,
  notes,
  editable,
  onChange,
  testID = "line-fields",
}: {
  description: string;
  color: string;
  notes: string;
  editable: boolean;
  onChange: (patch: { description?: string; color?: string; notes?: string }) => void;
  testID?: string;
}) {
  const reveal = useRevealFocusedInput();
  const [colorQuery, setColorQuery] = useState(color);
  // A saved color that is exactly a preset shouldn't hide the other choices.
  const exact = ARMORCOAT_FLAKE_COLORS.some((name) => name.toLowerCase() === colorQuery.trim().toLowerCase());
  const presets = useMemo(() => (exact ? [...ARMORCOAT_FLAKE_COLORS] : filterFlakeColors(colorQuery)), [colorQuery, exact]);

  return (
    <View style={{ marginTop: 8 }} testID={testID}>
      <Text style={ui.hint}>Description</Text>
      <TextInput
        style={[ui.input, { minHeight: 64, textAlignVertical: "top" }]}
        multiline
        editable={editable}
        value={description}
        onChangeText={(text) => onChange({ description: text })}
        placeholder="What this line covers"
        testID={`${testID}-description`}
        onFocus={() => reveal(120)}
      />
      <Text style={ui.hint}>Color / flake</Text>
      <TextInput
        style={ui.input}
        editable={editable}
        value={color}
        onChangeText={(text) => {
          setColorQuery(text);
          onChange({ color: text });
        }}
        placeholder="Flake color or blend"
        testID={`${testID}-color`}
        onFocus={() => reveal(120)}
      />
      {editable ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 6 }} keyboardShouldPersistTaps="handled">
          {presets.map((name) => (
            <Pressable
              key={name}
              onPress={() => {
                setColorQuery(name);
                onChange({ color: name });
              }}
              testID={`${testID}-preset-${name}`}
              style={{
                borderWidth: 1,
                borderColor: color === name ? colors.accent : colors.line,
                backgroundColor: color === name ? colors.tint : colors.panel,
                borderRadius: 999,
                paddingHorizontal: 10,
                paddingVertical: 5,
              }}
            >
              <Text style={ui.hint}>{name}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <Text style={ui.hint}>Notes</Text>
      <TextInput
        style={[ui.input, { minHeight: 64, textAlignVertical: "top" }]}
        multiline
        editable={editable}
        value={notes}
        onChangeText={(text) => onChange({ notes: text })}
        placeholder="Notes for this line (shows on the customer's estimate)"
        testID={`${testID}-notes`}
        onFocus={() => reveal(120)}
      />
    </View>
  );
}

export { ARMORCOAT_FLAKE_COLORS };
