/**
 * Neutral starter templates. {company_name} is each company's own name, so a new
 * contractor never texts another company's name. Fortress renders exactly the
 * Oct 21 approved wording.
 */
export const JOB_COMPLETE_TEXT =
  "Your new floor is finished! Allow 24 hours for light foot traffic, 24 hours for lightweight items and 48-72 hours for full use. Thanks for choosing {company_name}.";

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
    body: "Hi {first_name}, this is a reminder from {company_name}. {crew_lead} is scheduled to arrive {job_date} at {job_time}.",
  },
  {
    key: "job_scheduled",
    name: "Job scheduled",
    automated: true,
    sendLocalTime: null,
    body: "Hi {first_name}, {crew_lead} from {company_name} is scheduled to arrive {job_date} at {job_time}.",
  },
  {
    key: "on_my_way",
    name: "On my way",
    automated: false,
    sendLocalTime: null,
    body: "Hi {first_name}, this is {crew_lead} with {company_name}. We're on our way and should arrive around {eta}.",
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

const STOP_WORDS = new Set(["STOP", "STOPALL", "STOP ALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPT OUT", "OPTOUT", "OPT-OUT"]);
const START_WORDS = new Set(["START", "UNSTOP"]);
const HELP_WORDS = new Set(["HELP", "INFO"]);

/** Plain-English revocation. Kept specific so "please cancel my appointment" is not treated as STOP. */
const PLAIN_STOP = [
  /\bstop texting( me)?\b/i,
  /\btake me off (your |the )?list\b/i,
  /\bdon'?t text me( anymore| again)?\b/i,
  /\bdo not text me( anymore| again)?\b/i,
  /\bunsubscribe me\b/i,
  /\bremove me from (your |the )?(list|texts?|messages?)\b/i,
  /\bno more texts?\b/i,
  /\bplease stop (texting|messaging)\b/i,
  /\bopt[- ]?me[- ]?out\b/i,
];

function keywordToken(body: string): string {
  return body.trim().toUpperCase().replace(/[.!?,]+$/g, "").replace(/\s+/g, " ");
}

export function isStopKeyword(body: string): boolean {
  const token = keywordToken(body);
  if (STOP_WORDS.has(token)) return true;
  const text = body.trim();
  if (!text || text.length > 240) return false;
  return PLAIN_STOP.some((pattern) => pattern.test(text));
}

export function isStartKeyword(body: string): boolean {
  const token = keywordToken(body);
  return START_WORDS.has(token);
}

export function isHelpKeyword(body: string): boolean {
  return HELP_WORDS.has(keywordToken(body));
}

export const SMS_OPT_OUT_FOOTER = "Reply STOP to opt out";
