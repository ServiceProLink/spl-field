import { ARMORCOAT_FLAKE_COLORS } from "@serviceprolink/shared";
import { useState } from "react";
import { View } from "react-native";
import { Text, TextInput } from "../i18n";
import { useRevealFocusedInput } from "./KeyboardScroll";
import { ui } from "./ui";
import { OptionPicker } from "./OptionPicker";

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
        <OptionPicker
          label="Flake color"
          options={ARMORCOAT_FLAKE_COLORS.map((name) => ({ id: name, label: name }))}
          value={(ARMORCOAT_FLAKE_COLORS as readonly string[]).includes(color) ? color : null}
          onChange={(name) => { if (!name) return; setColorQuery(name); onChange({ color: name }); }}
          allowEmpty={false}
          emptyLabel="Pick a flake color"
          testID={`${testID}-preset`}
        />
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
