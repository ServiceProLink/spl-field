/** What GET /home returns for the office dashboard. Month-to-date numbers come from Reporting, not from every job ever. */
export type HomeCard = { count: number; amount?: number; label: string };
export type HomeKpi = { key: string; label: string; value: number | null; money: boolean; percent?: boolean; delta: number | null; note?: string };
export type HomeEmployee = {
  id: string;
  number: string;
  status: string;
  scheduledStart: string | null;
  crewName: string | null;
  assigneeName: string | null;
  customerName: string;
};
export type HomeSummary = {
  today: string;
  cards: { estimates: HomeCard; jobs: HomeCard; invoices: HomeCard | null };
  monthToDate: HomeKpi[] | null;
  boardCount: number;
  employeeStatus: HomeEmployee[];
  unopenedEstimates?: { settings: { enabled: boolean; autoFollowUp: boolean }; estimates: { id: string; number: string; customerName: string; sentAt: string }[] };
};

export type HomeKpiView = { key: string; label: string; value: string; note?: string };
export type HomeEmployeeView = { id: string; number: string; who: string; customerName: string };

export const EMPTY_HOME_SUMMARY: HomeSummary = {
  today: "",
  cards: {
    estimates: { count: 0, label: "Open estimates" },
    jobs: { count: 0, label: "Unscheduled jobs" },
    invoices: { count: 0, label: "Open invoices" },
  },
  monthToDate: null,
  boardCount: 0,
  employeeStatus: [],
};

function money(value: number | null | undefined): string {
  return `$${Number(value ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatHomeKpiValue(kpi: HomeKpi): string {
  if (kpi.value === null || kpi.value === undefined) return "—";
  if (kpi.money) return money(kpi.value);
  if (kpi.percent) return `${kpi.value}%`;
  return String(kpi.value);
}

/** Cards, month-to-date, and employee status the Home page renders. It does not recount jobs on its own. */
export function homePageModel(home: HomeSummary) {
  const monthToDate: HomeKpiView[] = (home.monthToDate ?? []).map((kpi) => ({
    key: kpi.key,
    label: kpi.label,
    value: formatHomeKpiValue(kpi),
    note: kpi.key === "revenue" ? "Not profit" : kpi.note,
  }));
  monthToDate.push({ key: "board", label: "Jobs on the board", value: String(home.boardCount ?? 0) });
  return {
    openEstimates: `${home.cards.estimates.count} ${home.cards.estimates.label}`,
    unscheduledJobs: `${home.cards.jobs.count} ${home.cards.jobs.label}`,
    openInvoices: home.cards.invoices ? `${home.cards.invoices.count} ${home.cards.invoices.label}` : null,
    monthToDate,
    employeeStatus: (home.employeeStatus ?? []).map((job) => ({
      id: job.id,
      number: job.number,
      who: job.crewName || job.assigneeName || "Unassigned",
      customerName: job.customerName,
    })),
  };
}
