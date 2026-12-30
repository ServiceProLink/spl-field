import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CHECKLIST } from "./checklist.js";
import { OfflineQueue, memoryStore } from "./offlineQueue.js";
import { badgeText, pipelineMatches, invoiceIsPastDue, JOB_LIST_TABS, jobMatchesTab, jobProgressSteps } from "./mobileAccess.js";
import { ESTIMATE_PHOTO_CATEGORIES, JOB_PHOTO_CATEGORIES, PHOTO_CATEGORY_LABEL } from "./types.js";
import { draftMarketingPosts, marketingCopyIssues, photoCompleteness } from "./jobMarketing.js";
import { JOB_COMPLETE_TEXT, TEMPLATE_SEEDS, isHelpKeyword, isStartKeyword, isStopKeyword, renderTemplate } from "./templates.js";
import { estimateContactNotice, firstSmsNotice, helpReplyText, isCarrierSmsKeyword, smsConsentDisclosure } from "./consent.js";
import {
  addDaysKey,
  dateKeyInZone,
  formatTimeInZone,
  hourInZone,
  isWithinSendWindow,
  nextSendWindow,
  reminderDecision,
  zonedTimeToUtc,
} from "./time.js";
import { canMessageCustomers } from "./types.js";
import { ARMORCOAT_FLAKE_COLORS, filterFlakeColors } from "./armorcoatFlakeColors.js";

const CHICAGO = "America/Chicago";

test("default checklist is the 10-step coating list with photo and reading steps", () => {
  assert.equal(DEFAULT_CHECKLIST.length, 10);
  assert.ok(DEFAULT_CHECKLIST.some((step) => step.requireReading && step.key === "moisture_test"));
  assert.ok(DEFAULT_CHECKLIST.filter((step) => step.requirePhoto).length >= 2);
  for (const name of ["crack_repair", "diamond_grind", "basecoat", "flake_broadcast", "topcoat", "cleanup", "walkthrough"]) {
    assert.ok(DEFAULT_CHECKLIST.some((step) => step.key === name), name);
  }
});

test("job complete template is the approved sentence", () => {
  const approved =
    "Your new floor is finished! Allow 24 hours for light foot traffic, 24 hours for lightweight items and 48-72 hours for full use. Thanks for choosing Fortress Floor Coatings.";
  const fortress = { company_name: "Fortress Floor Coatings" };
  assert.equal(renderTemplate(JOB_COMPLETE_TEXT, fortress), approved);
  assert.equal(renderTemplate(TEMPLATE_SEEDS.find((item) => item.key === "job_complete")?.body ?? "", fortress), approved);
  assert.ok(TEMPLATE_SEEDS.every((item) => !item.body.includes("Fortress")), "starter templates are neutral");
  assert.equal(renderTemplate(JOB_COMPLETE_TEXT, { company_name: "Sample Coatings Co" }).endsWith("Thanks for choosing Sample Coatings Co."), true);
  assert.equal(TEMPLATE_SEEDS.filter((item) => item.automated).map((item) => item.key).join(","), "day_before,job_scheduled,job_complete");
});

test("quiet hours are 7:00 inclusive through 8:00 exclusive in America/Chicago", () => {
  const summerInside = new Date("2026-07-15T12:00:00.000Z");
  const summerEarly = new Date("2026-07-15T11:59:00.000Z");
  const summerLate = new Date("2026-07-15T01:00:00.000Z");
  assert.equal(isWithinSendWindow(summerInside, CHICAGO, 7, 20), true);
  assert.equal(isWithinSendWindow(summerEarly, CHICAGO, 7, 20), false);
  assert.equal(isWithinSendWindow(new Date("2026-07-16T00:59:00.000Z"), CHICAGO, 7, 20), true);
  assert.equal(isWithinSendWindow(summerLate, CHICAGO, 7, 20), false);

  const winterInside = new Date("2026-01-15T13:00:00.000Z");
  const winterEarly = new Date("2026-01-15T12:59:00.000Z");
  const winterEvening = new Date("2026-01-16T01:59:00.000Z");
  const winterClosed = new Date("2026-01-16T02:00:00.000Z");
  assert.equal(isWithinSendWindow(winterInside, CHICAGO, 7, 20), true);
  assert.equal(isWithinSendWindow(winterEarly, CHICAGO, 7, 20), false);
  assert.equal(isWithinSendWindow(winterEvening, CHICAGO, 7, 20), true);
  assert.equal(isWithinSendWindow(winterClosed, CHICAGO, 7, 20), false);
});

test("next automated window lands on 7:00 America/Chicago", () => {
  const late = nextSendWindow(new Date("2026-10-23T02:30:00.000Z"), CHICAGO, 7, 20);
  assert.equal(late.toISOString(), "2026-10-23T12:00:00.000Z");
  assert.equal(dateKeyInZone(late, CHICAGO), "2026-10-23");

  const early = nextSendWindow(new Date("2026-10-22T11:30:00.000Z"), CHICAGO, 7, 20);
  assert.equal(early.toISOString(), "2026-10-22T12:00:00.000Z");

  const inside = new Date("2026-10-22T15:00:00.000Z");
  assert.equal(nextSendWindow(inside, CHICAGO, 7, 20).getTime(), inside.getTime());
});

test("day-before reminder is due at 9:00 America/Chicago and not before", () => {
  const appointment = zonedTimeToUtc(
    { year: 2026, month: 11, day: 4, hour: 8, minute: 0, second: 0 },
    CHICAGO,
  );
  const base = {
    appointment,
    timeZone: CHICAGO,
    sendHour: 9,
    sendMinute: 0,
    quietStartHour: 7,
    quietEndHour: 20,
  };
  assert.equal(
    reminderDecision({ ...base, now: zonedTimeToUtc({ year: 2026, month: 11, day: 3, hour: 8, minute: 59, second: 0 }, CHICAGO) }),
    "waiting",
  );
  assert.equal(
    reminderDecision({ ...base, now: zonedTimeToUtc({ year: 2026, month: 11, day: 3, hour: 9, minute: 0, second: 0 }, CHICAGO) }),
    "due",
  );
  assert.equal(
    reminderDecision({ ...base, now: zonedTimeToUtc({ year: 2026, month: 11, day: 3, hour: 21, minute: 0, second: 0 }, CHICAGO) }),
    "missed",
  );
  assert.equal(
    reminderDecision({ ...base, now: zonedTimeToUtc({ year: 2026, month: 11, day: 2, hour: 12, minute: 0, second: 0 }, CHICAGO) }),
    "not_day_before",
  );
});

test("every staff role may message customers", () => {
  for (const role of ["owner", "dispatcher", "crew_lead", "crew_member"] as const) {
    assert.equal(canMessageCustomers(role), true);
  }
});

test("offline queue flushes in order and stops on the first failure", async () => {
  const queue = new OfflineQueue(memoryStore());
  await queue.enqueue({ kind: "note", jobId: "job_1", body: "first" });
  await queue.enqueue({ kind: "note", jobId: "job_1", body: "second" });
  await queue.enqueue({ kind: "complete_job", jobId: "job_1" });
  const seen: string[] = [];
  const result = await queue.flush(async (action) => {
    if (action.kind === "note" && action.body === "second") throw new Error("radio dead");
    seen.push(action.kind === "note" ? action.body : action.kind);
  });
  assert.deepEqual(seen, ["first"]);
  assert.equal(result.sent.length, 1);
  assert.equal(result.kept.length, 2);
  assert.equal(result.kept[0]?.attempts, 1);
  assert.equal(result.kept[0]?.lastError, "radio dead");
  assert.equal(result.kept[1]?.action.kind, "complete_job");
  assert.equal(result.kept[1]?.attempts, 0);
});

test("ArmorCoat flake colors are the 32 stock names from the ordering site", () => {
  assert.equal(ARMORCOAT_FLAKE_COLORS.length, 32);
  assert.ok((ARMORCOAT_FLAKE_COLORS as readonly string[]).includes("Nightfall"));
  assert.ok((ARMORCOAT_FLAKE_COLORS as readonly string[]).includes("Domino"));
  assert.ok((ARMORCOAT_FLAKE_COLORS as readonly string[]).includes("Madras Without White"));
  assert.ok((ARMORCOAT_FLAKE_COLORS as readonly string[]).includes("Bluejay"));
  assert.ok((ARMORCOAT_FLAKE_COLORS as readonly string[]).includes("Slatestone"));
  assert.ok(!(ARMORCOAT_FLAKE_COLORS as readonly string[]).includes("Gravel"));
  assert.ok(!(ARMORCOAT_FLAKE_COLORS as readonly string[]).includes("Saddle Tan"));
  assert.ok(!(ARMORCOAT_FLAKE_COLORS as readonly string[]).includes("Custom Flake"));
  assert.ok(!(ARMORCOAT_FLAKE_COLORS as readonly string[]).includes("Blue Jay"));
  assert.ok(!(ARMORCOAT_FLAKE_COLORS as readonly string[]).includes("Slate Stone"));
  assert.deepEqual([...ARMORCOAT_FLAKE_COLORS], [...ARMORCOAT_FLAKE_COLORS].sort((a, b) => a.localeCompare(b)));
});

test("filterFlakeColors ranks prefix matches first", () => {
  assert.deepEqual(filterFlakeColors("mad"), ["Madras", "Madras Without White"]);
  assert.ok(filterFlakeColors("stone").includes("Sandstone"));
  assert.ok(filterFlakeColors("stone").includes("Slatestone"));
  assert.equal(filterFlakeColors("stone")[0], "Stone");
  assert.deepEqual(filterFlakeColors(""), [...ARMORCOAT_FLAKE_COLORS]);
  assert.deepEqual(filterFlakeColors("zzz"), []);
});

test("Other (special flake) round-trips with a custom name and plain colors are not 'other'", async () => {
  const { OTHER_FLAKE_LABEL, formatOtherFlake, parseOtherFlake } = await import("./armorcoatFlakeColors.js");
  assert.equal(formatOtherFlake("  Midnight Gold "), "Other (special flake): Midnight Gold");
  assert.equal(formatOtherFlake(""), OTHER_FLAKE_LABEL);
  assert.deepEqual(parseOtherFlake("Other (special flake): Midnight Gold"), { isOther: true, custom: "Midnight Gold" });
  assert.deepEqual(parseOtherFlake("Other (special flake)"), { isOther: true, custom: "" });
  assert.deepEqual(parseOtherFlake("Nightfall"), { isOther: false, custom: "" });
  assert.deepEqual(parseOtherFlake(null), { isOther: false, custom: "" });
});

test("job types: known keys only, standard order, readable label with the Other text", async () => {
  const { cleanJobTypes, jobTypeLabel } = await import("./jobTypes.js");
  assert.deepEqual(cleanJobTypes(["patio", "bogus", "garage", "patio"]), ["garage", "patio"]);
  assert.deepEqual(cleanJobTypes("garage, pool_deck"), ["garage", "pool_deck"]);
  assert.equal(jobTypeLabel(["garage", "misc"], "Basement floor"), "Garage, Misc / Other: Basement floor");
  assert.equal(jobTypeLabel(["driveway"], "ignored"), "Driveway");
  assert.equal(jobTypeLabel([], null), "");
});

test("photo categories: job Before/Prep/During/After/Issue, estimate Site/Measurement/Issue", () => {
  assert.deepEqual(JOB_PHOTO_CATEGORIES.map((item) => item.label), ["Before", "Prep / Moisture Check", "During", "After", "Issue"]);
  assert.deepEqual(JOB_PHOTO_CATEGORIES.map((item) => item.key), ["before", "prep", "during", "after", "issue"]);
  assert.deepEqual(ESTIMATE_PHOTO_CATEGORIES.map((item) => item.label), ["Site", "Measurement", "Issue"]);
  assert.equal(PHOTO_CATEGORY_LABEL.after, "After");
  assert.equal(PHOTO_CATEGORY_LABEL.prep, "Prep / Moisture Check");
});

test("offline queue keeps several photos with captions, job and estimate, in the order they were taken", async () => {
  const queue = new OfflineQueue(memoryStore());
  await queue.enqueue({ kind: "photo", jobId: "job_1", category: "issue", caption: "Peeling at the door", contentType: "image/jpeg", dataBase64: "AAAA" });
  await queue.enqueue({ kind: "photo", jobId: "job_1", category: "after", caption: null, contentType: "image/jpeg", dataBase64: "BBBB" });
  await queue.enqueue({ kind: "estimate_photo", estimateId: "est_1", category: "measurement", caption: "Back wall", contentType: "image/png", dataBase64: "CCCC" });
  assert.equal((await queue.list()).length, 3);
  const sent: string[] = [];
  const result = await queue.flush(async (action) => {
    sent.push(action.kind === "estimate_photo" ? `estimate:${action.category}:${action.caption}` : action.kind === "photo" ? `job:${action.category}:${action.caption}` : action.kind);
  });
  assert.deepEqual(sent, ["job:issue:Peeling at the door", "job:after:null", "estimate:measurement:Back wall"]);
  assert.equal(result.kept.length, 0);
});

test("tab badges show only real counts, capped at 99+", () => {
  assert.equal(badgeText(0), null);
  assert.equal(badgeText(null), null);
  assert.equal(badgeText(undefined), null);
  assert.equal(badgeText(-3), null);
  assert.equal(badgeText(Number.NaN), null);
  assert.equal(badgeText(1), "1");
  assert.equal(badgeText(64), "64");
  assert.equal(badgeText(99), "99");
  assert.equal(badgeText(100), "99+");
  assert.equal(badgeText(2500), "99+");
  assert.equal(badgeText(3.9), "3");
});

test("HCP-style job tabs and progress stepper", () => {
  assert.deepEqual(JOB_LIST_TABS.map((t) => t.label), ["Today", "All open", "All", "Scheduled", "Not scheduled", "In progress", "Completed"]);
  const sched = { status: "scheduled", scheduledStart: "2026-12-08T15:00:00Z" };
  const unsched = { status: "scheduled", scheduledStart: null };
  const done = { status: "complete", scheduledStart: "2026-12-01T15:00:00Z" };
  assert.equal(jobMatchesTab(sched, "scheduled"), true);
  assert.equal(jobMatchesTab(unsched, "scheduled"), false);
  assert.equal(jobMatchesTab(unsched, "unscheduled"), true);
  assert.equal(jobMatchesTab(done, "unscheduled"), false);
  assert.equal(jobMatchesTab(done, "open"), false);
  assert.equal(jobMatchesTab(done, "completed"), true);
  assert.equal(jobMatchesTab({ status: "en_route", scheduledStart: "x" }, "in_progress"), true);
  assert.deepEqual(jobProgressSteps(sched).map((s) => `${s.key}:${s.done}`), ["schedule:true", "omw:false", "start:false", "finish:false", "invoice:false", "pay:false"]);
  assert.deepEqual(jobProgressSteps(done, { status: "paid", sentAt: null }).map((s) => s.done), [true, true, true, true, true, true]);
  assert.deepEqual(jobProgressSteps(done, { status: "unpaid", sentAt: "2026-12-02" }).map((s) => s.done), [true, true, true, true, true, false]);
  assert.equal(jobProgressSteps(sched, null, false).length, 4);
  assert.equal(invoiceIsPastDue({ status: "unpaid", dueDate: "2026-12-01" }, "2026-12-07"), true);
  assert.equal(invoiceIsPastDue({ status: "paid", dueDate: "2026-12-01" }, "2026-12-07"), false);
  assert.equal(invoiceIsPastDue({ status: "unpaid", dueDate: null }, "2026-12-07"), false);
  assert.equal(invoiceIsPastDue({ status: "partial", dueDate: "2026-12-07T00:00:00Z" }, "2026-12-07"), false);
});

test("pipeline search matches name, phone digits, address, number; every word must match", () => {
  const parts = ["EST-1234", "Porch", "Dawn", "Menke", "(850) 555-0188", "dawn@example.com", "4762 Jamiee Leigh Dr", "Milton", "32570"];
  assert.ok(pipelineMatches("dawn menke", parts));
  assert.ok(pipelineMatches("850-555-0188", parts));
  assert.ok(pipelineMatches("5550188", parts));
  assert.ok(pipelineMatches("+1 850 555 0188", parts));
  assert.ok(pipelineMatches("jamiee leigh", parts));
  assert.ok(pipelineMatches("est-1234", parts));
  assert.ok(pipelineMatches("porch milton", parts));
  assert.ok(!pipelineMatches("dawn burton", parts));
  assert.ok(pipelineMatches("", parts));
});

test("date keys stay correct across midnight, DST, and Dec 19 to Dec 20, even after thousands of lookups", () => {
  assert.equal(addDaysKey("2026-12-19", 1), "2026-12-20");
  assert.equal(addDaysKey("2026-12-31", 1), "2027-01-01");
  assert.equal(addDaysKey("2026-03-08", 1), "2026-03-09");
  const late = new Date("2026-12-20T05:30:00.000Z"); // 11:30 PM CT on Dec 19
  assert.equal(dateKeyInZone(late, CHICAGO), "2026-12-19");
  assert.equal(hourInZone(late, CHICAGO), 23);
  const dstSpring = zonedTimeToUtc({ year: 2026, month: 3, day: 8, hour: 8, minute: 0, second: 0 }, CHICAGO);
  assert.equal(dateKeyInZone(dstSpring, CHICAGO), "2026-03-08");
  assert.equal(formatTimeInZone(dstSpring, CHICAGO), "8:00 AM");
  const started = Date.now();
  for (let i = 0; i < 8000; i += 1) {
    const stamp = new Date(Date.UTC(2026, 0, 1 + (i % 28), 14, i % 60, 0));
    dateKeyInZone(stamp, CHICAGO);
    hourInZone(stamp, CHICAGO);
    formatTimeInZone(stamp, CHICAGO);
  }
  assert.ok(Date.now() - started < 1500, "cached zone formatters should keep thousands of lookups cheap");
});

test("photo completeness warns when Before or After is missing and never blocks", () => {
  const missing = photoCompleteness(["during", "prep"]);
  assert.equal(missing.complete, false);
  assert.deepEqual(missing.missing, ["Before", "After"]);
  assert.match(missing.warning ?? "", /still close the job/);
  const ready = photoCompleteness(["before", "after"]);
  assert.equal(ready.complete, true);
  assert.equal(ready.warning, null);
});

test("marketing drafts use city, surface, and flake color without banned claims", () => {
  const posts = draftMarketingPosts({
    companyName: "Fortress Floor Coatings",
    city: "Gulf Breeze",
    areaType: "garage",
    color: "Domino",
  });
  assert.match(posts.google, /garage floor/);
  assert.match(posts.google, /Gulf Breeze/);
  assert.match(posts.google, /Domino/);
  assert.match(posts.google, /finished floor photo/);
  assert.doesNotMatch(posts.google, /before and after/i);
  assert.match(posts.facebook, /patio/);
  assert.equal(marketingCopyIssues(posts.google).length, 0);
  assert.equal(marketingCopyIssues(posts.facebook).length, 0);
  assert.equal(marketingCopyIssues("We are a franchise and filled the expansion joints. Walk on it in 24 hours.").length > 0, true);
});

test("STOP keywords and plain-English revocation opt a number out; HELP is separate", () => {
  for (const word of ["STOP", "stopall", "UNSUBSCRIBE", "Cancel", "END", "QUIT", "REVOKE", "OPT OUT", "opt-out"]) {
    assert.equal(isStopKeyword(word), true, word);
  }
  assert.equal(isStopKeyword("please stop texting me"), true);
  assert.equal(isStopKeyword("take me off your list"), true);
  assert.equal(isStopKeyword("don't text me anymore"), true);
  assert.equal(isStopKeyword("please cancel my appointment"), false);
  assert.equal(isStopKeyword("Can you come Tuesday?"), false);
  assert.equal(isHelpKeyword("HELP"), true);
  assert.equal(isHelpKeyword("help!"), true);
  assert.equal(isStartKeyword("START"), true);
  assert.match(helpReplyText("Fortress Floor Coatings"), /Fortress Floor Coatings/);
  assert.match(helpReplyText("Fortress Floor Coatings"), /admin@serviceprolink\.io/);
  assert.match(helpReplyText("Fortress Floor Coatings"), /\(844\) 484-3800/);
  assert.match(helpReplyText("Fortress Floor Coatings", "(850) 860-1181"), /\(850\) 860-1181/);
  assert.doesNotMatch(helpReplyText("Fortress Floor Coatings"), /support@serviceprolink\.io/);
  assert.match(smsConsentDisclosure("Fortress Floor Coatings"), /not a condition of purchase/);
  assert.equal(firstSmsNotice("Fortress Floor Coatings of NWFL"), "Fortress Floor Coatings of NWFL: Reply STOP to opt out, HELP for help. Msg & data rates may apply.");
  assert.match(estimateContactNotice("Sample Coatings Co"), /Sample Coatings Co will contact you by text, email, and phone/);
  assert.equal(isCarrierSmsKeyword("STOP"), true);
  assert.equal(isCarrierSmsKeyword("please stop texting me"), false);
});
