export function formatLeadAddress(lead: { address1?: string | null; city?: string | null; state?: string | null; postalCode?: string | null }): string {
  return [lead.address1, lead.city, [lead.state, lead.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}
