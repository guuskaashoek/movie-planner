import test from "node:test";
import assert from "node:assert/strict";
import ical from "ical-generator";
import {
  addCalendarDays,
  crossesMidnight,
  hasScreeningEnded,
  screeningEndDate,
  screeningInterval,
  screeningIsUpcoming,
  shiftWallClock,
} from "../lib/screening-time.ts";

function feedTimes(date, startTime, endTime) {
  const { start, end } = screeningInterval({ date, startTime, endTime });
  const calendar = ical({ name: "My Films", timezone: "Europe/Amsterdam" });
  calendar.createEvent({ start, end, summary: "Film" });
  const body = calendar.toString();
  const startStamp = body.match(/DTSTART(?:;[^:]+)?:(\d{8}T\d{6})/);
  const endStamp = body.match(/DTEND(?:;[^:]+)?:(\d{8}T\d{6})/);
  assert.ok(startStamp, body);
  assert.ok(endStamp, body);
  return {
    start: startStamp[1],
    end: endStamp[1],
    amsterdam: body.includes("X-WR-TIMEZONE:Europe/Amsterdam"),
  };
}

test("a screening that passes midnight ends on the next calendar day", () => {
  const times = feedTimes("2026-12-16", "21:20", "00:25");
  assert.equal(times.start, "20261216T212000");
  assert.equal(times.end, "20261217T002500");
  assert.equal(times.amsterdam, true);
});

test("midnight rollover keeps the wall clock in summer time", () => {
  // 16 July 2026 is CEST (UTC+2). The feed still names 21:20 and 00:25;
  // the Amsterdam zone, not a UTC shift, supplies the offset.
  const times = feedTimes("2026-07-16", "21:20", "00:25");
  assert.equal(times.start, "20260716T212000");
  assert.equal(times.end, "20260717T002500");
});

test("midnight rollover crosses a month, a year, and a leap day", () => {
  assert.deepEqual(feedTimes("2026-01-31", "23:50", "00:20"), {
    start: "20260131T235000",
    end: "20260201T002000",
    amsterdam: true,
  });
  assert.deepEqual(feedTimes("2026-12-31", "21:20", "00:25"), {
    start: "20261231T212000",
    end: "20270101T002500",
    amsterdam: true,
  });
  assert.deepEqual(feedTimes("2028-02-29", "22:15", "01:05"), {
    start: "20280229T221500",
    end: "20280301T010500",
    amsterdam: true,
  });
  assert.deepEqual(feedTimes("2026-02-28", "22:15", "01:05"), {
    start: "20260228T221500",
    end: "20260301T010500",
    amsterdam: true,
  });
});

test("a screening that stays on the same evening is not rolled forward", () => {
  const times = feedTimes("2026-12-16", "19:00", "21:45");
  assert.equal(times.start, "20261216T190000");
  assert.equal(times.end, "20261216T214500");
});

test("a missing end time runs two hours and can cross midnight", () => {
  assert.equal(feedTimes("2026-12-16", "19:00", null).end, "20261216T210000");
  assert.equal(feedTimes("2026-12-16", "23:10", null).end, "20261217T011000");
  assert.equal(feedTimes("2026-12-31", "23:30", null).end, "20270101T013000");
});

test("calendar-day arithmetic rolls months and accepts a negative step", () => {
  assert.equal(addCalendarDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addCalendarDays("2026-01-31", 1), "2026-02-01");
  assert.equal(addCalendarDays("2028-02-29", 1), "2028-03-01");
  assert.equal(addCalendarDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addCalendarDays("2028-03-01", -1), "2028-02-29");
  assert.equal(crossesMidnight("21:20", "00:25"), true);
  assert.equal(crossesMidnight("19:00", "21:45"), false);
  assert.equal(crossesMidnight("21:20", null), false);
  assert.equal(screeningEndDate("2026-12-16", "21:20", "00:25"), "2026-12-17");
  assert.equal(screeningEndDate("2026-12-16", "19:00", "21:45"), "2026-12-16");
});

test("wall-clock offsets used by reminders and ticket-sale events", () => {
  assert.deepEqual(shiftWallClock("2026-12-16", "21:20", -30), { date: "2026-12-16", time: "20:50" });
  assert.deepEqual(shiftWallClock("2026-12-17", "00:10", -30), { date: "2026-12-16", time: "23:40" });
  assert.deepEqual(shiftWallClock("2027-01-01", "00:10", -30), { date: "2026-12-31", time: "23:40" });
  assert.deepEqual(shiftWallClock("2026-12-16", "23:50", 30), { date: "2026-12-17", time: "00:20" });
});

test("a late show has not ended until the next morning in Amsterdam", () => {
  const screening = { date: "2026-12-16", startTime: "21:20", endTime: "00:25" };
  // 22:00 CET on the 16th, then 00:10 and 00:25 CET on the 17th.
  assert.equal(hasScreeningEnded(screening, new Date("2026-12-16T21:00:00Z")), false);
  assert.equal(hasScreeningEnded(screening, new Date("2026-12-16T23:10:00Z")), false);
  assert.equal(hasScreeningEnded(screening, new Date("2026-12-16T23:25:00Z")), true);
  assert.equal(hasScreeningEnded(screening, new Date("2026-12-17T12:00:00Z")), true);
});

test("the same end check follows CEST and a year boundary", () => {
  const summer = { date: "2026-07-16", startTime: "21:20", endTime: "00:25" };
  assert.equal(hasScreeningEnded(summer, new Date("2026-07-16T20:00:00Z")), false);
  assert.equal(hasScreeningEnded(summer, new Date("2026-07-16T22:10:00Z")), false);
  assert.equal(hasScreeningEnded(summer, new Date("2026-07-16T22:25:00Z")), true);

  const newYear = { date: "2026-12-31", startTime: "21:20", endTime: "00:25" };
  assert.equal(hasScreeningEnded(newYear, new Date("2026-12-31T23:10:00Z")), false);
  assert.equal(hasScreeningEnded(newYear, new Date("2026-12-31T23:25:00Z")), true);
});

test("clock-change nights still end at 00:25 Amsterdam, not at a UTC offset", () => {
  // 29 March 2026 springs forward at 02:00, after this screening has ended.
  // 25 October 2026 falls back at 03:00, also after 00:25.
  const spring = { date: "2026-03-28", startTime: "21:20", endTime: "00:25" };
  assert.equal(feedTimes("2026-03-28", "21:20", "00:25").end, "20260329T002500");
  assert.equal(hasScreeningEnded(spring, new Date("2026-03-28T23:10:00Z")), false);
  assert.equal(hasScreeningEnded(spring, new Date("2026-03-28T23:25:00Z")), true);

  const autumn = { date: "2026-10-24", startTime: "21:20", endTime: "00:25" };
  assert.equal(feedTimes("2026-10-24", "21:20", "00:25").end, "20261025T002500");
  assert.equal(hasScreeningEnded(autumn, new Date("2026-10-24T22:10:00Z")), false);
  assert.equal(hasScreeningEnded(autumn, new Date("2026-10-24T22:25:00Z")), true);
});

test("an end time on the screening date still ends that evening", () => {
  const screening = { date: "2026-12-16", startTime: "19:00", endTime: "21:30" };
  assert.equal(hasScreeningEnded(screening, new Date("2026-12-16T20:29:00Z")), false);
  assert.equal(hasScreeningEnded(screening, new Date("2026-12-16T20:30:00Z")), true);
});

test("without a start time the end stays on the screening date", () => {
  const screening = { date: "2026-12-16", endTime: "00:25" };
  assert.equal(hasScreeningEnded(screening, new Date("2026-12-15T23:30:00Z")), true);
  assert.equal(hasScreeningEnded({ date: "2026-12-16", endTime: null }, new Date("2026-12-16T12:00:00Z")), false);
  assert.equal(hasScreeningEnded({ date: "2026-12-15", endTime: null }, new Date("2026-12-16T12:00:00Z")), true);
  assert.equal(hasScreeningEnded({ date: null, endTime: "00:25" }, new Date("2026-12-16T12:00:00Z")), false);
});

test("the board keeps a midnight screening until the next morning", () => {
  const late = { date: "2026-12-16", releaseDate: null, startTime: "21:20", endTime: "00:25" };
  assert.equal(screeningIsUpcoming(late, new Date("2026-12-16T09:00:00Z")), true);
  assert.equal(screeningIsUpcoming(late, new Date("2026-12-16T23:10:00Z")), true);
  assert.equal(screeningIsUpcoming(late, new Date("2026-12-16T23:25:00Z")), false);
  const sameDay = { date: "2026-12-16", releaseDate: null, startTime: "19:00", endTime: "21:30" };
  assert.equal(screeningIsUpcoming(sameDay, new Date("2026-12-16T20:00:00Z")), true);
  assert.equal(screeningIsUpcoming(sameDay, new Date("2026-12-16T20:30:00Z")), false);
});
