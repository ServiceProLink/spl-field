import { formatTimeInZone } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Linking, Pressable, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { api, companyTimeZone } from "../api";
import { useFeatures } from "../features";
import { colors } from "../theme";
import { confirmAction, ui } from "./ui";

/**
 * Office tools on a job (HCP parity, Dec 9 2026): duplicate, repeat (recurring series), arrival window, job templates
 * and GPS stamps. Each part shows only when its company feature is on.
 */
type Series = { series: { id: string; label: string; endedAt: string | null } | null; jobs: { id: string; number: string; scheduledStart: string | null; status: string; index: number }[] };
type Template = { id: string; name: string; title: string | null };
type Stamp = { label: string; name: string; at: string; mapsUrl: string };
const FREQS = [["daily", "Daily"], ["weekly", "Weekly"], ["monthly", "Monthly"], ["yearly", "Yearly"]] as const;

export function JobExtrasCard({ jobId, hasSchedule, scheduledStart, arrivalStart, arrivalEnd, onChanged, onError }: { jobId: string; hasSchedule: boolean; scheduledStart?: string | null; arrivalStart?: string | null; arrivalEnd?: string | null; onChanged: (message: string) => void; onError: (message: string) => void }) {
  const features = useFeatures();
  const [open, setOpen] = useState<"repeat" | "arrival" | "template" | null>(null);
  const [series, setSeries] = useState<Series | null>(null);
  const [freq, setFreq] = useState<(typeof FREQS)[number][0]>("weekly");
  const [interval, setIntervalN] = useState(1);
  const [count, setCount] = useState("12");
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateName, setTemplateName] = useState("");
  const [stamps, setStamps] = useState<Stamp[]>([]);
  const [zone, setZone] = useState("America/Chicago");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void companyTimeZone().then(setZone);
    if (features.recurring_jobs) api<Series>(`/jobs/${jobId}/series`).then(setSeries).catch(() => undefined);
    if (features.gps_stamps) api<{ stamps: Stamp[] }>(`/jobs/${jobId}/location-stamps`).then((d) => setStamps(d.stamps)).catch(() => undefined);
  }, [jobId, features.recurring_jobs, features.gps_stamps]);
  useEffect(() => {
    if (open === "template" && features.job_templates) api<{ templates: Template[] }>("/job-templates").then((d) => setTemplates(d.templates)).catch(() => undefined);
  }, [open, features.job_templates]);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    try {
      onChanged(await work());
    } catch (err) {
      onError(err instanceof Error ? err.message : "That didn't save.");
    } finally {
      setBusy(false);
    }
  }

  const duplicate = () => run(async () => {
    const data = await api<{ job: { number: string } }>(`/jobs/${jobId}/duplicate`, { method: "POST", body: JSON.stringify({}) });
    return `Copied to job ${data.job.number} (not scheduled yet).`;
  });

  const repeat = () => run(async () => {
    const occurrences = Math.min(60, Math.max(2, Number(count) || 12));
    const data = await api<Series & { label: string; created: number }>(`/jobs/${jobId}/series`, { method: "POST", body: JSON.stringify({ rule: { frequency: freq, interval, occurrences } }) });
    setSeries(data);
    setOpen(null);
    return `${data.label}. ${data.created} more visits added to the schedule.`;
  });

  const endSeries = async () => {
    if (!(await confirmAction("Stop repeating?", "Visits after this one that haven't started are removed (you can restore them from Trash on the web).", "Stop repeating"))) return;
    await run(async () => {
      const data = await api<Series & { removed: number }>(`/jobs/${jobId}/series`, { method: "PATCH", body: JSON.stringify({ action: "end" }) });
      setSeries(data);
      return `Removed ${data.removed} future visit${data.removed === 1 ? "" : "s"}.`;
    });
  };

  const setWindow = (hours: number | null) => run(async () => {
    if (hours === null) {
      await api(`/jobs/${jobId}/arrival`, { method: "PUT", body: JSON.stringify({ clear: true }) });
      return "Arrival window removed.";
    }
    if (!scheduledStart) throw new Error("Schedule the job first, then add a window.");
    const start = new Date(scheduledStart);
    const end = new Date(start.getTime() + hours * 3_600_000);
    await api(`/jobs/${jobId}/arrival`, { method: "PUT", body: JSON.stringify({ start: start.toISOString(), end: end.toISOString() }) });
    setOpen(null);
    return `Arrival window ${formatTimeInZone(start, zone)}–${formatTimeInZone(end, zone)}.`;
  });

  const applyTemplate = (template: Template) => run(async () => {
    await api(`/jobs/${jobId}/apply-template`, { method: "POST", body: JSON.stringify({ templateId: template.id }) });
    setOpen(null);
    return `Template "${template.name}" applied.`;
  });

  const saveTemplate = () => run(async () => {
    if (!templateName.trim()) throw new Error("Give the template a name.");
    await api(`/jobs/${jobId}/save-template`, { method: "POST", body: JSON.stringify({ name: templateName.trim() }) });
    setTemplateName("");
    setOpen(null);
    return "Saved as a job template.";
  });

  const chip = (on: boolean) => [ui.chip, on && ui.chipOn];
  const repeating = Boolean(series?.series && !series.series.endedAt);

  return (
    <View style={ui.card} testID="job-extras">
      <Text style={ui.cardTitle}>Job tools</Text>
      <View style={[ui.row, { flexWrap: "wrap", marginTop: 8 }]}>
        <Pressable style={ui.chip} onPress={() => void duplicate()} disabled={busy} testID="job-duplicate"><Text style={ui.chipText}>Duplicate</Text></Pressable>
        {features.recurring_jobs ? <Pressable style={chip(open === "repeat")} onPress={() => setOpen(open === "repeat" ? null : "repeat")} testID="job-repeat"><Text style={open === "repeat" ? ui.chipOnText : ui.chipText}>{repeating ? "Repeats" : "Repeat"}</Text></Pressable> : null}
        {features.arrival_windows ? <Pressable style={chip(open === "arrival")} onPress={() => setOpen(open === "arrival" ? null : "arrival")} testID="job-arrival"><Text style={open === "arrival" ? ui.chipOnText : ui.chipText}>Arrival window</Text></Pressable> : null}
        {features.job_templates ? <Pressable style={chip(open === "template")} onPress={() => setOpen(open === "template" ? null : "template")} testID="job-templates"><Text style={open === "template" ? ui.chipOnText : ui.chipText}>Templates</Text></Pressable> : null}
      </View>
      {repeating ? <Text style={ui.hint}>{series!.series!.label} · visit {(series!.jobs.findIndex((j) => j.id === jobId) + 1) || 1} of {series!.jobs.length}</Text> : null}
      {features.arrival_windows && arrivalStart && arrivalEnd ? <Text style={ui.hint}>Arrival window {formatTimeInZone(new Date(arrivalStart), zone)}–{formatTimeInZone(new Date(arrivalEnd), zone)}</Text> : null}

      {open === "repeat" ? (
        repeating ? (
          <View style={{ marginTop: 8 }}>
            {series!.jobs.slice(0, 8).map((j) => <Text key={j.id} style={ui.hint}>#{j.number} · {j.scheduledStart ? new Date(j.scheduledStart).toLocaleDateString() : "unscheduled"} · {j.status}</Text>)}
            <Pressable style={ui.secondaryFit} onPress={() => void endSeries()} disabled={busy}><Text style={ui.secondaryText}>Stop repeating after this visit</Text></Pressable>
          </View>
        ) : !hasSchedule ? (
          <Text style={ui.hint}>Schedule the first visit, then make it repeat.</Text>
        ) : (
          <View style={{ marginTop: 8 }}>
            <View style={[ui.row, { flexWrap: "wrap" }]}>
              {FREQS.map(([key, label]) => (
                <Pressable key={key} style={chip(freq === key)} onPress={() => setFreq(key)}><Text style={freq === key ? ui.chipOnText : ui.chipText}>{label}</Text></Pressable>
              ))}
            </View>
            <View style={[ui.row, { marginTop: 10 }]}>
              <Text style={ui.body}>Every</Text>
              <Pressable style={ui.chip} onPress={() => setIntervalN(Math.max(1, interval - 1))}><Text style={ui.chipText}>−</Text></Pressable>
              <Text style={ui.cardTitle}>{interval}</Text>
              <Pressable style={ui.chip} onPress={() => setIntervalN(Math.min(12, interval + 1))}><Text style={ui.chipText}>+</Text></Pressable>
              <Text style={ui.body}>{freq === "daily" ? "day(s)" : freq === "weekly" ? "week(s)" : freq === "monthly" ? "month(s)" : "year(s)"}</Text>
            </View>
            <Text style={ui.label}>Number of visits (2–60)</Text>
            <TextInput style={ui.input} keyboardType="number-pad" value={count} onChangeText={setCount} testID="repeat-count" />
            <Pressable style={[ui.primary, busy && ui.disabled]} onPress={() => void repeat()} disabled={busy} testID="repeat-save"><Text style={ui.primaryText}>Make it repeat</Text></Pressable>
          </View>
        )
      ) : null}

      {open === "arrival" ? (
        <View style={[ui.row, { flexWrap: "wrap", marginTop: 8 }]}>
          {[1, 2, 3, 4].map((h) => (
            <Pressable key={h} style={ui.chip} onPress={() => void setWindow(h)} disabled={busy}><Text style={ui.chipText}>{h}-hour window</Text></Pressable>
          ))}
          {arrivalStart ? <Pressable style={ui.chip} onPress={() => void setWindow(null)} disabled={busy}><Text style={ui.chipText}>Remove</Text></Pressable> : null}
          <Text style={ui.hint}>The window starts at the scheduled time. Reminders say "arriving between …".</Text>
        </View>
      ) : null}

      {open === "template" ? (
        <View style={{ marginTop: 8 }}>
          {templates.length ? <Text style={ui.label}>Apply a template</Text> : <Text style={ui.hint}>No templates yet. Save this job as one below.</Text>}
          {templates.map((t) => (
            <Pressable key={t.id} onPress={() => void applyTemplate(t)} disabled={busy} style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.line }}>
              <Text style={ui.link}>{t.name}</Text>
              {t.title ? <Text style={ui.hint}>{t.title}</Text> : null}
            </Pressable>
          ))}
          <Text style={ui.label}>Save this job as a template</Text>
          <TextInput style={ui.input} placeholder="Template name, e.g. 2-car garage flake" value={templateName} onChangeText={setTemplateName} testID="template-name" />
          <Pressable style={[ui.secondaryFit, busy && ui.disabled]} onPress={() => void saveTemplate()} disabled={busy}><Text style={ui.secondaryText}>Save template</Text></Pressable>
        </View>
      ) : null}

      {features.gps_stamps && stamps.length ? (
        <View style={{ marginTop: 10 }}>
          <Text style={ui.label}>Location stamps</Text>
          {stamps.map((s, i) => (
            <Pressable key={i} onPress={() => void Linking.openURL(s.mapsUrl)}>
              <Text style={ui.hint}>{s.label} · {s.name} · {formatTimeInZone(new Date(s.at), zone)} <Text style={ui.link}>Map</Text></Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}
