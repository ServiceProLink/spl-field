"use client";

import { useEffect, useState } from "react";
import { JOB_PHOTO_CATEGORIES, PHOTO_CATEGORY_LABEL } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { DeleteButton } from "@/components/confirm-delete";
import { API_URL, api, getToken } from "@/lib/api";

type Photo = { id: string; category: string; takenBy?: string | null };
type Marketing = {
  photoChecklist: { warning: string | null; complete: boolean; hasBefore: boolean; hasAfter: boolean };
  photos: { id: string; category: string }[];
  collage: { id: string; contentType: string } | null;
  photoMarketingConsent: boolean;
  afterPhoto: { id: string } | null;
  posts: { google: { body: string; photo: { id: string } | null; policy?: string } | null; facebook: { body: string } | null };
  review: {
    alreadyRequested: boolean;
    requestedAt: string | null;
    reviewUrl: string;
    canSend: boolean;
    blockedReason: string | null;
    sms: { to: string | null; body: string };
    email: { to: string | null; subject: string; body: string; html?: string };
    afterPhoto: { downloadUrl: string; viewUrl: string; note: string } | null;
  };
};

export function JobPhotoBoard({ jobId, photos, office, me, onChanged }: { jobId: string; photos: Photo[]; office: boolean; me: string; onChanged: () => void }) {
  const [busy, setBusy] = useState("");
  async function tag(photoId: string, category: string) {
    setBusy(photoId);
    try {
      await api(`/photos/${photoId}`, { method: "PATCH", body: JSON.stringify({ category }) });
      onChanged();
    } finally {
      setBusy("");
    }
  }
  return (
    <section className="rounded-lg border border-line bg-white p-3 text-xs" data-testid="job-photo-board">
      <p className="font-semibold">Photos</p>
      <p className="mt-1 text-muted">Tag each shot Before, Prep / Moisture Check, or After so the office can build the marketing graphic.</p>
      <div className="mt-2 grid grid-cols-1 gap-2">
        {photos.map((photo) => (
          <div key={photo.id} className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt={PHOTO_CATEGORY_LABEL[photo.category] ?? photo.category} className="h-16 w-full rounded object-cover" src={`${API_URL}/photos/${photo.id}/content?access_token=${getToken() ?? ""}`} />
            <select
              aria-label={`Tag photo ${photo.id}`}
              className="mt-1 h-8 w-full rounded border border-line bg-white px-1 text-[11px]"
              title={PHOTO_CATEGORY_LABEL[photo.category] ?? photo.category}
              value={photo.category}
              disabled={busy === photo.id}
              data-testid={`photo-tag-${photo.id}`}
              onChange={(event) => void tag(photo.id, event.target.value)}
            >
              {JOB_PHOTO_CATEGORIES.filter((item) => item.key !== "issue" || photo.category === "issue").map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </select>
            {office || (me && photo.takenBy === me) ? <DeleteButton kind="photo" id={photo.id} noun="photo" variant="danger" className="absolute right-1 top-1 h-6 px-2 text-[10px]" onDeleted={onChanged}>Delete</DeleteButton> : null}
          </div>
        ))}
      </div>
      {photos.length === 0 ? <p className="mt-1 text-muted">No photos yet.</p> : null}
    </section>
  );
}

export function JobMarketingPanel({ jobId, status, photos }: { jobId: string; status: string; photos: Photo[] }) {
  const [data, setData] = useState<Marketing | null>(null);
  const [beforeId, setBeforeId] = useState("");
  const [afterId, setAfterId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const next = await api<Marketing>(`/jobs/${jobId}/marketing`);
    setData(next);
    setBeforeId((current) => current || next.photos.find((photo) => photo.category === "before")?.id || "");
    setAfterId((current) => current || next.photos.find((photo) => photo.category === "after")?.id || "");
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Marketing didn't load."));
  }, [jobId, photos.length, status]);

  async function copy(text: string, label: string) {
    await navigator.clipboard.writeText(text);
    setNotice(`${label} copied.`);
  }

  if (!data) return <section className="rounded-lg border border-line bg-white p-3 text-xs">{error || "Loading marketing…"}</section>;

  const beforePhotos = photos.filter((photo) => photo.category === "before");
  const afterPhotos = photos.filter((photo) => photo.category === "after");
  const collageUrl = data.collage ? `${API_URL}/jobs/${jobId}/marketing/collage/${data.collage.id}/content?access_token=${getToken() ?? ""}` : "";
  const photoLabel = (photo: Photo, index: number) => `${PHOTO_CATEGORY_LABEL[photo.category] ?? photo.category} photo ${index + 1}`;

  return (
    <section className="rounded-lg border border-line bg-white p-3 text-xs" data-testid="job-marketing">
      <h2 className="text-sm font-medium">Marketing</h2>
      <p className="mt-1 text-muted">Before/After graphic, Google Business Profile and Facebook drafts, and a one-time review request. SPL Field never posts these for you.</p>
      <label className="mt-2 flex items-start gap-2" data-testid="job-photo-consent">
        <input type="checkbox" checked={data.photoMarketingConsent} onChange={(event) => {
          void api(`/jobs/${jobId}/marketing/consent`, { method: "PATCH", body: JSON.stringify({ consent: event.target.checked }) }).then(() => load()).catch((err) => setError(err instanceof Error ? err.message : "Consent didn't save."));
        }} />
        <span>Use this job&apos;s finished-floor photo in review requests and marketing. Defaults to the company estimate photo-release setting.</span>
      </label>
      {data.photoChecklist.warning ? <p className="mt-2 rounded border border-dashed border-[#e0b000] bg-[#fffbea] px-2 py-1 text-[#5c4300]" data-testid="photo-complete-warning">{data.photoChecklist.warning}</p> : <p className="mt-2 text-accent">Before and After photos are on this job.</p>}
      {error ? <p className="mt-2 text-attention">{error}</p> : null}
      {notice ? <p className="mt-2 text-accent" role="status">{notice}</p> : null}

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1">Before photo
          <select className="h-8 rounded border border-line px-2" value={beforeId} onChange={(event) => setBeforeId(event.target.value)} data-testid="collage-before">
            <option value="">Choose…</option>
              {beforePhotos.map((photo, index) => <option key={photo.id} value={photo.id}>{photoLabel(photo, index)}</option>)}
          </select>
        </label>
        <label className="grid gap-1">After photo
          <select className="h-8 rounded border border-line px-2" value={afterId} onChange={(event) => setAfterId(event.target.value)} data-testid="collage-after">
            <option value="">Choose…</option>
              {afterPhotos.map((photo, index) => <option key={photo.id} value={photo.id}>{photoLabel(photo, index)}</option>)}
          </select>
        </label>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" data-testid="build-collage" disabled={busy || !beforeId || !afterId} onClick={() => {
          setBusy(true); setError("");
          void api(`/jobs/${jobId}/marketing/collage`, { method: "POST", body: JSON.stringify({ beforePhotoId: beforeId, afterPhotoId: afterId }) })
            .then(() => load())
            .then(() => setNotice("Before/After graphic is ready."))
            .catch((err) => setError(err instanceof Error ? err.message : "Couldn't build the graphic."))
            .finally(() => setBusy(false));
        }}>Build Before/After Graphic</Button>
        {data.collage ? <Button type="button" size="sm" variant="outline" data-testid="download-collage" onClick={() => {
          void fetch(collageUrl).then(async (response) => {
            if (!response.ok) throw new Error("Couldn't download the graphic.");
            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `before-after-${jobId}.${blob.type.includes("svg") ? "svg" : "png"}`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
            setNotice("Before/After image downloaded.");
          }).catch((err) => setError(err instanceof Error ? err.message : "Couldn't download the graphic."));
        }}>Download Before/After Image</Button> : null}
      </div>
      {collageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img alt="Before and after graphic" className="mt-3 w-full rounded border border-line" src={collageUrl} />
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" data-testid="draft-posts" disabled={busy} onClick={() => {
          setBusy(true); setError("");
          void api(`/jobs/${jobId}/marketing/posts`, { method: "POST", body: JSON.stringify({}) })
            .then(() => load())
            .then(() => setNotice("Google and Facebook drafts are ready to copy."))
            .catch((err) => setError(err instanceof Error ? err.message : "Couldn't draft the posts."))
            .finally(() => setBusy(false));
        }}>{data.posts.google || data.posts.facebook ? "Regenerate Google and Facebook posts" : "Draft Google and Facebook posts"}</Button>
      </div>
      {data.posts.google ? (
        <div className="mt-3 rounded border border-line bg-paper p-2">
          <p className="font-semibold">Google Business Profile</p>
          <p className="mt-1 text-muted">Use a clean After photo only. No collage, border, or text overlay.</p>
          <pre className="mt-1 whitespace-pre-wrap font-sans" data-testid="google-post">{data.posts.google.body}</pre>
          {data.afterPhoto ? (
            <div className="mt-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img alt="Clean after photo" className="h-40 w-full max-w-sm rounded border border-line object-cover" src={`${API_URL}/jobs/${jobId}/marketing/after-photo/content?access_token=${getToken() ?? ""}`} />
              <Button type="button" size="sm" variant="outline" className="mt-2" data-testid="download-after-photo" onClick={() => {
                void fetch(`${API_URL}/jobs/${jobId}/marketing/after-photo/content?access_token=${getToken() ?? ""}`).then(async (response) => {
                  if (!response.ok) throw new Error("Couldn't download the After photo.");
                  const blob = await response.blob();
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = `finished-floor-${jobId}.png`;
                  link.click();
                  setTimeout(() => URL.revokeObjectURL(url), 1500);
                }).catch((err) => setError(err instanceof Error ? err.message : "Couldn't download the After photo."));
              }}>Download clean After photo</Button>
            </div>
          ) : <p className="mt-1 text-muted">Turn on photo marketing consent and tag an After photo to use a clean listing photo.</p>}
          <Button type="button" size="sm" className="mt-2" data-testid="copy-google" onClick={() => void copy(data.posts.google!.body, "Google post")}>Copy Post</Button>
        </div>
      ) : null}
      {data.posts.facebook ? (
        <div className="mt-3 rounded border border-line bg-paper p-2">
          <p className="font-semibold">Facebook</p>
          <p className="mt-1 text-muted">Facebook can use the branded Before/After collage above.</p>
          <pre className="mt-1 whitespace-pre-wrap font-sans" data-testid="facebook-post">{data.posts.facebook.body}</pre>
          <Button type="button" size="sm" className="mt-2" data-testid="copy-facebook" onClick={() => void copy(data.posts.facebook!.body, "Facebook post")}>Copy Post</Button>
        </div>
      ) : null}

      {status === "complete" ? (
        <div className="mt-4 border-t border-line pt-3" data-testid="review-request-panel">
          <p className="font-semibold">Review request</p>
          {data.review.alreadyRequested ? <p className="mt-1 text-muted">Already sent {data.review.requestedAt ? `on ${new Date(data.review.requestedAt).toLocaleString()}` : ""}. This customer will not be asked again.</p> : null}
          {data.review.blockedReason && !data.review.alreadyRequested ? <p className="mt-1 text-attention">{data.review.blockedReason}</p> : null}
          <p className="mt-1 text-[11px] font-semibold uppercase text-muted">Text</p>
          <p className="mt-1 whitespace-pre-wrap rounded bg-paper p-2" data-testid="review-sms">{data.review.sms.body}</p>
          <p className="mt-2 text-[11px] font-semibold uppercase text-muted">Email</p>
          <p className="mt-1 whitespace-pre-wrap rounded bg-paper p-2" data-testid="review-email">{data.review.email.body}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" data-testid="send-review-request" disabled={busy || !data.review.canSend} onClick={() => {
              setBusy(true); setError("");
              void api<{ notice: string }>(`/jobs/${jobId}/review-request`, { method: "POST", body: JSON.stringify({}) })
                .then((result) => { setNotice(result.notice); return load(); })
                .catch((err) => setError(err instanceof Error ? err.message : "Couldn't send the review request."))
                .finally(() => setBusy(false));
            }}>Send Review Request</Button>
            {data.review.reviewUrl ? <Button type="button" size="sm" variant="outline" data-testid="copy-review-link" onClick={() => void copy(data.review.reviewUrl, "Review link")}>Copy review link</Button> : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
