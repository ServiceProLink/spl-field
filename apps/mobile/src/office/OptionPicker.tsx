import { useMemo, useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { colors, fonts } from "../theme";
import { ui } from "./ui";

export type PickerOption = {
  id: string;
  label: string;
  count?: number;
  /** Dim the row (for example a status with 0 records). Still selectable. */
  dim?: boolean;
  swatch?: string;
};

type Common = {
  label?: string;
  options: PickerOption[];
  placeholder?: string;
  searchable?: boolean;
  disabled?: boolean;
  testID?: string;
  tone?: "light" | "dark";
  emptyLabel?: string;
  /** Extra row at the bottom of the open list, for example + Add team member. `close` dismisses this sheet first. */
  footer?: ReactNode | ((sheet: { close: () => void }) => ReactNode);
  closedLabel?: string;
};

type SingleProps = Common & {
  multiple?: false;
  value: string | null;
  onChange: (id: string | null) => void;
  /** Shown as the first row. Selecting it calls onChange(null). */
  allowEmpty?: boolean;
};

type MultiProps = Common & {
  multiple: true;
  value: string[];
  onChange: (ids: string[]) => void;
  allowEmpty?: boolean;
};

function summaryFor(options: PickerOption[], ids: string[], emptyLabel: string): string {
  if (!ids.length) return emptyLabel;
  const names = ids.map((id) => options.find((option) => option.id === id)?.label).filter(Boolean) as string[];
  if (!names.length) return emptyLabel;
  if (names.length <= 2) return names.join(", ");
  return `${names[0]}, ${names[1]} +${names.length - 2}`;
}

/** Compact field that opens a searchable list. Use for any choice with more than about 4 options. */
export function OptionPicker(props: SingleProps | MultiProps) {
  const {
    label,
    options,
    placeholder,
    searchable,
    disabled,
    testID,
    tone = "light",
    emptyLabel = "Unassigned",
    footer,
    closedLabel,
  } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const multiple = props.multiple === true;
  const selected = multiple ? props.value : props.value ? [props.value] : [];
  const allowEmpty = props.allowEmpty !== false;
  const searchOn = searchable ?? options.length > 6;
  const dark = tone === "dark";

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle ? options.filter((option) => option.label.toLowerCase().includes(needle)) : options;
    const live = filtered.filter((option) => !option.dim);
    const dim = filtered.filter((option) => option.dim);
    return [...live, ...dim];
  }, [options, query]);

  const closed = closedLabel ?? (multiple
    ? summaryFor(options, selected, emptyLabel)
    : props.value
      ? options.find((option) => option.id === props.value)?.label ?? placeholder ?? emptyLabel
      : emptyLabel);

  function pick(id: string | null) {
    if (multiple) {
      if (id === null) props.onChange([]);
      else props.onChange(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]);
      return;
    }
    props.onChange(id);
    setOpen(false);
    setQuery("");
  }

  return (
    <View>
      {label ? <Text style={[ui.label, dark ? { color: colors.white } : null]}>{label}</Text> : null}
      <Pressable
        testID={testID}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={`${label ?? "Choose"}: ${closed}`}
        onPress={() => { setQuery(""); setOpen(true); }}
        style={{
          marginTop: label ? 6 : 0,
          borderWidth: 1,
          borderColor: dark ? colors.navyMuted : colors.line,
          backgroundColor: dark ? colors.navySoft : colors.panel,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 12,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <Text style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 15, color: dark ? colors.white : colors.ink }} numberOfLines={1}>{closed}</Text>
        <Text style={{ fontFamily: fonts.bold, color: dark ? colors.accent : colors.muted, marginLeft: 8 }}>▾</Text>
      </Pressable>
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, backgroundColor: colors.paper, paddingTop: 48 }} testID={testID ? `${testID}-sheet` : undefined}>
          <View style={[ui.between, { paddingHorizontal: 16, paddingBottom: 8 }]}>
            <Text style={ui.title}>{label ?? "Choose"}</Text>
            <Pressable onPress={() => { setOpen(false); setQuery(""); }} testID={testID ? `${testID}-done` : undefined}>
              <Text style={ui.link}>{multiple ? "Done" : "Close"}</Text>
            </Pressable>
          </View>
          {searchOn ? (
            <TextInput
              style={[ui.input, { marginHorizontal: 16 }]}
              placeholder="Search"
              value={query}
              onChangeText={setQuery}
              autoCorrect={false}
              autoCapitalize="none"
              testID={testID ? `${testID}-search` : undefined}
            />
          ) : null}
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
            {allowEmpty ? (
              <Pressable
                testID={testID ? `${testID}-none` : undefined}
                onPress={() => pick(null)}
                style={{ paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line, flexDirection: "row", justifyContent: "space-between" }}
              >
                <Text style={{ fontFamily: selected.length === 0 ? fonts.bold : fonts.body, color: colors.ink, fontSize: 16 }}>{emptyLabel}</Text>
                {selected.length === 0 ? <Text style={{ color: colors.accentText, fontFamily: fonts.bold }}>✓</Text> : null}
              </Pressable>
            ) : null}
            {shown.map((option) => {
              const on = selected.includes(option.id);
              return (
                <Pressable
                  key={option.id}
                  testID={testID ? `${testID}-${option.id}` : undefined}
                  onPress={() => pick(option.id)}
                  style={{ paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line, flexDirection: "row", alignItems: "center", gap: 10, opacity: option.dim ? 0.45 : 1 }}
                >
                  {option.swatch ? <View style={{ width: 22, height: 22, borderRadius: 6, backgroundColor: option.swatch, borderWidth: 1, borderColor: colors.line }} /> : null}
                  <Text style={{ flex: 1, fontFamily: on ? fonts.bold : fonts.body, color: colors.ink, fontSize: 16 }}>
                    {option.label}{typeof option.count === "number" ? ` · ${option.count}` : ""}
                  </Text>
                  {on ? <Text style={{ color: colors.accentText, fontFamily: fonts.bold }}>✓</Text> : null}
                </Pressable>
              );
            })}
            {shown.length === 0 ? <Text style={ui.empty}>No matches.</Text> : null}
            {typeof footer === "function" ? footer({ close: () => { setOpen(false); setQuery(""); } }) : footer}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

/** Status filter: current status and count on one line, All first, empty statuses dimmed and listed last. */
export function StatusFilter({
  stages,
  counts,
  value,
  onChange,
  testID = "status-filter",
  tone = "dark",
}: {
  stages: readonly string[];
  counts: Record<string, number>;
  /** Empty string means All. */
  value: string;
  onChange: (stage: string) => void;
  testID?: string;
  tone?: "light" | "dark";
}) {
  const total = stages.reduce((sum, name) => sum + (counts[name] ?? 0), 0);
  const options: PickerOption[] = [
    { id: "__all__", label: "All", count: total },
    ...stages.map((name) => ({ id: name, label: name, count: counts[name] ?? 0, dim: (counts[name] ?? 0) === 0 })),
  ];
  const current = value || "__all__";
  const currentCount = value ? counts[value] ?? 0 : total;
  const closed = `${value || "All"} · ${currentCount}`;
  return (
    <View>
      <OptionPicker
        label="Status"
        value={current}
        options={options}
        onChange={(id) => onChange(!id || id === "__all__" ? "" : id)}
        allowEmpty={false}
        searchable={stages.length > 6}
        testID={testID}
        tone={tone}
        emptyLabel="All"
        closedLabel={closed}
      />
    </View>
  );
}
