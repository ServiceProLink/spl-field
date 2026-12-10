import { useEffect, useRef, useState, type RefObject } from "react";
import { Dimensions, Keyboard, Platform } from "react-native";
import { keyboardOverlap } from "@serviceprolink/shared";

/**
 * Keeps a bottom-pinned message box (team chat, Ask) above the keyboard (Dec 10 2026, Jamie Tech on a Galaxy Fold:
 * "the keyboard covers what you're typing").
 *
 * Android 15+ draws the app edge to edge and does not shrink the window for the keyboard, so `KeyboardAvoidingView`
 * with no behavior (the old code) did nothing there. This measures how far the keyboard overlaps the bottom of
 * `container`, and returns that many points of bottom padding. If the window does resize (older Android, iOS, web),
 * the container already ends above the keyboard, the overlap is 0, and nothing is added twice.
 *
 * `onShown` runs a moment after the keyboard opens (use it to keep a message list scrolled to the newest message).
 */
export function useKeyboardLift(container: RefObject<any>, onShown?: () => void): number {
  const [lift, setLift] = useState(0);
  const callback = useRef(onShown);
  callback.current = onShown;

  useEffect(() => {
    // iOS: keyboardWillChangeFrame also fires when the keyboard changes height while open (predictive bar, emoji, iPad
    // docked/undocked) and when it hides (screenY = bottom of the screen, so the overlap is 0). Android is unchanged.
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillChangeFrame" : "keyboardDidShow", (event) => {
      // iPad floating keyboard: it does not sit at the bottom of the screen and covers nothing of the message box.
      if (Platform.OS === "ios" && event.endCoordinates.width < Dimensions.get("window").width - 1) {
        setLift(0);
        return;
      }
      const measure = () => {
        const node = container.current;
        if (!node?.measureInWindow) return;
        node.measureInWindow((_x: number, y: number, _w: number, h: number) => {
          setLift(keyboardOverlap(y, h, event.endCoordinates.screenY));
          setTimeout(() => callback.current?.(), 60);
        });
      };
      // Android reports the keyboard after the window has settled; measure once now and once after a resize had time to happen.
      measure();
      if (Platform.OS === "android") setTimeout(measure, 250);
    });
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setLift(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, [container]);

  return lift;
}
