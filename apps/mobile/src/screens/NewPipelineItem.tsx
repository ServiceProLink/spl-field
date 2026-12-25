import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { api, ApiError } from "../api";
import { addressLine, customerName, type Customer, type Estimate } from "../office/types";
import { useAskStatus } from "../office/aiStatus";
import { LeadCreateFields } from "../office/LeadExtras";
import { ui } from "../office/ui";
import { AddressSuggest } from "../office/AddressSuggest";
import { HousePhoto } from "../office/HousePhoto";
import { CreateExtras, extrasTimes, linesPayload, prefillExtras } from "../office/CreateExtras";
import { prefillSummary, type SlotPrefill } from "../office/QuickAdd";
import { NotifyCustomerPrompt } from "../office/NotifyCustomerPrompt";
import { companyTimeZone } from "../api";
import { floridaCallConsentDisclosure, smsConsentDisclosure } from "@serviceprolink/shared";

export type PipelineCreateKind = "lead" | "estimate" | "job";

const TITLES: Record<PipelineCreateKind, string> = {
  lead: "New lead",
  estimate: "New estimate",
  job: "New job",
};

/**
 * Shared create form for a pipeline Lead, Estimate or Job: pick an existing customer or type a new one
 * (name, phone, email, address). Nothing is texted or emailed on create.
 */
export function NewPipelineItemScreen({
  kind,
  onBack,
  onCreatedLead,
  onCreatedEstimate,
  onCreatedJob,
  onAiDraft,
  prefill,
  backLabel = "Pipeline",
}: {
  kind: PipelineCreateKind;
  /** Opened from an empty schedule slot: starts scheduled on that day, time and person. */
  prefill?: SlotPrefill | null;
  backLabel?: string;
  onBack: () => void;
  onCreatedLead: (leadId: string, status: string) => void;
  onCreatedEstimate: (estimateId: string) => void;
  onCreatedJob: (jobId: string) => void;
  onAiDraft?: () => void;
}) {
  const ask = useAskStatus();
  const [mode, setMode] = useState<"existing" | "new">("new");
  const [picked, setPicked] = useState<Customer | null>(null);
  const [q, setQ] = useState("");
  const [matches, setMatches] = useState<Customer[]>([]);
  const [form, setForm] = useState({ firstName: "", lastName: "", phone: "", email: "", address1: "", city: "", state: "FL", postalCode: "" });
  const [summary, setSummary] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [assigneeUserId, setAssigneeUserId] = useState<string | null>(null);
  const [tags, setTags] = useState("");
  const [extras, setExtras] = useState(() => prefillExtras(kind, prefill));
  const [scheduledJob, setScheduledJob] = useState<string | null>(null);
  const [smsConsent, setSmsConsent] = useState(false);
  const [callConsent, setCallConsent] = useState(false);
  const [emailConsent, setEmailConsent] = useState(false);
  const [companyName, setCompanyName] = useState("this contractor");

  useEffect(() => {
    api<{ members: { id: string; name: string; active?: boolean }[] }>("/team").then((data) => setMembers(data.members.filter((member) => member.active !== false))).catch(() => setMembers([]));
    api<{ company: { name: string } }>("/settings/company").then((data) => setCompanyName(data.company.name)).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (mode !== "existing" || picked || q.trim().length < 2) {
      setMatches([]);
      return;
    }
    const timer = setTimeout(() => {
      api<{ customers: Customer[] }>(`/customers?q=${encodeURIComponent(q.trim())}`).then((data) => setMatches(data.customers.slice(0, 20))).catch(() => setMatches([]));
    }, 300);
    return () => clearTimeout(timer);
  }, [q, mode, picked]);

  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));
  const ready = mode === "existing" ? Boolean(picked) : form.firstName.trim().length > 0;

  function payload() {
    const extra = kind === "lead" ? { assigneeUserId, tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean) } : { summary: summary.trim() || undefined, title: summary.trim() || undefined, leadSource: "Office" };
    if (mode === "existing" && picked) {
      return { customerId: picked.id, firstName: picked.firstName, lastName: picked.lastName, phone: picked.phone, email: picked.email, address1: picked.address1, city: picked.city, state: picked.state, postalCode: picked.postalCode, ...extra };
    }
    return { ...Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim() || undefined])), smsConsent, callConsent, emailConsent, ...extra };
  }

  async function create() {
    setSaving(true);
    setError("");
    try {
      const body = JSON.stringify(payload());
      if (kind === "lead") {
        const data = await api<{ lead: { id: string; status: string } }>("/leads", { method: "POST", body });
        onCreatedLead(data.lead.id, data.lead.status);
        return;
      }
      const times = extrasTimes(extras, await companyTimeZone());
      const withExtras = JSON.stringify({ ...JSON.parse(body), ...(times ?? {}), assigneeUserId: extras.assigneeUserId ?? undefined, ...(kind === "job" ? { assigneeUserIds: extras.assigneeUserIds?.length ? extras.assigneeUserIds : extras.assigneeUserId ? [extras.assigneeUserId] : [], crewId: extras.crewId ?? undefined } : {}) });
      if (kind === "estimate") {
        const data = await api<{ estimate: Estimate }>("/estimates", { method: "POST", body: withExtras });
        const optionId = data.estimate.options?.[0]?.id;
        if (extras.lines.length && optionId) {
          await api(`/estimates/${data.estimate.id}`, { method: "PATCH", body: JSON.stringify({ optionId, lines: linesPayload(extras.lines) }) });
        }
        onCreatedEstimate(data.estimate.id);
        return;
      }
      const data = await api<{ job: { id: string } }>("/jobs", { method: "POST", body: withExtras });
      if (extras.lines.length) await api(`/jobs/${data.job.id}/lines`, { method: "PUT", body: JSON.stringify({ lines: linesPayload(extras.lines) }) });
      // HCP asks Notify / Don't notify whenever a job lands on the schedule.
      if (times) {
        setScheduledJob(data.job.id);
        return;
      }
      onCreatedJob(data.job.id);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. This needs a connection." : err instanceof Error ? err.message : "That wasn't created.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack} testID="pipeline-new-back"><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
      <Text style={ui.title}>{TITLES[kind]}</Text>
      <Text style={ui.hint}>This won't text or email the customer.</Text>
      {kind !== "lead" && prefill?.day ? (
        <View style={ui.pill} testID="pipeline-prefill"><Text style={ui.pillText}>Scheduled for {prefillSummary(prefill)}</Text></View>
      ) : null}
      {kind === "estimate" && onAiDraft && ask.status?.ai.canDraft ? (
        <Pressable style={[ui.secondaryFit, { alignSelf: "stretch" }]} onPress={onAiDraft} testID="pipeline-ai-draft" accessibilityRole="button">
          <Text style={ui.secondaryText}>Draft with AI instead</Text>
          <Text style={ui.hint}>Describe the job and get a draft from your price book</Text>
        </Pressable>
      ) : null}
      <View style={[ui.row, { marginTop: 12 }]}>
        {(["existing", "new"] as const).map((key) => (
          <Pressable key={key} testID={`pipeline-customer-${key}`} accessibilityRole="button" accessibilityState={{ selected: mode === key }} onPress={() => setMode(key)} style={[ui.secondary, mode === key && { borderColor: "#ff7a1a" }]}>
            <Text style={ui.secondaryText}>{key === "existing" ? "Existing customer" : "New customer"}</Text>
          </Pressable>
        ))}
      </View>

      {mode === "existing" ? (
        picked ? (
          <View style={ui.card}>
            <Text style={ui.cardTitle}>{customerName(picked)}</Text>
            {addressLine(picked) ? <Text style={ui.meta}>{addressLine(picked)}</Text> : null}
            <Pressable onPress={() => setPicked(null)}><Text style={[ui.link, { marginTop: 8 }]}>Pick someone else</Text></Pressable>
          </View>
        ) : (
          <>
            <TextInput testID="pipeline-customer-search" style={ui.input} placeholder="Search customers" value={q} onChangeText={setQ} autoCapitalize="none" autoCorrect={false} />
            {matches.map((customer) => (
              <Pressable key={customer.id} testID={`pipeline-pick-${customer.id}`} style={ui.card} onPress={() => setPicked(customer)}>
                <Text style={ui.cardTitle}>{customerName(customer)}</Text>
                {addressLine(customer) ? <Text style={ui.meta}>{addressLine(customer)}</Text> : null}
              </Pressable>
            ))}
          </>
        )
      ) : (
        <>
          <Text style={ui.label}>First name *</Text>
          <TextInput testID="pipeline-first-name" style={ui.input} value={form.firstName} onChangeText={set("firstName")} textContentType="givenName" />
          <Text style={ui.label}>Last name</Text>
          <TextInput style={ui.input} value={form.lastName} onChangeText={set("lastName")} textContentType="familyName" />
          <Text style={ui.label}>Mobile phone</Text>
          <TextInput style={ui.input} value={form.phone} onChangeText={set("phone")} keyboardType="phone-pad" textContentType="telephoneNumber" />
          <Text style={ui.label}>Email</Text>
          <TextInput style={ui.input} value={form.email} onChangeText={set("email")} keyboardType="email-address" autoCapitalize="none" textContentType="emailAddress" />
          <AddressSuggest
            value={{ address1: form.address1, city: form.city, state: form.state, postalCode: form.postalCode }}
            onChange={(next) => setForm((prev) => ({ ...prev, ...next }))}
            testID="pipeline-address"
          />
          <HousePhoto address={[form.address1, form.city, form.state, form.postalCode].filter(Boolean).join(", ")} />
          <Pressable onPress={() => setSmsConsent(!smsConsent)} testID="pipeline-sms-consent"><Text style={ui.body}>{smsConsent ? "☑" : "☐"} {smsConsentDisclosure(companyName)}</Text></Pressable>
          <Pressable onPress={() => setCallConsent(!callConsent)} testID="pipeline-call-consent"><Text style={ui.body}>{callConsent ? "☑" : "☐"} {floridaCallConsentDisclosure(companyName)}</Text></Pressable>
          <Pressable onPress={() => setEmailConsent(!emailConsent)} testID="pipeline-email-consent"><Text style={ui.body}>{emailConsent ? "☑" : "☐"} Email consent for project updates. Unsubscribe anytime.</Text></Pressable>
        </>
      )}

      {kind === "lead" ? <LeadCreateFields members={members} assigneeUserId={assigneeUserId} onAssignee={setAssigneeUserId} tags={tags} onTags={setTags} /> : null}
      {kind !== "lead" ? (
        <>
          <Text style={ui.label}>{kind === "job" ? "Job title (optional)" : "What's the job? (optional)"}</Text>
          <TextInput style={ui.input} value={summary} onChangeText={setSummary} placeholder="e.g. 2-car garage, flake" />
        </>
      ) : null}

      {kind !== "lead" ? <CreateExtras kind={kind} value={extras} onChange={setExtras} testID="pipeline-extras" /> : null}

      {scheduledJob ? <NotifyCustomerPrompt jobId={scheduledJob} label="The new job is on the schedule." onClose={() => onCreatedJob(scheduledJob)} /> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {scheduledJob ? null : <Pressable accessibilityRole="button" testID="pipeline-create" style={[ui.primary, (!ready || saving) && ui.disabled]} disabled={!ready || saving} onPress={() => void create()}>
        <Text style={ui.primaryText}>{saving ? "Creating…" : `Create ${kind}`}</Text>
      </Pressable>}
    </KeyboardScrollView>
  );
}
