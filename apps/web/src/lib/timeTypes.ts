export type Shift = {
  id: string;
  userId: string;
  userName: string | null;
  job: { id: string; number: string | null; title: string | null } | null;
  clockIn: string;
  clockOut: string | null;
  status: "open" | "closed" | "approved";
  origin: string;
  note: string | null;
  hours: number;
  breakMinutes: number;
  onBreak: boolean;
  breaks: { id: string; startedAt: string; endedAt: string | null; paid: boolean }[];
  location: { in: { lat: number; lng: number; accuracy: number | null } | null; out: { lat: number; lng: number; accuracy: number | null } | null } | null;
  approvedAt: string | null;
  approvedBy: string | null;
  hourlyRate?: number | null;
  laborCost?: number | null;
  day?: string;
};

export type JobChoice = { id: string; number: string; label: string; today: boolean; status: string };

export type ClockStatus = {
  timezone: string;
  current: Shift | null;
  todayHours: number;
  weekHours: number;
  week: { start: string; label: string };
  jobs: JobChoice[];
  canManage: boolean;
};

export type PersonWeek = {
  userId: string;
  name: string;
  role: string;
  payType: string | null;
  byDay: Record<string, number>;
  total: number;
  approvedHours: number;
  pendingCount: number;
  openCount: number;
  overtime: number;
  hourlyRate?: number | null;
  burdenPercent?: number | null;
  loadedRate?: number | null;
  laborCost?: number;
};

export type Timesheet = {
  week: { start: string; label: string; days: { key: string; label: string }[]; prev: string; next: string; timezone: string };
  canManage: boolean;
  canSeePay: boolean;
  viewer: { id: string; canApproveOwn: boolean };
  userId: string | null;
  summary: PersonWeek[];
  entries: Shift[];
  totals: { hours: number; approvedHours: number; pending: number; laborCost?: number };
  pendingRequests: number;
};

export type EditRequest = {
  id: string;
  kind: "change" | "add" | "delete";
  status: "pending" | "approved" | "rejected";
  userId: string;
  userName: string;
  shiftId: string | null;
  current: { clockIn: string | null; clockOut: string | null; jobNumber: string | null } | null;
  proposed: { clockIn: string | null; clockOut: string | null; jobNumber: string | null; breakMinutes: number | null };
  reason: string;
  reviewedBy: string | null;
  reviewNote: string | null;
  createdAt: string;
};

export const STATUS_LABEL: Record<Shift["status"], string> = { open: "Clocked in", closed: "Waiting for approval", approved: "Approved" };
export const STATUS_CLASS: Record<Shift["status"], string> = { open: "bg-tint text-accent", closed: "bg-amber-50 text-amber-800", approved: "bg-emerald-50 text-emerald-700" };

export function mapLink(point: { lat: number; lng: number } | null | undefined): string | null {
  return point ? `https://www.google.com/maps?q=${point.lat},${point.lng}` : null;
}
