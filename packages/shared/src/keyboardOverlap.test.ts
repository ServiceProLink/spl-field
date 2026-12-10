import test from "node:test";
import assert from "node:assert/strict";
import { keyboardOverlap } from "./keyboardOverlap";

test("keyboard covering the bottom of a full-height chat pushes the message box up by the overlap", () => {
  // Fold-sized screen 2176 tall, chat fills it, keyboard starts at 1500 -> 676 covered.
  assert.equal(keyboardOverlap(0, 2176, 1500), 676);
});

test("no padding when the window already resized above the keyboard", () => {
  assert.equal(keyboardOverlap(0, 1500, 1500), 0);
  assert.equal(keyboardOverlap(0, 1400, 1500), 0);
});

test("a container that starts below the status bar is measured from its own position", () => {
  assert.equal(keyboardOverlap(120, 2056, 1500), 676);
});

test("bad numbers never produce NaN padding", () => {
  assert.equal(keyboardOverlap(Number.NaN, 100, 50), 0);
  assert.equal(keyboardOverlap(0, 100, Number.POSITIVE_INFINITY), 0);
});
