import type { SignatureStroke } from "@serviceprolink/shared";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { api } from "../api";
import { SignaturePad } from "../components/SignaturePad";
import { useFeatures } from "../features";
import { confirmAction, ui } from "./ui";

/**
 * HCP "Approve in person": the customer picks an option, types their name and signs with a finger on the tech's phone.
 * Recorded like an online approval (name, signature, time) with "in person" and who collected it.
 * Shown only when Settings > Features > "Finger signature on estimates" is on; "Require a signature" makes it mandatory.
 */
export function ApproveInPersonCard({ estimateId, options, selectedIndex, onApproved, onError }: { estimateId: string; options: { id: string; name: string }[]; selectedIndex: number; onApproved: (message: string) => void; onError: (message: string) => void }) {
  const features = useFeatures();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [strokes, setStrokes] = useState<SignatureStroke[]>([]);
  const [optionId, setOptionId] = useState<string | null>(options[selectedIndex]?.id ?? options[0]?.id ?? null);
  const [busy, setBusy] = useState(false);
  const [padKey, setPadKey] = useState(0);
  if (!features.estimate_signature || !options.length) return null;
  const required = features.require_estimate_signature;

  async function approve() {
    if (!optionId) return onError("Pick the option the customer wants.");
    if (!name.trim()) return onError("Type the customer's name.");
    if (required && !strokes.length) return onError("Ask the customer to sign in the box.");
    const option = options.find((o) => o.id === optionId);
    if (!(await confirmAction("Approve this estimate?", `${name.trim()} approves${options.length > 1 && option ? ` "${option.name}"` : ""}. This is saved like an online approval and the job is created.`, "Approve"))) return;
    setBusy(true);
    try {
      await api(`/estimates/${estimateId}/approve-in-person`, { method: "POST", body: JSON.stringify({ optionId, signerName: name.trim(), signature: strokes.length ? strokes : undefined }) });
      setOpen(false);
      setName("");
      setStrokes([]);
      setPadKey((k) => k + 1);
      onApproved(`Approved by ${name.trim()}${strokes.length ? " with a signature" : ""}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "The approval didn't save.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Pressable style={ui.secondaryFit} onPress={() => setOpen(true)} testID="approve-in-person-open">
        <Text style={ui.secondaryText}>Customer approves here (sign on phone)</Text>
      </Pressable>
    );
  }
  return (
    <View style={ui.card} testID="approve-in-person">
      <Text style={ui.cardTitle}>Approve in person</Text>
      <Text style={ui.hint}>Hand the phone to the customer.</Text>
      {options.length > 1 ? (
        <View style={[ui.row, { flexWrap: "wrap", marginTop: 8 }]}>
          {options.map((option) => (
            <Pressable key={option.id} onPress={() => setOptionId(option.id)} style={[ui.chip, optionId === option.id && ui.chipOn]}>
              <Text style={optionId === option.id ? ui.chipOnText : ui.chipText}>{option.name}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <Text style={ui.label}>Customer name</Text>
      <TextInput testID="approve-name" style={ui.input} value={name} onChangeText={setName} placeholder="Full name" autoCapitalize="words" />
      <Text style={ui.label}>Signature{required ? "" : " (optional)"}</Text>
      <SignaturePad key={padKey} onChange={setStrokes} />
      <Text style={ui.hint}>By signing, the customer approves this estimate and agrees to the company's terms and conditions.</Text>
      <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void approve()} testID="approve-in-person-save">
        <Text style={ui.primaryText}>{busy ? "Saving…" : "Approve estimate"}</Text>
      </Pressable>
      <Pressable onPress={() => setOpen(false)} style={{ marginTop: 10, alignItems: "center" }}><Text style={ui.link}>Cancel</Text></Pressable>
    </View>
  );
}
