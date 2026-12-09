import type { SignatureStroke } from "@serviceprolink/shared";
import { useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, StyleSheet, View } from "react-native";
import { Text } from "../i18n";
import Svg, { Polyline } from "react-native-svg";
import { colors, fonts } from "../theme";

export function SignaturePad({ onChange }: { onChange: (strokes: SignatureStroke[]) => void }) {
  const strokesRef = useRef<SignatureStroke[]>([]);
  const liveRef = useRef<SignatureStroke | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [renderStrokes, setRenderStrokes] = useState<SignatureStroke[]>([]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (event) => {
          const point = { x: event.nativeEvent.locationX, y: event.nativeEvent.locationY };
          liveRef.current = { points: [point, point] };
          setRenderStrokes([...strokesRef.current, liveRef.current]);
        },
        onPanResponderMove: (event) => {
          if (!liveRef.current) return;
          liveRef.current = {
            points: [...liveRef.current.points, { x: event.nativeEvent.locationX, y: event.nativeEvent.locationY }],
          };
          setRenderStrokes([...strokesRef.current, liveRef.current]);
        },
        onPanResponderRelease: () => {
          if (liveRef.current && liveRef.current.points.length > 1) {
            strokesRef.current = [...strokesRef.current, liveRef.current];
          }
          liveRef.current = null;
          setRenderStrokes([...strokesRef.current]);
          onChangeRef.current(strokesRef.current);
        },
      }),
    [],
  );

  function clear() {
    strokesRef.current = [];
    liveRef.current = null;
    setRenderStrokes([]);
    onChangeRef.current([]);
  }

  return (
    <View>
      <View style={styles.pad} {...pan.panHandlers}>
        <Svg width="100%" height="160">
          {renderStrokes.map((stroke, index) => (
            <Polyline
              key={`${index}-${stroke.points.length}`}
              points={stroke.points.map((point) => `${point.x},${point.y}`).join(" ")}
              fill="none"
              stroke={colors.ink}
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        </Svg>
        {renderStrokes.length === 0 ? <Text style={styles.placeholder}>Customer signs here</Text> : null}
      </View>
      <Pressable onPress={clear}>
        <Text style={styles.clear}>Clear signature</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  pad: {
    marginTop: 8,
    height: 160,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
    backgroundColor: colors.panel,
    overflow: "hidden",
  },
  placeholder: {
    position: "absolute",
    top: 68,
    left: 0,
    right: 0,
    textAlign: "center",
    color: colors.muted,
    fontFamily: fonts.body,
  },
  clear: { color: colors.accentText, fontFamily: fonts.bold, marginTop: 6 },
});
