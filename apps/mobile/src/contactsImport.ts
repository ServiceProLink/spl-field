import { Platform } from "react-native";

/**
 * Import a customer from the phone's contacts (HCP gaps round 2, Dec 9 2026). Asks for the contacts permission only when the
 * person taps "Import from contacts", opens the phone's own picker, and reads just the one contact they pick.
 * Lazy-loaded so older builds and the web demo don't crash.
 */
export type PickedContact = { firstName: string; lastName: string; phone: string; email: string; address1: string; city: string; state: string; postalCode: string; companyName: string };

type Details = { givenName?: string | null; familyName?: string | null; fullName?: string | null; company?: string | null; phones?: { number?: string }[]; emails?: { address?: string }[]; addresses?: { street?: string; city?: string; state?: string; region?: string; postcode?: string }[] };
type Mod = {
  requestPermissionsAsync: () => Promise<{ granted: boolean }>;
  Contact: { presentPicker: () => Promise<{ getDetails: (fields: readonly string[]) => Promise<Details> } | null> };
};

export function contactsImportSupported(): boolean {
  return Platform.OS !== "web";
}

export async function pickContact(): Promise<PickedContact | null> {
  let m: Mod;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    m = require("expo-contacts") as Mod;
  } catch {
    throw new Error("This version of the app can't open contacts. Update the app.");
  }
  const permission = await m.requestPermissionsAsync();
  if (!permission.granted) throw new Error("Contacts permission is off. Turn it on in your phone's settings, or type the customer in.");
  const contact = await m.Contact.presentPicker();
  if (!contact) return null;
  const d = await contact.getDetails(["givenName", "familyName", "fullName", "company", "phones", "emails", "addresses"]);
  const [first, ...rest] = (d.fullName ?? "").trim().split(/\s+/);
  const address = d.addresses?.[0];
  return {
    firstName: (d.givenName ?? first ?? "").trim(),
    lastName: (d.familyName ?? rest.join(" ") ?? "").trim(),
    phone: d.phones?.[0]?.number ?? "",
    email: d.emails?.[0]?.address ?? "",
    address1: address?.street?.split("\n")[0] ?? "",
    city: address?.city ?? "",
    state: address?.state ?? address?.region ?? "",
    postalCode: address?.postcode ?? "",
    companyName: d.company ?? "",
  };
}
