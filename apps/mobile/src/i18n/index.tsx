import AsyncStorage from "@react-native-async-storage/async-storage";
import { Children, forwardRef, type ComponentRef, isValidElement, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { Text as RNText, TextInput as RNTextInput, type TextInputProps } from "react-native";
import { ES } from "./es";

/**
 * Spanish for the app (HCP gaps round 2, Dec 9 2026). Each person picks English or Español in Account (saved on the server
 * and on this phone) when the owner has the Spanish feature on. Screens use this Text instead of React Native's, which swaps
 * exact English strings for the Spanish ones. Anything not in the list stays English.
 */
export type Lang = "en" | "es";
const KEY = "spl.language";
let current: Lang = "en";
const listeners = new Set<() => void>();

export function setLanguage(next: string | null | undefined, persist = true): void {
  const lang: Lang = next === "es" ? "es" : "en";
  if (lang === current) return;
  current = lang;
  if (persist) void AsyncStorage.setItem(KEY, lang).catch(() => undefined);
  for (const listener of listeners) listener();
}
export async function loadSavedLanguage(): Promise<void> {
  const saved = await AsyncStorage.getItem(KEY).catch(() => null);
  if (saved) setLanguage(saved, false);
}
export function language(): Lang {
  return current;
}
export function useLanguage(): Lang {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => current);
}

/** Translate one string (keeps the spaces around it, so "Clock in · " still matches). */
export function t(text: string): string {
  if (current !== "es") return text;
  const exact = ES[text];
  if (exact) return exact;
  const trimmed = text.trim();
  if (!trimmed) return text;
  const hit = ES[trimmed];
  if (hit) return text.replace(trimmed, hit);
  // "Clock in · " / "Save 3 photos": try the part before a separator.
  const sep = trimmed.match(/^(.+?)(\s*[·:]\s*)$/);
  if (sep && ES[sep[1]!]) return text.replace(sep[1]!, ES[sep[1]!]!);
  return text;
}

function translateChildren(children: ReactNode): ReactNode {
  if (typeof children === "string") return t(children);
  if (Array.isArray(children)) return Children.map(children, (child) => (typeof child === "string" ? t(child) : child)) ?? children;
  if (isValidElement(children)) return children;
  return children;
}

export function Text(props: ComponentProps<typeof RNText>) {
  const lang = useLanguage();
  if (lang === "en") return <RNText {...props} />;
  return <RNText {...props}>{translateChildren(props.children)}</RNText>;
}

/** TextInput whose placeholder follows the language (QA R20: placeholders stayed English). */
export const TextInput = forwardRef<ComponentRef<typeof RNTextInput>, TextInputProps>(function TextInput(props, ref) {
  const lang = useLanguage();
  const placeholder = lang === "es" && typeof props.placeholder === "string" ? t(props.placeholder) : props.placeholder;
  return <RNTextInput ref={ref} {...props} placeholder={placeholder} />;
});
export type TextInput = ComponentRef<typeof RNTextInput>;
