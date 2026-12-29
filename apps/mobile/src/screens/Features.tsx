import { useEffect, useState } from "react";
import { Pressable, ScrollView, Switch, View } from "react-native";
import { Text } from "../i18n";
import { api, ApiError } from "../api";
import { setCompanyFeatures } from "../features";
import { ui } from "../office/ui";
import { colors } from "../theme";
import { LightningSettingsCard } from "../office/LightningSettings";

/**
 * Settings > Features: the owner turns parts of the app on or off for the whole company (save card, sign with
 * finger, tips, Tap to Pay, tasks, team chat…). Same GET/PATCH /settings/features the web settings page uses.
 */
type Item = { key: string; label: string; description: string; on: boolean; defaultOn: boolean };
type Group = { group: string; items: Item[] };

const GROUP_LABEL: Record<string, string> = {};

export function FeaturesScreen({ onBack, backLabel = "More" }: { onBack: () => void; backLabel?: string }) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [error, setError] = useState("");
  const [savingKey, setSavingKey] = useState<string | null>(null);

  async function load() {
    try {
      const data = await api<{ canEdit: boolean; features: Record<string, boolean>; groups: Group[] }>("/settings/features");
      setGroups(data.groups);
      setCanEdit(data.canEdit);
      setCompanyFeatures(data.features);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Features need a connection." : err instanceof Error ? err.message : "Features didn't load.");
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function toggle(key: string, value: boolean) {
    setSavingKey(key);
    setError("");
    // Show the change right away; put it back if the server says no.
    setGroups((current) => current.map((g) => ({ ...g, items: g.items.map((i) => (i.key === key ? { ...i, on: value } : i)) })));
    try {
      const data = await api<{ features: Record<string, boolean>; groups: Group[] }>("/settings/features", { method: "PATCH", body: JSON.stringify({ features: { [key]: value } }) });
      setGroups(data.groups);
      setCompanyFeatures(data.features);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
      void load();
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <ScrollView contentContainerStyle={ui.pad}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
      <Text style={ui.title}>Features</Text>
      <Text style={ui.meta}>Turn parts of SPL Field on or off for your whole company. When something is off, nobody sees it in the app or on the web.</Text>
      <LightningSettingsCard />
      {!canEdit && groups.length ? <Text style={ui.hint}>Only the owner can change these.</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {groups.map((group) => (
        <View key={group.group}>
          <Text style={ui.section}>{GROUP_LABEL[group.group] ?? group.group}</Text>
          <View style={ui.card}>
            {group.items.map((item, index) => (
              <View key={item.key} style={[ui.between, { paddingVertical: 10 }, index > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}>
                <View style={{ flex: 1 }}>
                  <Text style={ui.cardTitle}>{item.label}</Text>
                  <Text style={ui.hint}>{item.description}</Text>
                </View>
                <Switch
                  testID={`feature-${item.key}`}
                  value={item.on}
                  disabled={!canEdit || savingKey === item.key}
                  onValueChange={(value) => void toggle(item.key, value)}
                  trackColor={{ true: colors.accent, false: colors.line }}
                  thumbColor={colors.white}
                  accessibilityLabel={item.label}
                />
              </View>
            ))}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}
