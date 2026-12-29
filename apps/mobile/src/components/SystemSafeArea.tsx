import type { ReactNode } from "react";
import { Platform, SafeAreaView, View, type StyleProp, type ViewStyle } from "react-native";

/**
 * Keeps content clear of the phone's system bars (Android navigation bar, 3-button or gesture, and the status bar).
 *
 * React Native's public SafeAreaView is a plain View on Android, so on edge-to-edge Android the bottom tab bar
 * ended up under the navigation buttons. Android uses the native inset view from SystemSafeArea.android.tsx.
 * Web and iOS stay on the public APIs so the Expo web bundle never imports React Native internals.
 */
type Props = { children?: ReactNode; style?: StyleProp<ViewStyle> };

export function SystemSafeArea({ children, style }: Props) {
  if (Platform.OS === "ios") return <SafeAreaView style={style}>{children}</SafeAreaView>;
  return <View style={style}>{children}</View>;
}
