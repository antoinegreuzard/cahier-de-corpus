import test from "node:test";
import assert from "node:assert/strict";
import {
  localDate,
  localParts,
  nextPublication,
  dueDate,
} from "../../server/schedule.ts";

test("every month, the next event is future-facing at 20:00 Paris, regardless of server timezone", () => {
  for (const year of [2024, 2026, 2027])
    for (let month = 1; month <= 12; month++)
      for (const hour of [0, 17, 18, 19, 23]) {
        const now = new Date(
          `${year}-${String(month).padStart(2, "0")}-15T${String(hour).padStart(2, "0")}:30:00Z`,
        );
        const next = new Date(nextPublication(now));
        assert.ok(next > now);
        assert.ok(next - now <= 25 * 3600000);
        assert.equal(localParts(next).hour, "20");
        assert.equal(localParts(next).minute, "00");
        assert.equal(dueDate(next), localDate(next));
      }
});
test("Paris calendar handles the leap day and the end of year", () => {
  assert.equal(dueDate(new Date("2024-03-01T08:00:00Z")), "2024-02-29");
  assert.equal(dueDate(new Date("2027-01-01T08:00:00Z")), "2026-12-31");
});
