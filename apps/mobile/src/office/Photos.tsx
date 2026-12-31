import { ESTIMATE_PHOTO_CATEGORIES, JOB_PHOTO_CATEGORIES, PHOTO_CATEGORY_LABEL, type EstimatePhotoCategory, type OfflineAction, type PhotoCategory } from "@serviceprolink/shared";
import * as ImagePicker from "expo-image-picker";
import { useCallback, useEffect, useState } from "react";
import { Image, Modal, Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useFeatures } from "../features";
import { MarkedPhoto, MarkupEditor, type Stroke } from "./PhotoMarkup";
import { Text, TextInput } from "../i18n";
import { SystemSafeArea } from "../components/SystemSafeArea";
import { apiUrl, ApiError, api, getToken } from "../api";
import { runOrQueue } from "../offline";
import { loadMedia, readPhotoList, savePhotoList, type MediaSource } from "../media";
import { colors, fonts } from "../theme";
import { confirmAction, ui } from "./ui";
import { FlagIssueSheet } from "./FlagIssueSheet";
import { OptionPicker } from "./OptionPicker";

/**
 * Photos for every role. On a job: Before / Prep / Moisture Check / During / After / Issue. On an estimate: Site / Measurement / Issue.
 * Camera or library (several at once), one caption for the batch, saved on the phone when offline and uploaded later
 * (same queue as the checklist photos). An Issue needs a short note and flags it for the office; nothing is sent to the customer.
 * The server decides who can see or add photos (field techs: their own jobs and estimates only).
 */
export type PhotoTarget = { kind: "job"; id: string } | { kind: "estimate"; id: string };

type GalleryPhoto = {
  id: string;
  category: string;
  caption: string | null;
  takenByName: string | null;
  createdAt: string;
  resolvedAt?: string | null;
  showCustomer?: boolean;
  fromEstimate?: boolean;
  originCategory?: string | null;
};
type Pick = { key: string; uri: string; base64: string; contentType: string };

const contentPath = (target: PhotoTarget, photo: GalleryPhoto) => (target.kind === "job" ? `/photos/${photo.id}/content` : `/estimate-photos/${photo.id}/content`);

/** Image loaded through a short-lived signed link, scoped to this photo. */
export function AuthImage({ path, size, contain }: { path: string; size?: number; contain?: boolean }) {
  const box = size ? { width: size, height: size } : { width: "100%" as const, height: 360 };
  const [loaded, setLoaded] = useState<{ path: string; source: MediaSource } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    setLoaded(null);
    void loadMedia(path, retry > 0)
      .then(async (source) => {
        if (!source || !live) return;
        // Web only (the demo web build and QA): show a blob URL, which also works with the header fallback.
        if (Platform.OS === "web") {
          const res = await fetch(source.uri, source.headers ? { headers: source.headers } : undefined);
          const blob = res.ok ? await res.blob() : null;
          if (!blob) {
            if (live && res.status === 401 && retry === 0) setRetry(1);
            return;
          }
          if (!live) return;
          made = URL.createObjectURL(blob);
          setLoaded({ path, source: { uri: made } });
        } else {
          setLoaded({ path, source });
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path, retry]);
  useEffect(() => setRetry(0), [path]);
  if (!loaded || loaded.path !== path) return <View style={[box, { backgroundColor: colors.line }]} />;
  return <Image source={loaded.source} onError={() => { if (retry === 0) setRetry(1); }} style={[box, { backgroundColor: colors.line }]} resizeMode={contain ? "contain" : "cover"} accessibilityLabel="Job photo" />;
}

export function PhotoSection({ target, onQueued }: { target: PhotoTarget; onQueued?: () => void }) {
  const categories: { key: string; label: string }[] = target.kind === "job" ? JOB_PHOTO_CATEGORIES : ESTIMATE_PHOTO_CATEGORIES;
  const [photos, setPhotos] = useState<GalleryPhoto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState<string>("all");
  const [adding, setAdding] = useState(false);
  const [category, setCategory] = useState<string>(categories[0].key);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [caption, setCaption] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [viewing, setViewing] = useState<GalleryPhoto | null>(null);
  // "Flag an issue" (Dec 9 2026): opens the photo issue form for this job, optionally with the photo being viewed.
  const [flagIssue, setFlagIssue] = useState<{ photo: GalleryPhoto | null } | null>(null);
  // Photo markup (round 2): saved drawings by photo id, and the photo being marked up.
  const features = useFeatures();
  const { width: screenW, height: screenH } = useWindowDimensions();
  const [markups, setMarkups] = useState<Record<string, Stroke[]>>({});
  const [marking, setMarking] = useState<GalleryPhoto | null>(null);

  const load = useCallback(async () => {
    try {
      if (target.kind === "job") {
        const data = await api<{ job: { photos?: GalleryPhoto[] } }>(`/jobs/${target.id}`);
        setPhotos(data.job.photos ?? []);
        void savePhotoList(target.kind, target.id, data.job.photos ?? []);
      } else {
        const data = await api<{ photos: GalleryPhoto[] }>(`/estimates/${target.id}/photos`);
        setPhotos(data.photos);
        void savePhotoList(target.kind, target.id, data.photos);
      }
      setLoadError("");
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        const cached = await readPhotoList<GalleryPhoto>(target.kind, target.id);
        if (cached) setPhotos(cached);
      }
      setLoadError(err instanceof ApiError && err.status === 0 ? "Offline. Photos already on the phone upload when you're back online." : "Photos didn't load.");
    } finally {
      setLoaded(true);
    }
  }, [target.kind, target.id]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!features.photo_markup || !photos.length) return;
    api<{ markups: Record<string, Stroke[]> }>(`/photo-markup/${target.kind}/lookup`, { method: "POST", body: JSON.stringify({ ids: photos.map((p) => p.id) }) }).then((d) => setMarkups(d.markups)).catch(() => undefined);
  }, [photos, features.photo_markup, target.kind]);

  async function pick(source: "camera" | "library") {
    setError("");
    setNotice("");
    try {
      // Android uses the system photo picker for the library (no storage/media permission, per Google Play's photo policy).
      const permission =
        source === "camera"
          ? await ImagePicker.requestCameraPermissionsAsync()
          : Platform.OS === "android"
            ? { granted: true }
            : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setError(source === "camera" ? "Camera permission is off. Choose from the photo library instead." : "Photo library permission is off.");
        return;
      }
      const result =
        source === "camera"
          ? await ImagePicker.launchCameraAsync({ base64: true, quality: 0.5, allowsEditing: false })
          : await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.5, mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 10 });
      if (result.canceled) return;
      const next: Pick[] = [];
      for (const asset of result.assets) {
        const dataUrl = asset.uri.startsWith("data:") ? asset.uri : "";
        const base64 = asset.base64 ?? (dataUrl ? dataUrl.split(",")[1] : "");
        if (!base64) continue;
        const contentType = asset.mimeType || (dataUrl ? dataUrl.slice(5, dataUrl.indexOf(";")) : "") || "image/jpeg";
        next.push({ key: `${Date.now()}-${next.length}-${Math.random().toString(36).slice(2, 7)}`, uri: asset.uri, base64, contentType });
      }
      if (!next.length) setError("That photo didn't include image data. Try again.");
      else setPicks((current) => [...current, ...next].slice(0, 20));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The photo couldn't be added.");
    }
  }

  const isIssue = category === "issue";
  const note = caption.trim();
  const needsNote = isIssue && note.length < 3;

  async function save() {
    if (!picks.length || needsNote) return;
    if (isIssue) {
      const ok = await confirmAction("Flag this for the office?", "The office will see this issue photo and your note. Nothing is sent to the customer.", "Flag it");
      if (!ok) return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    let sent = 0;
    let queued = 0;
    const failed: Pick[] = [];
    let firstError = "";
    for (const item of picks) {
      const action: OfflineAction =
        target.kind === "job"
          ? { kind: "photo", jobId: target.id, category: category as PhotoCategory, caption: note || null, contentType: item.contentType, dataBase64: item.base64 }
          : { kind: "estimate_photo", estimateId: target.id, category: category as EstimatePhotoCategory, caption: note || null, contentType: item.contentType, dataBase64: item.base64 };
      try {
        const outcome = await runOrQueue(action, async () => {
          await api(target.kind === "job" ? `/jobs/${target.id}/photos` : `/estimates/${target.id}/photos`, {
            method: "POST",
            body: JSON.stringify({ contentType: item.contentType, dataBase64: item.base64, category, caption: note || null }),
          });
        });
        if (outcome === "queued") queued += 1;
        else sent += 1;
      } catch (err) {
        failed.push(item);
        if (!firstError) firstError = err instanceof Error ? err.message : "A photo didn't save.";
      }
    }
    setBusy(false);
    setPicks(failed);
    if (failed.length) setError(`${failed.length} photo${failed.length === 1 ? "" : "s"} didn't save. ${firstError}`);
    const parts: string[] = [];
    if (sent) parts.push(`${sent} photo${sent === 1 ? "" : "s"} saved${isIssue ? " and flagged for the office" : ""}.`);
    if (queued) parts.push(`${queued} photo${queued === 1 ? "" : "s"} saved on this phone. ${queued === 1 ? "It uploads" : "They upload"} when you're back online.`);
    if (parts.length) setNotice(parts.join(" "));
    if (!failed.length) {
      setCaption("");
      setAdding(false);
    }
    if (queued) onQueued?.();
    if (sent) await load();
  }

  const shown = photos.filter((photo) => filter === "all" || photo.category === filter || (photo.fromEstimate && photo.originCategory === filter));
  const filterKeys = categories.filter((item) => photos.some((photo) => photo.category === item.key));
  const label = (photo: GalleryPhoto) => (photo.fromEstimate && photo.originCategory ? `From estimate · ${PHOTO_CATEGORY_LABEL[photo.originCategory] ?? photo.originCategory}` : PHOTO_CATEGORY_LABEL[photo.category] ?? photo.category);

  return (
    <View testID="photo-section">
      <View style={[ui.between, { marginTop: 18 }]}>
        <Text style={[ui.section, { marginTop: 0 }]}>Photos{photos.length ? ` (${photos.length})` : ""}</Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
        {target.kind === "job" ? (
          <Pressable accessibilityRole="button" onPress={() => { setFlagIssue({ photo: null }); setNotice(""); }} testID="photos-flag-issue" style={[ui.secondaryFit, { marginTop: 0, paddingVertical: 8, paddingHorizontal: 12 }]}>
            <Text style={[ui.secondaryText, { color: colors.attention }]}>Flag an issue</Text>
          </Pressable>
        ) : null}
        {!adding ? (
          <Pressable accessibilityRole="button" onPress={() => { setAdding(true); setNotice(""); }} testID="photos-add" style={[ui.secondaryFit, { marginTop: 0, paddingVertical: 8, paddingHorizontal: 14, alignSelf: "flex-start" }]}>
            <Text style={ui.secondaryText}>Add photos</Text>
          </Pressable>
        ) : null}
        </View>
      </View>
      {notice ? <Text style={ui.notice} testID="photos-notice">{notice}</Text> : null}
      {adding ? (
        <View style={ui.card} testID="photos-panel">
          <Text style={ui.cardTitle}>Add photos</Text>
          {categories.length > 4 ? (
            <OptionPicker label="Photo category" options={categories.map((item) => ({ id: item.key, label: item.label }))} value={category} onChange={(id) => { if (id) setCategory(id as PhotoCategory); }} allowEmpty={false} emptyLabel="Category" searchable={false} testID="photo-category" />
          ) : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
              {categories.map((item) => (
                <Pressable key={item.key} accessibilityRole="button" accessibilityState={{ selected: category === item.key }} testID={`photo-cat-${item.key}`} onPress={() => setCategory(item.key)} style={[{ borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, paddingVertical: 8, paddingHorizontal: 14, alignItems: "center" }, category === item.key && { borderColor: colors.accent, backgroundColor: colors.tint }]}>
                  <Text style={ui.secondaryText}>{item.label}</Text>
                </Pressable>
              ))}
            </View>
          )}
          <View style={ui.row}>
            <Pressable accessibilityRole="button" style={ui.secondary} onPress={() => void pick("camera")} testID="photos-camera"><Text style={ui.secondaryText}>Take photo</Text></Pressable>
            <Pressable accessibilityRole="button" style={ui.secondary} onPress={() => void pick("library")} testID="photos-library"><Text style={ui.secondaryText}>Choose from library</Text></Pressable>
          </View>
          {picks.length ? (
            <ScrollView horizontal style={{ marginTop: 12 }} testID="photos-picked">
              {picks.map((item) => (
                <View key={item.key} style={{ marginRight: 8 }}>
                  <Image source={{ uri: item.uri }} style={{ width: 84, height: 84, borderRadius: 8 }} />
                  <Pressable onPress={() => setPicks((current) => current.filter((other) => other.key !== item.key))} accessibilityRole="button" accessibilityLabel="Remove photo" style={{ position: "absolute", top: 2, right: 2, backgroundColor: colors.navy, borderRadius: 10, width: 20, height: 20, alignItems: "center", justifyContent: "center" }}>
                    <Text style={{ color: colors.white, fontFamily: fonts.bold, fontSize: 12 }}>✕</Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : <Text style={ui.hint}>Take a photo or pick several from your library.</Text>}
          <Text style={ui.label}>{isIssue ? "What's the issue? (required)" : "Caption (optional)"}</Text>
          <TextInput style={ui.input} value={caption} onChangeText={setCaption} placeholder={isIssue ? "e.g. Moisture coming up near the drain" : "e.g. Back wall, left side"} maxLength={300} testID="photos-caption" />
          {isIssue ? <Text style={ui.hint}>Issue photos are flagged for the office. Nothing is sent to the customer.</Text> : null}
          {error ? <Text style={ui.error} testID="photos-error">{error}</Text> : null}
          <Pressable accessibilityRole="button" style={[ui.primary, (!picks.length || needsNote || busy) && ui.disabled]} disabled={!picks.length || needsNote || busy} onPress={() => void save()} testID="photos-save">
            <Text style={ui.primaryText}>{busy ? "Saving…" : picks.length ? `Save ${picks.length} photo${picks.length === 1 ? "" : "s"}` : "Save photos"}</Text>
          </Pressable>
          <Pressable onPress={() => { setAdding(false); setPicks([]); setCaption(""); setError(""); }} accessibilityRole="button"><Text style={[ui.link, { textAlign: "center", marginTop: 12 }]}>Cancel</Text></Pressable>
        </View>
      ) : null}

      {loadError ? <Text style={ui.hint}>{loadError}</Text> : null}
      {loaded && !photos.length && !loadError ? <Text style={ui.meta}>No photos yet.</Text> : null}
      {filterKeys.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
          {[{ key: "all", label: "All" }, ...filterKeys].map((item) => (
            <Pressable key={item.key} onPress={() => setFilter(item.key)} accessibilityRole="button" accessibilityState={{ selected: filter === item.key }} testID={`photo-filter-${item.key}`} style={{ borderWidth: 1, borderColor: filter === item.key ? colors.accent : colors.line, backgroundColor: filter === item.key ? colors.tint : colors.panel, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 }}>
              <Text style={{ fontFamily: fonts.semibold, color: colors.ink, fontSize: 13 }}>{item.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 10 }} testID="photo-gallery">
        {shown.map((photo) => (
          <Pressable key={photo.id} accessibilityRole="button" accessibilityLabel={`${label(photo)} photo`} onPress={() => setViewing(photo)} style={{ width: 104 }} testID="photo-thumb">
            <AuthImage path={contentPath(target, photo)} size={104} />
            {markups[photo.id]?.length ? <View style={{ position: "absolute", top: 4, left: 4, backgroundColor: colors.accent, borderRadius: 8, paddingHorizontal: 5 }}><Text style={{ fontFamily: fonts.bold, fontSize: 11, color: colors.onAccent }}>✎</Text></View> : null}
            <Text numberOfLines={1} style={{ fontFamily: fonts.bold, fontSize: 11, marginTop: 4, color: photo.category === "issue" ? colors.attention : colors.accentText }}>{label(photo)}</Text>
            {photo.caption ? <Text numberOfLines={2} style={{ fontFamily: fonts.body, fontSize: 11, color: colors.muted }}>{photo.caption}</Text> : null}
          </Pressable>
        ))}
      </View>

      <Modal visible={Boolean(viewing)} animationType="fade" transparent onRequestClose={() => setViewing(null)}>
        <SystemSafeArea style={{ flex: 1, backgroundColor: "rgba(14,28,51,0.96)", padding: 16, justifyContent: "center" }}>
          {viewing ? (
            <>
              {features.photo_markup && markups[viewing.id]?.length ? <MarkedPhoto path={contentPath(target, viewing)} strokes={markups[viewing.id]!} maxWidth={Math.min(screenW, 720) - 32} maxHeight={screenH * 0.55} /> : <AuthImage path={contentPath(target, viewing)} contain />}
              <Text style={{ color: colors.white, fontFamily: fonts.bold, marginTop: 12 }}>{label(viewing)}{viewing.resolvedAt ? " · handled" : ""}</Text>
              {viewing.caption ? <Text style={{ color: colors.white, fontFamily: fonts.body, marginTop: 4 }}>{viewing.caption}</Text> : null}
              <Text style={{ color: colors.navyMuted, fontFamily: fonts.body, marginTop: 4 }}>{[viewing.takenByName, new Date(viewing.createdAt).toLocaleString()].filter(Boolean).join(" · ")}</Text>
              {target.kind === "estimate" && viewing.category !== "issue" ? (
                <Pressable accessibilityRole="button" testID="photo-show-customer" style={{ marginTop: 12 }} onPress={() => void api(`/photos/${viewing.id}/customer-visible`, { method: "PATCH", body: JSON.stringify({ visible: !viewing.showCustomer }) }).then(() => { const next = !viewing.showCustomer; setViewing({ ...viewing, showCustomer: next }); setPhotos((all) => all.map((item) => (item.id === viewing.id ? { ...item, showCustomer: next } : item))); }).catch(() => setLoadError("Only the office can choose photos for the customer's copy."))}>
                  <Text style={{ color: colors.white, fontFamily: fonts.semibold }}>{viewing.showCustomer ? "✓ Shown on the customer's estimate (tap to hide)" : "Show on the customer's estimate"}</Text>
                </Pressable>
              ) : null}
              {features.photo_markup ? (
                <Pressable onPress={() => { const photo = viewing; setViewing(null); setMarking(photo); }} accessibilityRole="button" testID="photo-markup" style={[ui.secondaryFit, { marginTop: 12, alignSelf: "stretch" }]}>
                  <Text style={ui.secondaryText}>{markups[viewing.id]?.length ? "Edit markup" : "Mark up"}</Text>
                </Pressable>
              ) : null}
              {target.kind === "job" ? (
                <View style={{ marginTop: 12, gap: 8 }}>
                  <Text style={{ color: colors.white, fontFamily: fonts.semibold }}>Tag this photo</Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {JOB_PHOTO_CATEGORIES.filter((item) => item.key !== "issue").map((item) => (
                      <Pressable key={item.key} accessibilityRole="button" testID={`photo-retag-${item.key}`} onPress={() => void api(`/photos/${viewing.id}`, { method: "PATCH", body: JSON.stringify({ category: item.key }) }).then(() => { setViewing({ ...viewing, category: item.key }); setPhotos((all) => all.map((photo) => (photo.id === viewing.id ? { ...photo, category: item.key } : photo))); }).catch(() => setLoadError("That tag didn't save."))} style={[{ borderWidth: 1.5, borderColor: viewing.category === item.key ? colors.accent : colors.line, borderRadius: 10, paddingVertical: 8, paddingHorizontal: 12 }]}>
                        <Text style={{ color: colors.white, fontFamily: fonts.semibold }}>{item.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
              {target.kind === "job" ? (
                <Pressable onPress={() => { const photo = viewing; setViewing(null); setFlagIssue({ photo }); }} accessibilityRole="button" testID="photo-flag-issue" style={[ui.secondaryFit, { marginTop: 12, alignSelf: "stretch" }]}>
                  <Text style={ui.secondaryText}>Flag an issue with this photo</Text>
                </Pressable>
              ) : null}
              <Pressable onPress={() => setViewing(null)} accessibilityRole="button" testID="photo-close" style={[ui.primary, { marginTop: 16 }]}><Text style={ui.primaryText}>Close</Text></Pressable>
            </>
          ) : null}
        </SystemSafeArea>
      </Modal>
    {marking ? (
      <MarkupEditor
        visible
        kind={target.kind}
        photoId={marking.id}
        path={contentPath(target, marking)}
        initial={markups[marking.id] ?? []}
        maxWidth={Math.min(screenW, 720) - 32}
        maxHeight={screenH * 0.6}
        onClose={() => { const photo = marking; setMarking(null); setViewing(photo); }}
        onSaved={(strokes) => { const photo = marking; setMarkups((all) => ({ ...all, [photo.id]: strokes })); setMarking(null); setViewing(photo); setNotice("Markup saved. The original photo is unchanged."); }}
      />
    ) : null}
    {target.kind === "job" ? (
      <FlagIssueSheet
        visible={Boolean(flagIssue)}
        job={{ id: target.id, label: "This job" }}
        existingPhoto={flagIssue?.photo ? { id: flagIssue.photo.id, path: contentPath(target, flagIssue.photo) } : null}
        onClose={() => setFlagIssue(null)}
        onFlagged={() => { setFlagIssue(null); setNotice("Issue flagged for the office. You can see it under Photo issues."); }}
      />
    ) : null}
    </View>
  );
}