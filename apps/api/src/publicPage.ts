import { readFileSync } from "node:fs";
import { many, one, type DB } from "./db";

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderSharePage(db: DB, token: string): { status: number; html: string } | { status: number; photo?: { path: string; contentType: string } } {
  const link = one<{ job_id: string; expires_at: string; company_id: string }>(
    db,
    `SELECT job_id, expires_at, company_id FROM share_links WHERE token = ?`,
    token,
  );
  if (!link || new Date(link.expires_at).getTime() < Date.now()) {
    return { status: 404, html: page("Link expired", "<p>This job link has expired.</p>") };
  }
  const job = one<Record<string, unknown>>(
    db,
    `SELECT j.*, c.first_name, c.last_name FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.id = ?`,
    link.job_id,
  );
  if (!job) return { status: 404, html: page("Missing job", "<p>This job is no longer available.</p>") };
  const photos = many<{ id: string; category: string }>(db, `SELECT id, category FROM photos WHERE job_id = ? AND category <> 'issue' ORDER BY created_at`, link.job_id);
  const signature = one<{ signer_name: string; storage_path: string }>(
    db,
    `SELECT signer_name, storage_path FROM signatures WHERE job_id = ? ORDER BY created_at DESC LIMIT 1`,
    link.job_id,
  );
  let signatureHtml = "<p>No signature collected.</p>";
  if (signature) {
    const svg = readFileSync(signature.storage_path, "utf8");
    if (svg.includes("<svg") && !svg.includes("<script")) signatureHtml = `<p>Signed by ${esc(signature.signer_name)}</p>${svg}`;
  }
  const photoHtml = photos.length
    ? photos.map((photo) => `<figure><img src="/public/jobs/${esc(token)}/photos/${esc(photo.id)}" alt="${esc(photo.category)} photo"/><figcaption>${esc(photo.category)}</figcaption></figure>`).join("")
    : "<p>No photos yet.</p>";
  const html = page(
    `${esc(job.number)} ${esc(job.title)}`,
    `<p class="meta">${esc(job.first_name)} ${esc(job.last_name)} · ${esc(job.status)}</p>
     <p>${esc(job.address1)} ${esc(job.city)} ${esc(job.state)} ${esc(job.postal_code)}</p>
     <h2>Photos</h2><div class="grid">${photoHtml}</div>
     <h2>Signature</h2>${signatureHtml}`,
  );
  return { status: 200, html };
}

export function sharePhoto(db: DB, token: string, photoId: string): { path: string; contentType: string } | null {
  const link = one<{ job_id: string; expires_at: string }>(db, `SELECT job_id, expires_at FROM share_links WHERE token = ?`, token);
  if (!link || new Date(link.expires_at).getTime() < Date.now()) return null;
  const photo = one<{ storage_path: string; content_type: string }>(
    db,
    `SELECT storage_path, content_type FROM photos WHERE id = ? AND job_id = ? AND category <> 'issue'`,
    photoId,
    link.job_id,
  );
  if (!photo) return null;
  return { path: photo.storage_path, contentType: photo.content_type };
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${title}</title>
<style>
  body { margin: 0; font-family: "Source Sans 3", "Segoe UI", sans-serif; background: #f3efe6; color: #1c1915; }
  main { max-width: 880px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-family: "Barlow Condensed", "Arial Narrow", sans-serif; font-weight: 600; letter-spacing: 0.02em; font-size: 40px; margin-bottom: 0; }
  .meta { color: #4a433a; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 12px; }
  img { width: 100%; border-radius: 8px; background: white; }
  figure { margin: 0; }
  figcaption { font-size: 13px; text-transform: capitalize; }
</style></head><body><main><p>ServiceProLink</p><h1>${title}</h1>${body}</main></body></html>`;
}
