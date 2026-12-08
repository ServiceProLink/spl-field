import type { ReactNode } from "react";
import { Platform, SafeAreaView, UIManager, View, type StyleProp, type ViewStyle } from "react-native";

/**
 * Keeps content clear of the phone's system bars (Android navigation bar, 3-button or gesture, and the status bar).
 *
 * React Native's public SafeAreaView is a plain View on Android, so on edge-to-edge Android the bottom tab bar
 * ended up under the navigation buttons. React Native does ship an Android SafeAreaView ("RCTSafeAreaView") that
 * applies the real window insets as padding; it is only reachable through the internal module below.
 * No new native module is needed, so this can go out as an over-the-air update.
 */
type Props = { children?: ReactNode; style?: StyleProp<ViewStyle> };

let androidNative: React.ComponentType<Props> | null | undefined;
function androidSafeArea(): React.ComponentType<Props> | null {
  if (androidNative !== undefined) return androidNative;
  androidNative = null;
  try {
    if (UIManager.hasViewManagerConfig("RCTSafeAreaView")) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require("react-native/src/private/components/safeareaview/SafeAreaView_INTERNAL_DO_NOT_USE");
      androidNative = (mod?.default ?? mod) as React.ComponentType<Props>;
    }
  } catch {
    androidNative = null;
  }
  return androidNative;
}

export function SystemSafeArea({ children, style }: Props) {
  if (Platform.OS === "ios") return <SafeAreaView style={style}>{children}</SafeAreaView>;
  if (Platform.OS === "android") {
    const Native = androidSafeArea();
    if (Native) return <Native style={style}>{children}</Native>;
  }
  return <View style={style}>{children}</View>;
}
