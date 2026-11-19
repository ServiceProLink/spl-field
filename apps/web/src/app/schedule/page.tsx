"use client";

import { ScheduleBoard } from "@/components/schedule";

export default function SchedulePage() {
  return (
    <div>
      <h1 className="text-2xl font-medium">Schedule</h1>
      <p className="mb-3 text-xs text-muted">Dispatch by employee, then switch to day, week, or month. Colors follow the assignee.</p>
      <ScheduleBoard />
    </div>
  );
}
