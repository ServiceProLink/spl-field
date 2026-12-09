import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api } from "../api";
import { colors } from "../theme";
import { useRevealFocusedInput } from "./KeyboardScroll";
import { ui } from "./ui";

export type AddressValue = { address1: string; city: string; state: string; postalCode: string };
type Suggestion = AddressValue & { label: string; placeId?: string };

function newSession(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Street-address field with suggestions from GET /geocode/suggest (Google Places when
 * the demo key is set, otherwise Census and OpenStreetMap). Picking a row fills
 * street, city, state and ZIP.
 */
export function AddressSuggest({
  value,
  onChange,
  streetLabel = "Street address",
  testID = "address-suggest",
}: {
  value: AddressValue;
  onChange: (next: AddressValue) => void;
  streetLabel?: string;
  testID?: string;
}) {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const chosen = useRef<string | null>(null);
  const seq = useRef(0);
  const session = useRef("");
  const reveal = useRevealFocusedInput();
  const streetFocused = useRef(false);

  useEffect(() => {
    const query = value.address1.trim();
    const ticket = ++seq.current;
    if (query.length < 3 || chosen.current === value.address1) {
      setSuggestions([]);
      setSearching(false);
      return;
    }
    const timer = setTimeout(() => {
      setSearching(true);
      if (!session.current) session.current = newSession();
      void api<{ suggestions: Suggestion[] }>(`/geocode/suggest?q=${encodeURIComponent(query)}&session=${encodeURIComponent(session.current)}`)
        .then((data) => {
          if (ticket === seq.current) setSuggestions(data.suggestions ?? []);
        })
        .catch(() => {
          if (ticket === seq.current) setSuggestions([]);
        })
        .finally(() => {
          if (ticket === seq.current) setSearching(false);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [value.address1]);

  useEffect(() => {
    // Keep the suggestion list and the City / State / ZIP row above the keyboard.
    if (streetFocused.current) reveal(suggestions.length ? 300 : 110);
  }, [suggestions.length, reveal]);

  function choose(item: Suggestion) {
    chosen.current = item.address1;
    onChange({ address1: item.address1, city: item.city, state: item.state, postalCode: item.postalCode });
    setSuggestions([]);
    const token = session.current;
    session.current = "";
    if (!item.placeId) return;
    void api<{ address: AddressValue | null }>(`/geocode/place?id=${encodeURIComponent(item.placeId)}&session=${encodeURIComponent(token)}`)
      .then(({ address }) => {
        if (!address) return;
        chosen.current = address.address1;
        onChange({
          address1: address.address1,
          city: address.city || item.city,
          state: address.state || item.state,
          postalCode: address.postalCode || item.postalCode,
        });
      })
      .catch(() => undefined);
  }

  return (
    <View testID={testID}>
      <Text style={ui.label}>{streetLabel}</Text>
      <TextInput
        style={ui.input}
        value={value.address1}
        onChangeText={(address1) => {
          chosen.current = null;
          onChange({ ...value, address1 });
        }}
        textContentType="streetAddressLine1"
        autoCorrect={false}
        onFocus={() => {
          streetFocused.current = true;
          reveal(300);
        }}
        onBlur={() => {
          streetFocused.current = false;
        }}
        testID={`${testID}-street`}
      />
      {searching && suggestions.length === 0 ? <Text style={ui.hint}>Looking up addresses…</Text> : null}
      {suggestions.length > 0 ? (
        <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 10, marginTop: 6, backgroundColor: colors.panel }} testID={`${testID}-list`}>
          {suggestions.map((item, index) => (
            <Pressable
              key={`${item.label}-${index}`}
              onPress={() => choose(item)}
              testID={`${testID}-option-${index}`}
              style={{ paddingVertical: 10, paddingHorizontal: 12, borderTopWidth: index ? 1 : 0, borderTopColor: colors.line }}
            >
              <Text style={ui.body}>{item.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={ui.row}>
        <View style={{ flex: 2 }}>
          <Text style={ui.label}>City</Text>
          <TextInput style={ui.input} value={value.city} onChangeText={(city) => onChange({ ...value, city })} testID={`${testID}-city`} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={ui.label}>State</Text>
          <TextInput style={ui.input} value={value.state} onChangeText={(state) => onChange({ ...value, state })} autoCapitalize="characters" maxLength={2} testID={`${testID}-state`} />
        </View>
        <View style={{ flex: 1.3 }}>
          <Text style={ui.label}>ZIP</Text>
          <TextInput style={ui.input} value={value.postalCode} onChangeText={(postalCode) => onChange({ ...value, postalCode })} keyboardType="number-pad" maxLength={10} testID={`${testID}-zip`} />
        </View>
      </View>
    </View>
  );
}
