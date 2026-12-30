import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, Switch, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api } from "../api";
import { ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { colors } from "../theme";
import { OptionPicker } from "../office/OptionPicker";

type Tab = "dashboard" | "campaigns" | "reviews" | "booking" | "website" | "sources";

type Overview = {
  reviews: { reviewUrl: string; fortressReviewUrl: string; pendingCount: number; sentCount: number; autoRequest: boolean };
  campaigns: { draftCount: number; awaitingApprovalCount: number };
  booking: { preferenceEnabled: boolean; providerStatus: string; canActivate: boolean; activationBlockedReason: string | null };
  website: { url: string | null; status: string; bookingUrl: string };
  leadSources: { count: number };
};

type Campaign = {
  id: string;
  name: string;
  channel: "email" | "text";
  subject: string | null;
  body: string;
  audience: string | null;
  status: string;
  sendable: boolean;
  sendBlockedReason: string;
};

type ReviewJob = {
  jobId: string;
  jobNumber: string;
  completedAt: string | null;
  requestedAt: string | null;
  customer: { firstName: string; lastName: string; phone: string | null; email: string | null };
};

type ReviewsPayload = {
  reviewUrl: string;
  fortressReviewUrl: string;
  autoRequest: boolean;
  autoRequestAvailable: boolean;
  template: string;
  jobs: ReviewJob[];
  notice: string;
};

type BookingChannel = {
  channel: {
    preferenceEnabled: boolean;
    providerStatus: string;
    canActivate: boolean;
    activationBlockedReason: string;
  };
  canEdit: boolean;
  effect: string;
  notice?: string;
};

type EstimateRequest = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  areaType: string | null;
  notes: string | null;
  requestedWindow: string | null;
  source: string;
  status: string;
};

type LeadSource = { id: string; name: string; archived: boolean; position: number };

const TABS: { key: Tab; label: string; testID: string }[] = [
  { key: "dashboard", label: "Dashboard", testID: "mkt-tab-dashboard" },
  { key: "campaigns", label: "Campaigns", testID: "mkt-tab-campaigns" },
  { key: "reviews", label: "Reviews", testID: "mkt-tab-reviews" },
  { key: "booking", label: "Online booking", testID: "mkt-tab-booking" },
  { key: "website", label: "Website", testID: "mkt-tab-website" },
  { key: "sources", label: "Lead sources", testID: "mkt-tab-sources" },
];

function chip(on: boolean) {
  return {
    borderWidth: 1,
    borderColor: on ? colors.accent : colors.line,
    backgroundColor: on ? colors.accent : colors.panel,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  };
}
function chipText(on: boolean) {
  return on ? ui.chipOnText : ui.secondaryText;
}

function statusLabel(status: string): string {
  if (status === "awaiting_approval") return "Requires approval";
  if (status === "draft") return "Draft";
  return status;
}

const blankCampaign = { name: "", channel: "text" as "email" | "text", subject: "", body: "", audience: "" };

export function MarketingScreen({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<Tab>("dashboard");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [draft, setDraft] = useState(blankCampaign);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reviews, setReviews] = useState<ReviewsPayload | null>(null);
  const [reviewUrl, setReviewUrl] = useState("");
  const [preview, setPreview] = useState<string>("");
  const [booking, setBooking] = useState<BookingChannel | null>(null);
  const [estimates, setEstimates] = useState<EstimateRequest[]>([]);
  const [estForm, setEstForm] = useState({ firstName: "", lastName: "", phone: "", areaType: "", notes: "" });
  const [sources, setSources] = useState<LeadSource[]>([]);
  const [sourceName, setSourceName] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const loadOverview = useCallback(async () => {
    const data = await api<Overview>("/marketing");
    setOverview(data);
    return data;
  }, []);

  const load = useCallback(async () => {
    try {
      const data = await loadOverview();
      setError("");
      if (tab === "campaigns") {
        const listed = await api<{ campaigns: Campaign[] }>("/marketing/campaigns");
        setCampaigns(listed.campaigns);
      }
      if (tab === "reviews") {
        const listed = await api<ReviewsPayload>("/marketing/reviews");
        setReviews(listed);
        setReviewUrl(listed.reviewUrl);
      }
      if (tab === "booking") {
        const channel = await api<BookingChannel>("/settings/booking-channels");
        setBooking(channel);
        if (channel.canEdit) {
          const list = await api<{ estimates: EstimateRequest[] }>("/estimate-requests");
          setEstimates(list.estimates);
        } else {
          setEstimates([]);
        }
      }
      if (tab === "sources") {
        const list = await api<{ sources: LeadSource[] }>("/lead-sources?all=1");
        setSources(list.sources);
      }
      if (tab === "website") {
        // overview already has website fields
        void data;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Marketing didn't load.");
    }
  }, [loadOverview, tab]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(work: () => Promise<void>, done?: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
      if (done) setNotice(done);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function saveCampaign() {
    await run(async () => {
      const payload = { name: draft.name, channel: draft.channel, subject: draft.subject, body: draft.body, audience: draft.audience };
      if (editingId) await api(`/marketing/campaigns/${editingId}`, { method: "PATCH", body: JSON.stringify(payload) });
      else await api("/marketing/campaigns", { method: "POST", body: JSON.stringify(payload) });
      setDraft(blankCampaign);
      setEditingId(null);
    }, "Campaign saved as a draft. Nothing was sent.");
  }

  async function submitCampaign(id: string) {
    await run(async () => {
      const result = await api<{ notice: string }>(`/marketing/campaigns/${id}/submit-for-approval`, { method: "POST" });
      setNotice(result.notice);
    });
  }

  function editCampaign(item: Campaign) {
    setEditingId(item.id);
    setDraft({
      name: item.name,
      channel: item.channel,
      subject: item.subject ?? "",
      body: item.body,
      audience: item.audience ?? "",
    });
    setNotice("");
    setError("");
  }

  async function saveReviewUrl() {
    await run(async () => {
      await api("/settings/company", { method: "PATCH", body: JSON.stringify({ reviewUrl: reviewUrl.trim() }) });
    }, "Review link saved. It is used in the job-complete review text. Nothing was sent.");
  }

  async function previewReview(jobId: string) {
    setBusy(true);
    setError("");
    setPreview("");
    try {
      const result = await api<{ body: string; sent: boolean; notice: string }>(`/marketing/reviews/${jobId}/preview`);
      setPreview(result.body);
      setNotice(result.notice || "Preview only. Nothing was sent.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preview didn't load.");
    } finally {
      setBusy(false);
    }
  }

  async function setAutoRequest(enabled: boolean) {
    await run(async () => {
      await api("/marketing/reviews/settings", { method: "PATCH", body: JSON.stringify({ autoRequest: enabled }) });
    }, enabled ? "Automatic requests will use the job-complete flow. They still need outbound messaging on, and this screen does not send them." : "Automatic review requests are off.");
  }

  async function saveBookingPref(preferenceEnabled: boolean) {
    await run(async () => {
      const saved = await api<BookingChannel>("/settings/booking-channels", { method: "PATCH", body: JSON.stringify({ preferenceEnabled }) });
      setBooking(saved);
      setNotice(saved.notice || "Preference saved. This does not connect Google or take online bookings.");
    });
  }

  async function addEstimate() {
    await run(async () => {
      await api("/estimate-requests", {
        method: "POST",
        body: JSON.stringify({ ...estForm, source: "office" }),
      });
      setEstForm({ firstName: "", lastName: "", phone: "", areaType: "", notes: "" });
    }, "Estimate request saved for office review. It is not from Google and it is not on the calendar.");
  }

  async function decideEstimate(id: string, decision: "approve" | "decline") {
    await run(async () => {
      const result = await api<{ notice: string }>(`/estimate-requests/${id}/${decision}`, { method: "POST" });
      setNotice(result.notice);
    });
  }

  async function addSource() {
    const name = sourceName.trim();
    if (!name) return;
    await run(async () => {
      await api("/lead-sources", { method: "POST", body: JSON.stringify({ name }) });
      setSourceName("");
    }, `Added “${name}”.`);
  }

  async function archiveSource(item: LeadSource, archived: boolean) {
    await run(async () => {
      await api(`/lead-sources/${item.id}`, { method: "PATCH", body: JSON.stringify({ archived }) });
    }, archived ? `Archived “${item.name}”.` : `Restored “${item.name}”.`);
  }

  const site = overview?.website;

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="marketing-screen">
      <Pressable onPress={onBack} testID="marketing-back">
        <Text style={ui.back}>‹ More</Text>
      </Pressable>
      <Text style={ui.title}>Marketing</Text>
      <Text style={ui.meta}>Reviews, campaigns, online booking, website and lead sources. Campaigns stay as drafts until they are approved. Nothing is sent from this screen.</Text>

      <View style={{ marginTop: 14 }}>
        <OptionPicker options={TABS.map((item) => ({ id: item.key, label: item.label }))} value={tab} onChange={(id) => { if (!id) return; setTab(id as Tab); setNotice(""); setError(""); setPreview(""); }} allowEmpty={false} emptyLabel="Marketing" searchable={false} testID="marketing-section" closedLabel={TABS.find((item) => item.key === tab)?.label ?? "Marketing"} />
      </View>

      {error ? <Text style={ui.error} testID="mkt-error">{error}</Text> : null}
      {notice ? <Text style={ui.notice} testID="mkt-notice">{notice}</Text> : null}

      {tab === "dashboard" && overview ? (
        <View>
          <Pressable style={ui.card} testID="mkt-dash-reviews" onPress={() => setTab("reviews")}>
            <Text style={ui.cardTitle}>Review requests</Text>
            <Text style={ui.meta}>{overview.reviews.pendingCount} completed jobs ready · {overview.reviews.sentCount} already requested</Text>
            <Text style={ui.body}>{overview.reviews.reviewUrl}</Text>
          </Pressable>
          <Pressable style={ui.card} testID="mkt-dash-campaigns" onPress={() => setTab("campaigns")}>
            <Text style={ui.cardTitle}>Campaigns</Text>
            <Text style={ui.meta}>{overview.campaigns.draftCount} drafts · {overview.campaigns.awaitingApprovalCount} waiting on approval</Text>
            <Text style={ui.hint}>Send stays off until a campaign is approved.</Text>
          </Pressable>
          <Pressable style={ui.card} testID="mkt-dash-booking" onPress={() => setTab("booking")}>
            <Text style={ui.cardTitle}>Online booking</Text>
            <Text style={ui.meta}>{overview.booking.preferenceEnabled ? "Preference on" : "Preference off"} · {overview.booking.canActivate ? "Can activate" : "Not connected"}</Text>
          </Pressable>
          <Pressable style={ui.card} testID="mkt-dash-website" onPress={() => setTab("website")}>
            <Text style={ui.cardTitle}>Website</Text>
            <Text style={ui.meta}>{site?.url || "No website listed yet"}</Text>
          </Pressable>
          <Pressable style={ui.card} testID="mkt-dash-sources" onPress={() => setTab("sources")}>
            <Text style={ui.cardTitle}>Lead sources</Text>
            <Text style={ui.meta}>{overview.leadSources.count} sources on the list</Text>
          </Pressable>
        </View>
      ) : null}

      {tab === "campaigns" ? (
        <View>
          <Text style={ui.section}>Composer</Text>
          <Text style={ui.hint}>Save email or text campaigns as drafts. Asking for approval marks them “Requires approval.” Send is turned off, and nothing goes to customers from the app.</Text>
          <Text style={ui.label}>Name</Text>
          <TextInput testID="mkt-campaign-name" style={ui.input} value={draft.name} onChangeText={(name) => setDraft({ ...draft, name })} placeholder="Spring garage special" placeholderTextColor={colors.muted} />
          <View style={[ui.row, { marginTop: 10 }]}>
            <Pressable testID="mkt-campaign-channel-text" onPress={() => setDraft({ ...draft, channel: "text" })} style={chip(draft.channel === "text")}><Text style={chipText(draft.channel === "text")}>Text</Text></Pressable>
            <Pressable testID="mkt-campaign-channel-email" onPress={() => setDraft({ ...draft, channel: "email" })} style={chip(draft.channel === "email")}><Text style={chipText(draft.channel === "email")}>Email</Text></Pressable>
          </View>
          {draft.channel === "email" ? (
            <>
              <Text style={ui.label}>Subject</Text>
              <TextInput testID="mkt-campaign-subject" style={ui.input} value={draft.subject} onChangeText={(subject) => setDraft({ ...draft, subject })} />
            </>
          ) : null}
          <Text style={ui.label}>Message</Text>
          <TextInput testID="mkt-campaign-body" style={[ui.input, { minHeight: 100, textAlignVertical: "top" }]} value={draft.body} onChangeText={(body) => setDraft({ ...draft, body })} multiline />
          <Text style={ui.label}>Audience</Text>
          <TextInput testID="mkt-campaign-audience" style={ui.input} value={draft.audience} onChangeText={(audience) => setDraft({ ...draft, audience })} placeholder="Past customers, this year" placeholderTextColor={colors.muted} />
          <Pressable testID="mkt-campaign-save" style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void saveCampaign()}>
            <Text style={ui.primaryText}>{editingId ? "Save draft" : "Save as draft"}</Text>
          </Pressable>
          {editingId ? (
            <Pressable style={ui.secondaryFit} onPress={() => { setEditingId(null); setDraft(blankCampaign); }}>
              <Text style={ui.secondaryText}>Cancel edit</Text>
            </Pressable>
          ) : null}

          <Text style={ui.section}>Saved campaigns</Text>
          {campaigns.length === 0 ? <Text style={ui.hint}>No campaigns yet.</Text> : null}
          {campaigns.map((item) => (
            <View key={item.id} style={ui.card} testID={`mkt-campaign-${item.id}`}>
              <View style={ui.between}>
                <Text style={ui.cardTitle}>{item.name}</Text>
                <View style={ui.pill}><Text style={ui.pillText} testID={item.status === "awaiting_approval" ? "mkt-requires-approval" : "mkt-draft"}>{statusLabel(item.status)}</Text></View>
              </View>
              <Text style={ui.meta}>{item.channel === "email" ? "Email" : "Text"}{item.audience ? ` · ${item.audience}` : ""}</Text>
              <Text style={ui.body}>{item.body}</Text>
              <Pressable onPress={() => editCampaign(item)}><Text style={[ui.link, { marginTop: 8 }]}>Edit draft</Text></Pressable>
              <Pressable testID="mkt-campaign-submit" style={ui.secondaryFit} disabled={busy} onPress={() => void submitCampaign(item.id)}>
                <Text style={ui.secondaryText}>Submit for approval</Text>
              </Pressable>
              <Pressable testID="mkt-campaign-send" style={[ui.primary, ui.disabled]} disabled accessibilityState={{ disabled: true }}>
                <Text style={ui.primaryText}>Send · requires approval</Text>
              </Pressable>
              <Text style={ui.hint} testID="mkt-send-blocked">{item.sendBlockedReason}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {tab === "reviews" && reviews ? (
        <View>
          <Text style={ui.section}>Review link</Text>
          <Text style={ui.hint} testID="mkt-review-fortress-hint">
            For Fortress companies, the default link is {reviews.fortressReviewUrl}. You can save a different https link for other brands. This is the same job-complete review flow already in the app. This screen does not send a text or email.
          </Text>
          <TextInput testID="mkt-review-url" style={ui.input} value={reviewUrl} onChangeText={setReviewUrl} autoCapitalize="none" autoCorrect={false} placeholder="https://reviewfortress.com" placeholderTextColor={colors.muted} />
          <Pressable testID="mkt-review-url-save" style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void saveReviewUrl()}>
            <Text style={ui.primaryText}>Save review link</Text>
          </Pressable>
          <Pressable onPress={() => void Linking.openURL(reviews.reviewUrl)} testID="mkt-review-open">
            <Text style={[ui.link, { marginTop: 10 }]}>Open review page</Text>
          </Pressable>

          {reviews.autoRequestAvailable ? (
            <View style={[ui.card, ui.between]}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <Text style={ui.cardTitle}>Ask after a job is complete</Text>
                <Text style={ui.hint}>Uses the existing review-request text. Messages still go to the outbox and only go out when outbound messaging is on.</Text>
              </View>
              <Switch testID="mkt-review-auto" value={reviews.autoRequest} onValueChange={(value) => void setAutoRequest(value)} />
            </View>
          ) : (
            <Text style={ui.hint}>Automatic review requests aren't set up for this company yet. You can still preview the job-complete message below.</Text>
          )}

          <Text style={ui.section}>Completed jobs</Text>
          {reviews.jobs.length === 0 ? <Text style={ui.hint}>No completed jobs yet.</Text> : null}
          {reviews.jobs.map((job) => (
            <View key={job.jobId} style={ui.card} testID={`mkt-review-job-${job.jobId}`}>
              <Text style={ui.cardTitle}>{`${job.customer.firstName} ${job.customer.lastName}`.trim() || "Customer"}</Text>
              <Text style={ui.meta}>{job.jobNumber}{job.requestedAt ? " · Request already recorded" : " · Not requested yet"}</Text>
              <Pressable testID="mkt-review-preview" onPress={() => void previewReview(job.jobId)}>
                <Text style={[ui.link, { marginTop: 8 }]}>Preview request</Text>
              </Pressable>
            </View>
          ))}
          {preview ? (
            <View style={ui.card} testID="mkt-review-preview-body">
              <Text style={ui.cardTitle}>Preview</Text>
              <Text style={ui.body}>{preview}</Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {tab === "booking" && booking ? (
        <View>
          <Text style={ui.section}>Connection</Text>
          <View style={ui.card} testID="mkt-booking-status">
            <Text style={ui.cardTitle}>Not connected</Text>
            <Text style={ui.body}>{booking.channel.activationBlockedReason}</Text>
            <Text style={ui.hint}>A supported booking provider would have to be connected to a Google Business Profile. Coating work would come in as an estimate request. An installation would not be booked automatically.</Text>
          </View>
          <Text style={ui.section}>Preference</Text>
          <View style={[ui.card, ui.between]}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={ui.cardTitle}>{booking.channel.preferenceEnabled ? "On" : "Off"}</Text>
              <Text style={ui.hint}>
                {booking.channel.preferenceEnabled
                  ? "Saved as a preference only. The connection above is still unavailable, so nothing is activated."
                  : "Off. ServiceProLink will not treat Google AI Mode as a request source for this business."}
              </Text>
            </View>
            <Switch
              testID="mkt-booking-pref"
              value={booking.channel.preferenceEnabled}
              disabled={!booking.canEdit || busy}
              onValueChange={(value) => void saveBookingPref(value)}
            />
          </View>
          {!booking.canEdit ? <Text style={ui.hint}>Only the office can change this preference.</Text> : null}

          <Text style={ui.section}>Office estimate requests</Text>
          <Text style={ui.hint}>These are written by the office. They are not from Google and they are not booked on the calendar until someone reviews them.</Text>
          <Text style={ui.label}>First name</Text>
          <TextInput testID="mkt-est-first" style={ui.input} value={estForm.firstName} onChangeText={(firstName) => setEstForm({ ...estForm, firstName })} />
          <Text style={ui.label}>Last name</Text>
          <TextInput testID="mkt-est-last" style={ui.input} value={estForm.lastName} onChangeText={(lastName) => setEstForm({ ...estForm, lastName })} />
          <Text style={ui.label}>Phone</Text>
          <TextInput testID="mkt-est-phone" style={ui.input} value={estForm.phone} onChangeText={(phone) => setEstForm({ ...estForm, phone })} keyboardType="phone-pad" />
          <Text style={ui.label}>Area</Text>
          <TextInput testID="mkt-est-area" style={ui.input} value={estForm.areaType} onChangeText={(areaType) => setEstForm({ ...estForm, areaType })} placeholder="Garage" placeholderTextColor={colors.muted} />
          <Pressable testID="mkt-est-add" style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void addEstimate()}>
            <Text style={ui.primaryText}>Save estimate request</Text>
          </Pressable>
          {estimates.map((item) => (
            <View key={item.id} style={ui.card} testID={`mkt-est-${item.id}`}>
              <Text style={ui.cardTitle}>{`${item.firstName} ${item.lastName}`.trim()}</Text>
              <Text style={ui.meta}>{item.status} · {item.source}{item.areaType ? ` · ${item.areaType}` : ""}</Text>
              {item.status === "pending" ? (
                <View style={ui.row}>
                  <Pressable style={ui.secondary} onPress={() => void decideEstimate(item.id, "approve")}><Text style={ui.secondaryText}>Approve</Text></Pressable>
                  <Pressable style={ui.secondary} onPress={() => void decideEstimate(item.id, "decline")}><Text style={ui.secondaryText}>Decline</Text></Pressable>
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {tab === "website" && site ? (
        <View testID="mkt-website">
          <View style={ui.card}>
            <Text style={ui.cardTitle}>Company website</Text>
            <Text style={ui.meta} testID="mkt-website-status">{site.status === "listed" ? "Listed in company settings" : "No website listed yet"}</Text>
            {site.url ? (
              <Pressable testID="mkt-website-url" onPress={() => void Linking.openURL(site.url!)}>
                <Text style={[ui.link, { marginTop: 8 }]}>{site.url}</Text>
              </Pressable>
            ) : (
              <Text style={ui.hint}>Add the website under Company settings. This screen only shows the link and its status.</Text>
            )}
          </View>
          <View style={ui.card}>
            <Text style={ui.cardTitle}>Online booking page</Text>
            <Pressable testID="mkt-website-booking" onPress={() => void Linking.openURL(site.bookingUrl)}>
              <Text style={[ui.link, { marginTop: 8 }]}>{site.bookingUrl}</Text>
            </Pressable>
            <Text style={ui.hint}>This is the public booking page on the web app. Online booking from Google is not connected.</Text>
          </View>
        </View>
      ) : null}

      {tab === "sources" ? (
        <View>
          <Text style={ui.section}>Lead sources</Text>
          <Text style={ui.hint}>The list you pick from on leads, estimates and jobs. Archiving hides a name from pickers but keeps history. These stay in this app; nothing is written to GoHighLevel from this screen.</Text>
          <TextInput testID="mkt-source-name" style={ui.input} value={sourceName} onChangeText={setSourceName} placeholder="Add a source, like Nextdoor" placeholderTextColor={colors.muted} />
          <Pressable testID="mkt-source-add" style={[ui.primary, busy && ui.disabled]} disabled={busy || !sourceName.trim()} onPress={() => void addSource()}>
            <Text style={ui.primaryText}>Add source</Text>
          </Pressable>
          {sources.filter((item) => !item.archived).map((item) => (
            <View key={item.id} style={ui.card} testID={`mkt-source-${item.id}`}>
              <View style={ui.between}>
                <Text style={ui.cardTitle}>{item.name}</Text>
                <Pressable onPress={() => void archiveSource(item, true)}><Text style={ui.link}>Archive</Text></Pressable>
              </View>
            </View>
          ))}
          {sources.some((item) => item.archived) ? <Text style={ui.section}>Archived</Text> : null}
          {sources.filter((item) => item.archived).map((item) => (
            <View key={item.id} style={ui.card}>
              <View style={ui.between}>
                <Text style={ui.cardTitle}>{item.name}</Text>
                <Pressable onPress={() => void archiveSource(item, false)}><Text style={ui.link}>Restore</Text></Pressable>
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </KeyboardScrollView>
  );
}
