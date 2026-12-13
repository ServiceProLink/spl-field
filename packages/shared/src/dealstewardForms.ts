import type { DealStage } from "./dealsteward";

/**
 * Sample form library. Licensed Florida Realtors / Florida Bar forms are names and links only.
 * Their text is not stored here. Public-statute entries quote the notice the statute prints,
 * retrieved December 13, 2026.
 */
export const FORM_LIBRARY_DISCLAIMER = "Sample template, not legal advice; confirm with your broker/attorney.";
export const FORM_LIBRARY_RETRIEVED = "2026-12-13";

export type LibraryForm = {
  id: string;
  title: string;
  code: string;
  purpose: string;
  stage: DealStage;
  category: "contract" | "disclosure" | "addendum";
  kind: "licensed_placeholder" | "public_text" | "official_link";
  /** Opens on the publisher's site. Nothing is stored from that file. */
  officialSampleUrl?: string;
  sourceUrl: string;
  lines: string[];
};

const ASIS_SAMPLE = "https://www.floridarealtors.org/sites/default/files/2024-12/AS%20IS%20Residential%20Contract%20for%20Sale%20and%20Purchase%20%28FloridaRealtors-FloridaBar-ASIS-7%29%20Redline%20%281%29.pdf";
const RESIDENTIAL_SAMPLE = "https://www.floridarealtors.org/sites/default/files/2024-12/Residential%20Contract%20for%20Sale%20and%20Purchase%20%28FloridaRealtors-FloridaBar-7%29%20Redline%20%281%29.pdf";
const RIDER_SAMPLE = "https://www.floridarealtors.org/sites/default/files/news-article/attachments/2023-02/2022%20revision%20CR-6%20Comprehensive%20Rider%20A_REDLINED.pdf";
const EPA_PAMPHLET = "https://www.epa.gov/lead/protect-your-family-lead-your-home-real-estate-disclosure";
const LEAD_CFR = "https://www.ecfr.gov/current/title-24/subtitle-A/part-35/subpart-A/section-35.92";

export const FORM_LIBRARY: LibraryForm[] = [
  {
    id: "frbar-asis-7",
    title: "AS IS Residential Contract for Sale and Purchase",
    code: "FR/BAR AS IS-7",
    purpose: "The as-is residential purchase contract used once a buyer and seller have a deal. Florida Realtors licenses the form to members. This card does not contain it.",
    stage: "under_contract",
    category: "contract",
    kind: "licensed_placeholder",
    officialSampleUrl: ASIS_SAMPLE,
    sourceUrl: ASIS_SAMPLE,
    lines: [],
  },
  {
    id: "frbar-7",
    title: "Residential Contract for Sale and Purchase",
    code: "FR/BAR-7",
    purpose: "The standard residential purchase contract, with a repair period, used once a buyer and seller have a deal. Florida Realtors licenses the form to members. This card does not contain it.",
    stage: "under_contract",
    category: "contract",
    kind: "licensed_placeholder",
    officialSampleUrl: RESIDENTIAL_SAMPLE,
    sourceUrl: RESIDENTIAL_SAMPLE,
    lines: [],
  },
  {
    id: "frbar-cr-6",
    title: "Comprehensive Rider to the Residential Contract",
    code: "CR-6",
    purpose: "Optional rider clauses initialed onto the residential contract. Florida Realtors licenses the form to members. This card does not contain it.",
    stage: "under_contract",
    category: "addendum",
    kind: "licensed_placeholder",
    officialSampleUrl: RIDER_SAMPLE,
    sourceUrl: RIDER_SAMPLE,
    lines: [],
  },
  {
    id: "fr-listing",
    title: "Exclusive Right of Sale Listing Agreement",
    code: "Florida Realtors listing agreement",
    purpose: "The brokerage's listing agreement with a seller. Members download it from Form Simplicity. No public sample PDF was found on floridarealtors.org for this entry.",
    stage: "lead",
    category: "contract",
    kind: "licensed_placeholder",
    sourceUrl: "https://www.floridarealtors.org/",
    lines: [],
  },
  {
    id: "lead-seller",
    title: "Lead-based paint disclosure (seller)",
    code: "24 CFR 35.92(a)",
    purpose: "Federal warning and acknowledgment when selling housing built before 1978.",
    stage: "under_contract",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: LEAD_CFR,
    lines: [
      "Lead Warning Statement (24 CFR 35.92(a)(1)), retrieved December 13, 2026:",
      "Every purchaser of any interest in residential real property on which a residential dwelling was built prior to 1978 is notified that such property may present exposure to lead from lead-based paint that may place young children at risk of developing lead poisoning. Lead poisoning in young children may produce permanent neurological damage, including learning disabilities, reduced intelligence quotient, behavioral problems, and impaired memory. Lead poisoning also poses a particular risk to pregnant women. The seller of any interest in residential real property is required to provide the buyer with any information on lead-based paint hazards from risk assessments or inspections in the seller's possession and notify the buyer of any known lead-based paint hazards. A risk assessment or inspection for possible lead-based paint hazards is recommended prior to purchase.",
    ],
  },
  {
    id: "lead-lessor",
    title: "Lead-based paint disclosure (lessor)",
    code: "24 CFR 35.92(b)",
    purpose: "Federal warning when leasing housing built before 1978.",
    stage: "under_contract",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: LEAD_CFR,
    lines: [
      "Lead Warning Statement (24 CFR 35.92(b)(1)), retrieved December 13, 2026:",
      "Housing built before 1978 may contain lead-based paint. Lead from paint, paint chips, and dust can pose health hazards if not managed properly. Lead exposure is especially harmful to young children and pregnant women. Before renting pre-1978 housing, lessors must disclose the presence of lead-based paint and/or lead-based paint hazards in the dwelling. Lessees must also receive a federally approved pamphlet on lead poisoning prevention.",
    ],
  },
  {
    id: "lead-pamphlet",
    title: "Protect Your Family From Lead in Your Home",
    code: "EPA / HUD pamphlet",
    purpose: "The federal lead pamphlet buyers and tenants must receive. It is a U.S. government publication. Open it on EPA's site. DealSteward does not store the pamphlet.",
    stage: "under_contract",
    category: "disclosure",
    kind: "official_link",
    officialSampleUrl: EPA_PAMPHLET,
    sourceUrl: EPA_PAMPHLET,
    lines: [],
  },
  {
    id: "fl-single-agent",
    title: "Single agent notice",
    code: "Fla. Stat. 475.278(3)(c)1",
    purpose: "Written single-agent duties, given before or when representation starts, or before the first showing.",
    stage: "showing",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: "https://www.flsenate.gov/Laws/Statutes/2025/475.278",
    lines: [
      "SINGLE AGENT NOTICE",
      "FLORIDA LAW REQUIRES THAT REAL ESTATE LICENSEES OPERATING AS SINGLE AGENTS DISCLOSE TO BUYERS AND SELLERS THEIR DUTIES.",
      "As a single agent, (insert name of Real Estate Entity and its Associates) owe to you the following duties:",
      "1. Dealing honestly and fairly;",
      "2. Loyalty;",
      "3. Confidentiality;",
      "4. Obedience;",
      "5. Full disclosure;",
      "6. Accounting for all funds;",
      "7. Skill, care, and diligence in the transaction;",
      "8. Presenting all offers and counteroffers in a timely manner, unless a party has previously directed the licensee otherwise in writing; and",
      "9. Disclosing all known facts that materially affect the value of residential real property and are not readily observable.",
    ],
  },
  {
    id: "fl-transition",
    title: "Consent to transition to transaction broker",
    code: "Fla. Stat. 475.278(3)(c)2",
    purpose: "Written consent before a single-agent relationship changes to transaction brokerage.",
    stage: "under_contract",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: "https://www.flsenate.gov/Laws/Statutes/2025/475.278",
    lines: [
      "CONSENT TO TRANSITION TO TRANSACTION BROKER",
      "FLORIDA LAW ALLOWS REAL ESTATE LICENSEES WHO REPRESENT A BUYER OR SELLER AS A SINGLE AGENT TO CHANGE FROM A SINGLE AGENT RELATIONSHIP TO A TRANSACTION BROKERAGE RELATIONSHIP IN ORDER FOR THE LICENSEE TO ASSIST BOTH PARTIES IN A REAL ESTATE TRANSACTION BY PROVIDING A LIMITED FORM OF REPRESENTATION TO BOTH THE BUYER AND THE SELLER. THIS CHANGE IN RELATIONSHIP CANNOT OCCUR WITHOUT YOUR PRIOR WRITTEN CONSENT.",
      "I agree that my agent may assume the role and duties of a transaction broker. [must be initialed or signed]",
    ],
  },
  {
    id: "fl-no-brokerage",
    title: "No brokerage relationship notice",
    code: "Fla. Stat. 475.278(4)(c)",
    purpose: "Written duties when the licensee has no brokerage relationship, given before showing the property.",
    stage: "showing",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: "https://www.flsenate.gov/Laws/Statutes/2025/475.278",
    lines: [
      "NO BROKERAGE RELATIONSHIP NOTICE",
      "FLORIDA LAW REQUIRES THAT REAL ESTATE LICENSEES WHO HAVE NO BROKERAGE RELATIONSHIP WITH A POTENTIAL SELLER OR BUYER DISCLOSE THEIR DUTIES TO SELLERS AND BUYERS.",
      "As a real estate licensee who has no brokerage relationship with you, (insert name of Real Estate Entity and its Associates) owe to you the following duties:",
      "1. Dealing honestly and fairly;",
      "2. Disclosing all known facts that materially affect the value of residential real property which are not readily observable to the buyer.",
      "3. Accounting for all funds entrusted to the licensee.",
    ],
  },
  {
    id: "fl-transaction-broker",
    title: "Transaction broker duties",
    code: "Fla. Stat. 475.278(2)",
    purpose: "The 2025 statute presumes transaction brokerage and lists these duties. It does not print a separate transaction-broker notice form.",
    stage: "showing",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: "https://www.flsenate.gov/Laws/Statutes/2025/475.278",
    lines: [
      "The 2025 Florida Statutes section 475.278 does not set out a form titled TRANSACTION BROKER NOTICE. It presumes licensees are transaction brokers unless a single agent or no brokerage relationship is established in writing. The duties in subsection (2) are:",
      "1. Dealing honestly and fairly;",
      "2. Accounting for all funds;",
      "3. Using skill, care, and diligence in the transaction;",
      "4. Disclosing all known facts that materially affect the value of residential real property and are not readily observable to the buyer;",
      "5. Presenting all offers and counteroffers in a timely manner, unless a party has previously directed the licensee otherwise in writing;",
      "6. Limited confidentiality, unless waived in writing by a party;",
      "7. Any additional duties that are mutually agreed to with a party.",
    ],
  },
  {
    id: "fl-radon",
    title: "Radon gas disclosure",
    code: "Fla. Stat. 404.056(5)",
    purpose: "The radon notice that goes on at least one document at or before the sale contract or rental agreement.",
    stage: "under_contract",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: "https://www.flsenate.gov/Laws/Statutes/2025/404.056",
    lines: [
      "RADON GAS: Radon is a naturally occurring radioactive gas that, when it has accumulated in a building in sufficient quantities, may present health risks to persons who are exposed to it over time. Levels of radon that exceed federal and state guidelines have been found in buildings in Florida. Additional information regarding radon and radon testing may be obtained from your county health department.",
    ],
  },
  {
    id: "fl-hoa",
    title: "Homeowners' association disclosure summary",
    code: "Fla. Stat. 720.401",
    purpose: "Disclosure summary given to a buyer before the sale contract in a community with a mandatory association.",
    stage: "under_contract",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: "https://www.flsenate.gov/Laws/Statutes/2025/720.401",
    lines: [
      "DISCLOSURE SUMMARY FOR (NAME OF COMMUNITY)",
      "1. AS A PURCHASER OF PROPERTY IN THIS COMMUNITY, YOU WILL BE OBLIGATED TO BE A MEMBER OF A HOMEOWNERS' ASSOCIATION.",
      "2. THERE HAVE BEEN OR WILL BE RECORDED RESTRICTIVE COVENANTS GOVERNING THE USE AND OCCUPANCY OF PROPERTIES IN THIS COMMUNITY.",
      "3. YOU WILL BE OBLIGATED TO PAY ASSESSMENTS TO THE ASSOCIATION. ASSESSMENTS MAY BE SUBJECT TO PERIODIC CHANGE.",
      "8. THE STATEMENTS CONTAINED IN THIS DISCLOSURE FORM ARE ONLY SUMMARY IN NATURE, AND, AS A PROSPECTIVE PURCHASER, YOU SHOULD REFER TO THE COVENANTS AND THE ASSOCIATION GOVERNING DOCUMENTS BEFORE PURCHASING PROPERTY.",
      "IF THE DISCLOSURE SUMMARY REQUIRED BY SECTION 720.401, FLORIDA STATUTES, HAS NOT BEEN PROVIDED TO THE PROSPECTIVE PURCHASER BEFORE EXECUTING THIS CONTRACT FOR SALE, THIS CONTRACT IS VOIDABLE BY BUYER BY DELIVERING TO SELLER OR SELLER'S AGENT OR REPRESENTATIVE WRITTEN NOTICE OF THE BUYER'S INTENTION TO CANCEL WITHIN 3 DAYS AFTER RECEIPT OF THE DISCLOSURE SUMMARY OR PRIOR TO CLOSING, WHICHEVER OCCURS FIRST.",
    ],
  },
  {
    id: "fl-condo",
    title: "Condominium resale disclosure clauses",
    code: "Fla. Stat. 718.503(2)",
    purpose: "Clauses the statute requires in a contract to resell a residential condominium unit.",
    stage: "under_contract",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: "https://www.flsenate.gov/Laws/Statutes/2025/718.503",
    lines: [
      "THE BUYER HEREBY ACKNOWLEDGES THAT BUYER HAS BEEN PROVIDED A CURRENT COPY OF THE DECLARATION OF CONDOMINIUM, ARTICLES OF INCORPORATION OF THE ASSOCIATION, BYLAWS AND RULES OF THE ASSOCIATION, A COPY OF THE MOST RECENT ANNUAL FINANCIAL STATEMENT AND ANNUAL BUDGET, AND FREQUENTLY ASKED QUESTIONS AND ANSWERS DOCUMENT MORE THAN 7 DAYS, EXCLUDING SATURDAYS, SUNDAYS, AND LEGAL HOLIDAYS, BEFORE EXECUTION OF THIS CONTRACT; or",
      "THIS AGREEMENT IS VOIDABLE BY BUYER BY DELIVERING WRITTEN NOTICE OF THE BUYER'S INTENTION TO CANCEL WITHIN 7 DAYS, EXCLUDING SATURDAYS, SUNDAYS, AND LEGAL HOLIDAYS, AFTER THE DATE OF EXECUTION OF THIS AGREEMENT BY THE BUYER AND RECEIPT BY BUYER OF A CURRENT COPY OF THE DECLARATION OF CONDOMINIUM, ARTICLES OF INCORPORATION, BYLAWS AND RULES OF THE ASSOCIATION, A COPY OF THE MOST RECENT ANNUAL FINANCIAL STATEMENT AND ANNUAL BUDGET, AND FREQUENTLY ASKED QUESTIONS AND ANSWERS DOCUMENT IF SO REQUESTED IN WRITING.",
    ],
  },
  {
    id: "fl-tax",
    title: "Property tax disclosure summary",
    code: "Fla. Stat. 689.261",
    purpose: "Tax disclosure given to a buyer at or before the sale contract.",
    stage: "under_contract",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: "https://www.flsenate.gov/Laws/Statutes/2025/689.261",
    lines: [
      "PROPERTY TAX DISCLOSURE SUMMARY",
      "BUYER SHOULD NOT RELY ON THE SELLER'S CURRENT PROPERTY TAXES AS THE AMOUNT OF PROPERTY TAXES THAT THE BUYER MAY BE OBLIGATED TO PAY IN THE YEAR SUBSEQUENT TO PURCHASE. A CHANGE OF OWNERSHIP OR PROPERTY IMPROVEMENTS TRIGGERS REASSESSMENTS OF THE PROPERTY THAT COULD RESULT IN HIGHER PROPERTY TAXES. IF YOU HAVE ANY QUESTIONS CONCERNING VALUATION, CONTACT THE COUNTY PROPERTY APPRAISER'S OFFICE FOR INFORMATION.",
    ],
  },
  {
    id: "fl-energy",
    title: "Energy-efficiency rating brochure notice",
    code: "Fla. Stat. 553.996",
    purpose: "Notice that a buyer of property with a building may get an energy-efficiency rating. The statute lists what that information must cover. It does not publish a brochure.",
    stage: "under_contract",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: "https://www.flsenate.gov/Laws/Statutes/2025/553.996",
    lines: [
      "A prospective purchaser of real property with a building for occupancy located thereon shall be provided information at the time of or before the purchaser's execution of the contract for sale and purchase which notifies the purchaser of the option for an energy-efficiency rating on the building. The information must include:",
      "(1) How to analyze the building's energy-efficiency rating.",
      "(2) Comparisons to statewide averages for new and existing construction of that class.",
      "(3) Information concerning methods to improve the building's energy-efficiency rating.",
      "(4) A notice to residential purchasers that the energy-efficiency rating may qualify the purchaser for an energy-efficient mortgage from lending institutions.",
    ],
  },
  {
    id: "fl-flood",
    title: "Flood disclosure",
    code: "Fla. Stat. 689.302",
    purpose: "Flood disclosure the seller completes at or before the sales contract. The statute's history notes the 2025 amendment.",
    stage: "under_contract",
    category: "disclosure",
    kind: "public_text",
    sourceUrl: "https://www.flsenate.gov/Laws/Statutes/2025/689.302",
    lines: [
      "FLOOD DISCLOSURE",
      "Flood Insurance: Homeowners' insurance policies do not include coverage for damage resulting from floods. Buyer is encouraged to discuss the need to purchase separate flood insurance coverage with Buyer's insurance agent.",
      "(1) Seller has knowledge / has no knowledge of any flooding that has damaged the property during Seller's ownership of the property.",
      "(2) Seller has / has not filed a claim with an insurance provider relating to flood damage on the property, including, but not limited to, a claim with the National Flood Insurance Program.",
      "(3) Seller has / has not received assistance for flood damage to the property, including, but not limited to, assistance from the Federal Emergency Management Agency.",
      "For the purposes of this disclosure, flooding means a general or temporary condition of partial or complete inundation of the property caused by the overflow of inland or tidal waters, the unusual and rapid accumulation of runoff or surface waters from any established water source, or sustained periods of standing water resulting from rainfall.",
    ],
  },
];

export function libraryForm(id: string): LibraryForm | undefined {
  return FORM_LIBRARY.find((form) => form.id === id);
}
