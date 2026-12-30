import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Pressable, StyleSheet, View, type TextInputProps } from "react-native";
import { TextInput } from "../i18n";
import { colors, fonts } from "../theme";

/** Password field with a show/hide eye. Hidden by default. */
export function PasswordField({
  value,
  onChangeText,
  testID,
  onFocus,
  onSubmitEditing,
  textContentType = "password",
  autoComplete = "password",
  placeholder,
}: {
  value: string;
  onChangeText: (value: string) => void;
  testID: string;
  onFocus?: TextInputProps["onFocus"];
  onSubmitEditing?: TextInputProps["onSubmitEditing"];
  textContentType?: TextInputProps["textContentType"];
  autoComplete?: TextInputProps["autoComplete"];
  placeholder?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <View style={styles.wrap}>
      <TextInput
        testID={testID}
        style={styles.input}
        value={value}
        onChangeText={onChangeText}
        onFocus={onFocus}
        onSubmitEditing={onSubmitEditing}
        secureTextEntry={!visible}
        textContentType={textContentType}
        autoComplete={autoComplete}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
      />
      <Pressable
        testID={`${testID}-toggle`}
        onPress={() => setVisible((on) => !on)}
        accessibilityRole="button"
        accessibilityLabel={visible ? "Hide password" : "Show password"}
        accessibilityState={{ selected: visible }}
        hitSlop={8}
        style={styles.toggle}
      >
        <Ionicons name={visible ? "eye-off" : "eye"} size={22} color={colors.ink} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "relative", marginBottom: 12 },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, paddingRight: 48, fontSize: 16, fontFamily: fonts.body, color: colors.ink },
  toggle: { position: "absolute", right: 4, top: 0, bottom: 0, width: 44, alignItems: "center", justifyContent: "center" },
});
