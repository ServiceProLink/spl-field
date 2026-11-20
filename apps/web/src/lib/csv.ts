import { API_URL, getToken } from "@/lib/api";

/** Owner-only CSV export. Fetches with the session token, then saves the file. */
export async function downloadCsv(query: string) {
  const response = await fetch(`${API_URL}/accounting/export.csv?${query}`, { headers: { authorization: `Bearer ${getToken() ?? ""}` } });
  if (!response.ok) throw new Error("Export failed.");
  const blob = await response.blob();
  const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "serviceprolink.csv";
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
