import test from "node:test";
import assert from "node:assert/strict";
import { dayDate } from "../lib/dates.ts";

test("a day is the same day in every time zone", () => {
  const before = process.env.TZ;
  try {
    for (const zone of ["America/Los_Angeles", "America/New_York", "UTC", "Europe/Amsterdam", "Pacific/Kiritimati"]) {
      process.env.TZ = zone;
      const day = dayDate("2027-03-05");
      assert.deepEqual([day.getFullYear(), day.getMonth(), day.getDate()], [2027, 2, 5], zone);
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});
