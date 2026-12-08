import { createContext, forwardRef, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Dimensions, Keyboard, Platform, ScrollView, TextInput, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewProps } from "react-native";

/**
 * Form scroll view that keeps the field being typed in, and anything just under it, above the keyboard.
 *
 * - Adds bottom padding equal to the keyboard height, so there is always room to scroll down to the last fields
 *   (city, state and ZIP under a street address, notes under a line item).
 * - When the keyboard opens or moves, scrolls the focused input up so the input plus `revealBelow` points under it are visible.
 *   For the address field that covers the suggestion list and the City / State / ZIP row.
 * - keyboardShouldPersistTaps="handled" so a tap on an address suggestion picks it instead of just closing the keyboard.
 */
type Reveal = (extraBelow?: number) => void;
const RevealContext = createContext<Reveal>(() => undefined);
/** Scrolls the focused input (and `extraBelow` points under it) above the keyboard. No-op outside a KeyboardScrollView. */
export const useRevealFocusedInput = () => useContext(RevealContext);

const GAP = 16;
type ScrollViewHandle = { scrollTo: (options: { y: number; animated?: boolean }) => void };

export const KeyboardScrollView = forwardRef<ScrollViewHandle, ScrollViewProps & { children?: ReactNode; extraPadding?: number }>(function KeyboardScrollView(
  { children, contentContainerStyle, extraPadding = 32, onScroll, ...rest },
  forwardedRef,
) {
  const inner = useRef<ScrollViewHandle | null>(null);
  const offset = useRef(0);
  const keyboardTop = useRef<number | null>(null);
  const [keyboardPad, setKeyboardPad] = useState(0);

  const setRef = (node: unknown) => {
    inner.current = node as ScrollViewHandle | null;
    if (typeof forwardedRef === "function") forwardedRef(node as ScrollViewHandle);
    else if (forwardedRef) (forwardedRef as RefObject<ScrollViewHandle | null>).current = node as ScrollViewHandle;
  };

  const pendingExtra = useRef(0);
  const reveal = useCallback<Reveal>((extraBelow = 0) => {
    const top = keyboardTop.current;
    const scroll = inner.current;
    if (top === null || !scroll) return;
    let focused: { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void } | undefined;
    try {
      // Not available on web; there is no software keyboard covering fields there.
      focused = (TextInput.State?.currentlyFocusedInput?.() ?? undefined) as unknown as typeof focused;
    } catch {
      focused = undefined;
    }
    if (!focused?.measureInWindow) return;
    focused.measureInWindow((_x, y, _w, h) => {
      const bottom = y + h + extraBelow;
      const limit = top - GAP;
      if (bottom > limit) scroll.scrollTo({ y: offset.current + (bottom - limit), animated: true });
    });
  }, []);

  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillChangeFrame" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const show = Keyboard.addListener(showEvent, (event) => {
      const screen = Dimensions.get("window").height;
      const top = event.endCoordinates.screenY;
      keyboardTop.current = top;
      setKeyboardPad(Math.max(0, screen - top));
      setTimeout(() => reveal(pendingExtra.current), Platform.OS === "ios" ? 60 : 120);
    });
    const hide = Keyboard.addListener(hideEvent, () => {
      keyboardTop.current = null;
      setKeyboardPad(0);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [reveal]);

  const revealWithExtra = useCallback<Reveal>((extraBelow = 0) => {
    pendingExtra.current = extraBelow;
    if (keyboardTop.current === null) return;
    setTimeout(() => reveal(extraBelow), 80);
  }, [reveal]);

  return (
    <RevealContext.Provider value={revealWithExtra}>
      <ScrollView
        ref={setRef}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        scrollEventThrottle={16}
        onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => {
          offset.current = event.nativeEvent.contentOffset.y;
          onScroll?.(event);
        }}
        contentContainerStyle={[contentContainerStyle, { paddingBottom: extraPadding + keyboardPad }]}
        {...rest}
      >
        {children}
      </ScrollView>
    </RevealContext.Provider>
  );
});
