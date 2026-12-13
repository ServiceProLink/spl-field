import assert from "node:assert/strict";
import test from "node:test";
import { calendarDropAction } from "./calendarChip";

test("a deadline dropped on its own day opens the deal instead of moving", () => {
  assert.equal(calendarDropAction("deadline", "2026-12-15", "2026-12-15", 12, "2026-12-15", null), "open");
});

test("a deadline dropped on another day is a move", () => {
  assert.equal(calendarDropAction("deadline", "2026-12-15", "2026-12-15", 12, "2026-12-16", null), "move");
});

test("an appointment dropped on its own month cell opens the deal", () => {
  assert.equal(calendarDropAction("event", "2026-12-15", "2026-12-15", 17, "2026-12-15", null), "open");
});

test("an appointment dropped on its own hour opens the deal, and another hour moves it", () => {
  assert.equal(calendarDropAction("event", "2026-12-15", "2026-12-15", 17, "2026-12-15", 17), "open");
  assert.equal(calendarDropAction("event", "2026-12-15", "2026-12-15", 17, "2026-12-15", 9), "move");
});
