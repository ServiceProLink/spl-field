export type ChecklistStepSeed = {
  key: string;
  label: string;
  instructions: string;
  requirePhoto: boolean;
  requireReading: boolean;
  readingLabel?: string;
  readingUnit?: string;
};

/**
 * Default coating checklist. The plan names moisture test, crack and spall
 * repair, diamond grind, basecoat, flake broadcast, topcoat, cleanup, and the
 * final walkthrough. Before and after photos are the other two steps so the
 * approved 10-step list also covers the photo record every job needs.
 * Admins can edit the copy stored for the tenant; this is only the seed.
 */
export const DEFAULT_CHECKLIST: ChecklistStepSeed[] = [
  {
    key: "before_photos",
    label: "Before photos",
    instructions:
      "Photograph the area before any work starts. Include a wide shot and close-ups of cracks, stains, and edges.",
    requirePhoto: true,
    requireReading: false,
  },
  {
    key: "moisture_test",
    label: "Moisture test",
    instructions: "Test the slab and record the moisture reading before coating.",
    requirePhoto: false,
    requireReading: true,
    readingLabel: "Moisture reading",
    readingUnit: "%",
  },
  {
    key: "crack_repair",
    label: "Crack and spall repair",
    instructions: "Repair cracks and spalls. Photograph the repairs before coating.",
    requirePhoto: true,
    requireReading: false,
  },
  {
    key: "diamond_grind",
    label: "Diamond grind",
    instructions: "Grind the surface to profile. Photograph the finished grind.",
    requirePhoto: true,
    requireReading: false,
  },
  {
    key: "basecoat",
    label: "Basecoat",
    instructions: "Apply the basecoat. Photograph coverage before the flake goes down.",
    requirePhoto: true,
    requireReading: false,
  },
  {
    key: "flake_broadcast",
    label: "Flake broadcast",
    instructions: "Broadcast flake to the specified look. Photograph the broadcast.",
    requirePhoto: true,
    requireReading: false,
  },
  {
    key: "topcoat",
    label: "Topcoat",
    instructions: "Apply the topcoat. Photograph the wet topcoat.",
    requirePhoto: true,
    requireReading: false,
  },
  {
    key: "cleanup",
    label: "Cleanup",
    instructions: "Pull tape, pick up tools, and leave the site safe to walk around.",
    requirePhoto: false,
    requireReading: false,
  },
  {
    key: "after_photos",
    label: "After photos",
    instructions: "Photograph the finished floor, including a wide shot from the doorway.",
    requirePhoto: true,
    requireReading: false,
  },
  {
    key: "walkthrough",
    label: "Final walkthrough with customer",
    instructions: "Walk the floor with the customer and photograph the finished space with them present when they are there.",
    requirePhoto: true,
    requireReading: false,
  },
];

export function photoCategoryForStep(stepKey: string): "before" | "prep" | "during" | "after" {
  if (stepKey === "before_photos") return "before";
  if (stepKey === "moisture_test") return "prep";
  if (stepKey === "after_photos" || stepKey === "walkthrough") return "after";
  return "during";
}

/**
 * Wording for the job screens. When the owner switches "Techs must finish the checklist" off, the checklist is optional:
 * the button says so and unfinished steps become a soft note instead of a block.
 */
export function checklistStatus(input: { required: boolean; complete: number; total: number }): { buttonSuffix: string; softNote: string | null; progress: string } {
  const total = Math.max(0, input.total);
  const left = Math.max(0, total - Math.max(0, input.complete));
  return {
    progress: `${Math.min(input.complete, total)}/${total}`,
    buttonSuffix: input.required ? "" : " (optional)",
    softNote: !input.required && left > 0 ? `The checklist is optional. ${left} of ${total} step${total === 1 ? "" : "s"} not done. You can still complete the job.` : null,
  };
}
