import test from "node:test";
import assert from "node:assert/strict";
import {
  dateOffset,
  formatDue,
  isOverdue,
  progressOf,
  timeAgo,
} from "../js/utils.js";

test("formatea fechas en español e inglés", () => {
  assert.match(formatDue("2026-12-08", "es"), /8.*dic/i);
  assert.match(formatDue("2026-12-08", "en"), /Dec.*8/i);
});

test("calcula vencimiento", () => {
  assert.equal(isOverdue(dateOffset(-1)), true);
  assert.equal(isOverdue(dateOffset(1)), false);
  assert.equal(isOverdue(null), false);
});

test("tiempo relativo bilingüe", () => {
  const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  assert.equal(timeAgo(twoMinutesAgo, "en"), "2 min ago");
  assert.equal(timeAgo(twoMinutesAgo, "es"), "hace 2 min");
});

test("progreso desde checklist", () => {
  assert.equal(progressOf({ tasks: [] }), 0);
  assert.equal(
    progressOf({
      tasks: [
        { done: true },
        { done: false },
        { done: true },
        { done: false },
      ],
    }),
    50,
  );
  assert.equal(progressOf({ tasks: [], progress: 30 }), 30);
});
