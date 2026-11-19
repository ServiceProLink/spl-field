export const JOB_COMPLETE_TEXT =
  "Your new floor is finished! You can walk on it in 24 hours and drive on it in 48. Thanks for choosing Fortress Floor Coatings.";

export type MessageTemplateKey = "day_before" | "job_scheduled" | "on_my_way" | "job_complete";

export type MessageTemplateSeed = {
  key: MessageTemplateKey;
  name: string;
  body: string;
  automated: boolean;
  /** Local send time for the day-before reminder. HH:mm in the tenant timezone. */
  sendLocalTime: string | null;
};

/** Approved Oct 21, 2026. Review requests stay in the existing GHL workflow. */
export const TEMPLATE_SEEDS: MessageTemplateSeed[] = [
  {
    key: "day_before",
    name: "Day-before reminder",
    automated: true,
    sendLocalTime: "09:00",
    body: "Hi {first_name}, this is a reminder from Fortress Floor Coatings. {crew_lead} is scheduled to arrive {job_date} at {job_time}.",
  },
  {
    key: "job_scheduled",
    name: "Job scheduled",
    automated: true,
    sendLocalTime: null,
    body: "Hi {first_name}, {crew_lead} from Fortress Floor Coatings is scheduled to arrive {job_date} at {job_time}.",
  },
  {
    key: "on_my_way",
    name: "On my way",
    automated: false,
    sendLocalTime: null,
    body: "Hi {first_name}, this is {crew_lead} with Fortress Floor Coatings. We're on our way and should arrive around {eta}.",
  },
  {
    key: "job_complete",
    name: "Job complete",
    automated: true,
    sendLocalTime: null,
    body: JOB_COMPLETE_TEXT,
  },
];

export function renderTemplate(
  body: string,
  vars: Record<string, string | number | null | undefined>,
): string {
  return body.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) => {
    const value = vars[key];
    if (value == null) return "";
    return String(value);
  });
}

const STOP_WORDS = new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"]);
const START_WORDS = new Set(["START", "UNSTOP"]);

export function isStopKeyword(body: string): boolean {
  const token = body.trim().toUpperCase().replace(/[.!]+$/g, "");
  return STOP_WORDS.has(token);
}

export function isStartKeyword(body: string): boolean {
  const token = body.trim().toUpperCase().replace(/[.!]+$/g, "");
  return START_WORDS.has(token);
}

export const SMS_OPT_OUT_FOOTER = "Reply STOP to opt out";
