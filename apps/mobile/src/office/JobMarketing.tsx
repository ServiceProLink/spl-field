import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "../i18n";
import { api, ApiError } from "../api";
import { ui } from "./ui";

type Marketing = {
  photoChecklist: { warning: string | null };
  collage: { id: string } | null;
  photoMarketingConsent: boolean;
  afterPhoto: { id: string } | null;
  posts: { google: { body: string } | null; facebook: { body: string } | null };
  review: { alreadyRequested: boolean; canSend: boolean; blockedReason: string | null; reviewUrl: string; sms: { body: string }; email: { body: string }; afterPhoto: { downloadUrl: string } | null };
};

export function JobMarketingCard({ jobId }: { jobId: string }) {
  const [data, setData] = useState<Marketing | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<Marketing>(`/jobs/${jobId}/marketing`));
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Marketing needs a connection." : err instanceof Error ? err.message : "Marketing didn't load.");
    }
  }, [jobId]);

  useEffect(() => { void load(); }, [load]);

  async function copy(text: string, label: string) {
    await Clipboard.setStringAsync(text);
    setNotice(`${label} copied.`);
  }

  if (!data) return error ? <Text style={ui.error}>{error}</Text> : null;

  return (
    <View style={ui.card} testID="job-marketing">
      <Text style={ui.cardTitle}>Marketing</Text>
      <Text style={ui.hint}>Copy a Google or Facebook draft and ask for a review once. SPL Field does not post these for you.</Text>
      <Pressable accessibilityRole="button" testID="job-photo-consent" onPress={() => {
        void api(`/jobs/${jobId}/marketing/consent`, { method: "PATCH", body: JSON.stringify({ consent: !data.photoMarketingConsent }) }).then(() => load()).catch((err) => setError(err instanceof Error ? err.message : "Consent didn't save."));
      }}>
        <Text style={ui.link}>{data.photoMarketingConsent ? "Photo marketing is on for this job" : "Photo marketing is off for this job"}</Text>
      </Pressable>
      {data.photoChecklist.warning ? <Text style={ui.hint} testID="photo-complete-warning">{data.photoChecklist.warning}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}
      <Pressable accessibilityRole="button" style={ui.secondary} disabled={busy} testID="build-collage" onPress={() => {
        setBusy(true);
        void api(`/jobs/${jobId}/marketing/collage`, { method: "POST", body: JSON.stringify({}) }).then(() => load()).then(() => setNotice("Before/After graphic is ready on this job.")).catch((err) => setError(err instanceof Error ? err.message : "Couldn't build the graphic.")).finally(() => setBusy(false));
      }}>
        <Text style={ui.secondaryText}>Build Before/After Graphic</Text>
      </Pressable>
      {data.collage ? <Text style={ui.hint}>Graphic saved. Open this job on the web to download the image.</Text> : null}
      <Pressable accessibilityRole="button" style={ui.secondary} disabled={busy} testID="draft-posts" onPress={() => {
        setBusy(true);
        void api(`/jobs/${jobId}/marketing/posts`, { method: "POST", body: JSON.stringify({}) }).then(() => load()).then(() => setNotice("Drafts ready to copy.")).catch((err) => setError(err instanceof Error ? err.message : "Couldn't draft posts.")).finally(() => setBusy(false));
      }}>
        <Text style={ui.secondaryText}>Draft Google and Facebook posts</Text>
      </Pressable>
      {data.posts.google ? (
        <>
          <Text style={[ui.label, { marginTop: 10 }]}>Google Business Profile</Text>
          <Text style={ui.hint}>Google listing photos must be a clean After shot, with no collage or text overlay.</Text>
          <Text style={ui.meta}>{data.posts.google.body}</Text>
          {data.afterPhoto ? <Text style={ui.hint}>A clean After photo is ready on this job.</Text> : null}
          <Pressable accessibilityRole="button" onPress={() => void copy(data.posts.google!.body, "Google post")} testID="copy-google"><Text style={ui.link}>Copy Post</Text></Pressable>
        </>
      ) : null}
      {data.posts.facebook ? (
        <>
          <Text style={[ui.label, { marginTop: 10 }]}>Facebook</Text>
          <Text style={ui.meta}>{data.posts.facebook.body}</Text>
          <Pressable accessibilityRole="button" onPress={() => void copy(data.posts.facebook!.body, "Facebook post")} testID="copy-facebook"><Text style={ui.link}>Copy Post</Text></Pressable>
        </>
      ) : null}
      <Text style={[ui.label, { marginTop: 12 }]}>Review request</Text>
      {data.review.alreadyRequested ? <Text style={ui.hint}>Already sent. This customer will not be asked again.</Text> : null}
      {data.review.blockedReason && !data.review.alreadyRequested ? <Text style={ui.hint}>{data.review.blockedReason}</Text> : null}
      <Text style={ui.meta}>{data.review.sms.body}</Text>
      <Text style={[ui.label, { marginTop: 8 }]}>Email</Text>
      <Text style={ui.meta}>{data.review.email.body}</Text>
      <Pressable accessibilityRole="button" style={[ui.primary, (!data.review.canSend || busy) && ui.disabled]} disabled={!data.review.canSend || busy} testID="send-review-request" onPress={() => {
        setBusy(true);
        void api<{ notice: string }>(`/jobs/${jobId}/review-request`, { method: "POST", body: JSON.stringify({}) }).then((result) => { setNotice(result.notice); return load(); }).catch((err) => setError(err instanceof Error ? err.message : "Couldn't send the review request.")).finally(() => setBusy(false));
      }}>
        <Text style={ui.primaryText}>Send Review Request</Text>
      </Pressable>
      {data.review.reviewUrl ? (
        <Pressable accessibilityRole="button" onPress={() => void copy(data.review.reviewUrl, "Review link")} testID="copy-review-link"><Text style={ui.link}>Copy review link</Text></Pressable>
      ) : null}
    </View>
  );
}
