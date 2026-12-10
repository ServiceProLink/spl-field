import { useEffect, useState } from "react";
import { Pressable, ScrollView, Switch, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError } from "../api";
import { setCompanyFeatures, featureOn } from "../features";
import { ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { colors } from "../theme";

/**
 * Owner tools for the job checklist: the "Techs must finish the checklist" switch and the step editor
 * (rename, add, remove, move up/down, required or optional). Same GET/PUT /checklist-templates and PATCH /settings/features the web uses.
 */
type Step = {
  key: string;
  label: string;
  instructions: string;
  requirePhoto: boolean;
  requireReading: boolean;
  readingLabel?: string | null;
  readingUnit?: string | null;
  required?: boolean;
  type?: string;
  options?: string[];
  section?: string | null;
};
type Template = { id: string; name: string; isDefault: boolean; jobType?: string | null; items: Step[] };
type Payload = { templates: Template[]; checklistRequired: boolean; canEdit: boolean; canEditRequirement: boolean };

function newKey() {
  return `step_${Math.random().toString(36).slice(2, 8)}`;
}

export function ChecklistEditorScreen({ onBack, backLabel = "More" }: { onBack: () => void; backLabel?: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [name, setName] = useState("");
  const [dirty, setDirty] = useState(false);
  const [applyOpen, setApplyOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Result of Save sits right under the Save button; the top of this long screen is off screen when you press it.
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);

  function show(template: Template | undefined) {
    setTemplateId(template?.id ?? null);
    setSteps(template?.items ?? []);
    setName(template?.name ?? "");
    setDirty(false);
  }

  async function load(keepId?: string | null) {
    try {
      const next = await api<Payload>("/checklist-templates");
      setData(next);
      show(next.templates.find((t) => t.id === keepId) ?? next.templates.find((t) => t.isDefault) ?? next.templates[0]);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. The checklist editor needs a connection." : err instanceof Error ? err.message : "Checklist didn't load.");
    }
  }
  useEffect(() => {
    void load();
  }, []);

  function edit(next: Step[]) {
    setSteps(next);
    setDirty(true);
    setNotice("");
    setSaveMsg(null);
  }
  const patch = (index: number, change: Partial<Step>) => edit(steps.map((s, i) => (i === index ? { ...s, ...change } : s)));
  function move(index: number, by: -1 | 1) {
    const target = index + by;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    [next[index], next[target]] = [next[target]!, next[index]!];
    edit(next);
  }

  async function toggleRequired(value: boolean) {
    if (!data) return;
    setBusy(true);
    setError("");
    setData({ ...data, checklistRequired: value });
    try {
      const result = await api<{ features: Record<string, boolean> }>("/settings/features", { method: "PATCH", body: JSON.stringify({ features: { required_checklists: value } }) });
      setCompanyFeatures(result.features);
      setNotice(value ? "Techs must finish the required steps before completing a job." : "The checklist is optional now. Techs can complete a job without finishing it.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
      setData({ ...data, checklistRequired: !value });
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!templateId) return;
    setBusy(true);
    setError("");
    setSaveMsg(null);
    try {
      const result = await api<{ note?: string }>(`/checklist-templates/${templateId}`, {
        method: "PUT",
        body: JSON.stringify({ name, applyToOpenJobs: applyOpen, items: steps }),
      });
      await load(templateId);
      setNotice("");
      setSaveMsg({ ok: true, text: result.note ?? "Saved." });
    } catch (err) {
      setSaveMsg({ ok: false, text: err instanceof Error ? err.message : "Save failed." });
    } finally {
      setBusy(false);
    }
  }

  const canEdit = data?.canEdit ?? false;
  const required = data ? data.checklistRequired : featureOn("required_checklists");

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
      <Text style={ui.title}>Job checklist</Text>
      <Text style={ui.meta}>The steps techs follow on every job. Change them here and choose whether techs have to finish them.</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice} testID="checklist-editor-notice">{notice}</Text> : null}
      {data ? (
        <View style={ui.card}>
          <View style={ui.between}>
            <View style={{ flex: 1 }}>
              <Text style={ui.cardTitle}>Techs must finish the checklist</Text>
              <Text style={ui.hint}>
                {required ? "On: a tech can't complete a job until every required step is done." : "Off: the checklist is optional. Techs can still use it, but can complete a job with steps left."}
              </Text>
              {!data.canEditRequirement ? <Text style={ui.hint}>Only the owner can change this.</Text> : null}
            </View>
            <Switch
              testID="checklist-required-switch"
              accessibilityLabel="Techs must finish the checklist"
              value={required}
              disabled={!data.canEditRequirement || busy}
              onValueChange={(value) => void toggleRequired(value)}
              trackColor={{ true: colors.accent, false: colors.line }}
              thumbColor={colors.white}
            />
          </View>
        </View>
      ) : null}
      {data && data.templates.length > 1 ? (
        <View style={[ui.row, { flexWrap: "wrap", marginTop: 12 }]}>
          {data.templates.map((t) => (
            <Pressable key={t.id} style={t.id === templateId ? ui.chipOn : ui.chip} onPress={() => show(t)}>
              <Text style={t.id === templateId ? ui.chipOnText : ui.chipText}>{t.name}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {data && !canEdit ? <Text style={ui.hint}>View only. Ask the owner to change the checklist.</Text> : null}
      {templateId ? (
        <>
          <Text style={ui.label}>Checklist name</Text>
          <TextInput style={ui.input} value={name} editable={canEdit} onChangeText={(v) => { setName(v); setDirty(true); }} />
          {steps.map((step, index) => (
            <View key={`${step.key}-${index}`} style={ui.card} testID="checklist-editor-step">
              <View style={ui.between}>
                <Text style={ui.cardTitle}>Step {index + 1}</Text>
                {canEdit ? (
                  <View style={ui.row}>
                    <Pressable style={[ui.chip, index === 0 && ui.disabled]} disabled={index === 0} onPress={() => move(index, -1)} accessibilityLabel={`Move step ${index + 1} up`}><Text style={ui.chipText}>Up</Text></Pressable>
                    <Pressable style={[ui.chip, index === steps.length - 1 && ui.disabled]} disabled={index === steps.length - 1} onPress={() => move(index, 1)} accessibilityLabel={`Move step ${index + 1} down`}><Text style={ui.chipText}>Down</Text></Pressable>
                  </View>
                ) : null}
              </View>
              <TextInput style={ui.input} value={step.label} editable={canEdit} onChangeText={(v) => patch(index, { label: v })} placeholder="Step name" />
              <TextInput style={[ui.input, { minHeight: 64 }]} multiline value={step.instructions} editable={canEdit} onChangeText={(v) => patch(index, { instructions: v })} placeholder="Instructions for the tech" />
              <View style={[ui.between, { marginTop: 10 }]}>
                <Text style={ui.body}>Required step{canEdit && !data?.canEditRequirement ? " (owner only)" : ""}</Text>
                <Switch value={step.required !== false} disabled={!canEdit || !data?.canEditRequirement} onValueChange={(v) => patch(index, { required: v })} trackColor={{ true: colors.accent, false: colors.line }} thumbColor={colors.white} accessibilityLabel={`Step ${index + 1} required`} />
              </View>
              <View style={ui.between}>
                <Text style={ui.body}>Photo required</Text>
                <Switch value={Boolean(step.requirePhoto)} disabled={!canEdit} onValueChange={(v) => patch(index, { requirePhoto: v })} trackColor={{ true: colors.accent, false: colors.line }} thumbColor={colors.white} />
              </View>
              <View style={ui.between}>
                <Text style={ui.body}>Reading required</Text>
                <Switch value={Boolean(step.requireReading)} disabled={!canEdit} onValueChange={(v) => patch(index, { requireReading: v })} trackColor={{ true: colors.accent, false: colors.line }} thumbColor={colors.white} />
              </View>
              {canEdit ? (
                <Pressable onPress={() => edit(steps.filter((_, i) => i !== index))} accessibilityLabel={`Remove step ${index + 1}`}>
                  <Text style={[ui.link, { color: colors.attention, marginTop: 8 }]}>Remove step</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
          {canEdit ? (
            <>
              <View style={[ui.between, { marginTop: 14 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={ui.body}>Also update jobs that are open right now</Text>
                  <Text style={ui.hint}>Anything a tech already checked off, read or photographed stays. Finished jobs never change.</Text>
                </View>
                <Switch value={applyOpen} onValueChange={setApplyOpen} trackColor={{ true: colors.accent, false: colors.line }} thumbColor={colors.white} accessibilityLabel="Update open jobs" />
              </View>
              <Pressable style={ui.secondaryFit} onPress={() => edit([...steps, { key: newKey(), label: "New step", instructions: "", requirePhoto: false, requireReading: false, required: true }])} testID="checklist-add-step">
                <Text style={ui.secondaryText}>Add step</Text>
              </Pressable>
              <Pressable style={[ui.primary, (!dirty || busy) && ui.disabled]} disabled={!dirty || busy} onPress={() => void save()} testID="checklist-save">
                <Text style={ui.primaryText}>Save checklist</Text>
              </Pressable>
              {saveMsg ? <Text style={saveMsg.ok ? ui.notice : ui.error} testID="checklist-save-result">{saveMsg.text}</Text> : null}
            </>
          ) : null}
        </>
      ) : null}
    </KeyboardScrollView>
  );
}
