import { API_URL, getToken } from "@/lib/api";

/** Owner-only CSV export. Fetches with the session token, then saves the file. */
export async function downloadCsv(query: string, path = "/accounting/export.csv") {
  const response = await fetch(`${API_URL}${path}?${query}`, { headers: { authorization: `Bearer ${getToken() ?? ""}` } });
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

/** Build a CSV in the browser from rows and save it. */
export function saveCsv(name: string, rows: (string | number)[][]) {
  const text = rows.map((row) => row.map((cell) => { const value = String(cell ?? ""); return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value; }).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
