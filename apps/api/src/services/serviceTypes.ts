import { COATING_SERVICE_TYPES, classifyServiceType, matchServiceType } from "@serviceprolink/shared";

/** GB-9 service types used for "revenue by service type". A job's type is set on the job, or guessed from its title and estimate lines.
 * SERVICE_TYPES is the concrete-coatings list; each company has its own list (tradeConfig.companyServiceTypes). */
export const SERVICE_TYPES = COATING_SERVICE_TYPES;
export type ServiceType = string;

/** Guesses the service type from free text, using the company's list (the coating list when none is given). */
export function classifyService(text: string | null | undefined, serviceTypes: readonly string[] = SERVICE_TYPES): ServiceType {
  return classifyServiceType(text, serviceTypes);
}

/** The exact service type a value names on the company's list (the coating list when none is given), or null. */
export function cleanServiceType(value: unknown, serviceTypes: readonly string[] = SERVICE_TYPES): ServiceType | null {
  return matchServiceType(value, serviceTypes);
}
