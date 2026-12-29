import type { ReactNode } from "react";
import { UIManager, View, type StyleProp, type ViewStyle } from "react-native";

/**
 * Android edge-to-edge: apply the real window insets so the tab bar sits above the system navigation buttons.
 * This file is Android-only. Web and iOS use SystemSafeArea.tsx.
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
  const Native = androidSafeArea();
  if (Native) return <Native style={style}>{children}</Native>;
  return <View style={style}>{children}</View>;
}
