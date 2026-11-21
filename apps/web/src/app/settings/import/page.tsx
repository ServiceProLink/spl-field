"use client";

import { SettingsNav } from "@/components/settings-nav";
import { DataImport } from "@/components/data-import";

export default function ImportPage() {
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="max-w-5xl">
        <h1 className="text-2xl font-medium">Import your data</h1>
        <p className="mb-3 text-xs text-muted">Bring customers, jobs, estimates and invoices over from Housecall Pro, Jobber or a spreadsheet. Preview first, re-run safely, roll back any import. Owners only.</p>
        <DataImport />
      </div>
    </div>
  );
}
