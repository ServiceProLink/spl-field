/**
 * Office list search (Customers and Estimates): one box that matches a customer's name, address (street, city,
 * state, zip), phone or email. Case-insensitive and partial. Phone matching ignores formatting, so 8505160304,
 * 850-516-0304, (850) 516-0304, +1 850 516 0304 and partial digits like 516-03 all match the same number.
 * Several words must all match somewhere ("jordan pensacola", "sample ave 32503").
 */

export type SearchableCustomer = {
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  email?: string | null;
  address1?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
};

const digits = (value: string | null | undefined) => String(value ?? "").replace(/\D/g, "");

/** Query that looks like a phone number: only digits and phone punctuation, at least 3 digits. */
function phoneQuery(query: string): string | null {
  if (!/^[\d\s().+\-]+$/.test(query)) return null;
  const d = digits(query);
  return d.length >= 3 ? d : null;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[.,#]/g, " ").replace(/\s+/g, " ").trim();
}

export function normalizeSearch(raw: unknown): string {
  return String(raw ?? "").trim().slice(0, 100);
}

/** True when every word of the query matches the customer (or the query matches the phone digits). */
export function matchesCustomerSearch(customer: SearchableCustomer, rawQuery: string, extra: string[] = []): boolean {
  const query = normalizeSearch(rawQuery);
  if (!query) return true;
  const hay = normalize(
    [
      customer.firstName,
      customer.lastName,
      `${customer.firstName ?? ""} ${customer.lastName ?? ""}`,
      customer.email,
      customer.address1,
      customer.city,
      customer.state,
      customer.postalCode,
      ...extra,
    ]
      .filter(Boolean)
      .join(" | "),
  );
  const phone = digits(customer.phone);
  const phoneVariants = phone.length === 11 && phone.startsWith("1") ? [phone, phone.slice(1)] : [phone];
  const phoneHit = (d: string) => phone.length > 0 && phoneVariants.some((p) => p.includes(d) || (d.length === 11 && d.startsWith("1") && p.includes(d.slice(1))));

  // Whole query is a phone number (any formatting): match phone digits, or a zip / house number in the address.
  const asPhone = phoneQuery(query);
  if (asPhone) return phoneHit(asPhone) || hay.includes(normalize(query)) || hay.replace(/\s/g, "").includes(asPhone);

  // Otherwise every word has to match somewhere (name, address, email; digit words may also match the phone).
  return normalize(query)
    .split(" ")
    .filter(Boolean)
    .every((word) => hay.includes(word) || (/^\d{3,}$/.test(digits(word)) && digits(word) === word.replace(/[()\-+]/g, "") && phoneHit(digits(word))));
}
