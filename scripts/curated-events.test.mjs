import assert from "node:assert/strict";
import test from "node:test";
import { createSourceRefresher } from "./fetch-events.mjs";
import { applyCuratedEvents, YMCA } from "./lib/curated-events.mjs";
import { createIcs } from "./lib/calendar.mjs";
import { dedupeAndSort, normalizeEvent, validateEvents } from "./lib/normalize.mjs";

const base = {
  id: "visit-19835_20261207",
  title: "50th Annual West Alabama Christmas Parade",
  source: "Visit Tuscaloosa",
  sourceUrl: "https://visittuscaloosa.com/event/50th-annual-west-alabama-christmas-parade/",
  start: "2026-12-07T17:30:00-06:00"
};
const today = new Date("2026-12-02T00:00:00-06:00");

test("verified holiday listings survive fresh, cached and empty source results", async () => {
  const warnings = [];
  const refresh = createSourceRefresher([base], warnings, today);
  const cached = await refresh(base.source, async () => { throw new Error("HTTP 403"); });
  assert.deepEqual(cached, [base]);
  assert.equal(warnings.length, 1);
  for (const rows of [[base], cached, []]) {
    const events = dedupeAndSort(applyCuratedEvents(rows).map(normalizeEvent));
    assert.deepEqual(validateEvents(events), []);
    const decemberEvents = events.filter(event => event.start < "2026-12-29");
    assert.equal(decemberEvents.length, 2);
    const [race, parade] = decemberEvents;
    assert.equal(race.source, YMCA);
    assert.equal(race.start, "2026-12-05T07:45:00-06:00");
    assert.match(race.description, /5K and 8K start at 8 a\.m\./);
    assert.equal(parade.id, base.id);
    assert.equal(parade.start, "2026-12-07T18:30:00-06:00");
    assert.match(parade.description, /tree lighting starts at 5:30 p\.m\./);
    assert.match(createIcs(parade), /DTSTART:20261208T003000Z/);
  }
});

test("verified holiday closures stay excluded from fresh and cached source results", async () => {
  const excluded = [
    "visit-19952_20261224",
    "visit-19952_20261225",
    "visit-14823_20261226",
    "visit-18935_20261226"
  ];
  const retained = [
    ["visit-19952_20261226", "2026-12-26"],
    ["visit-19952_20261227", "2026-12-27"],
    ["visit-14823_20270102", "2027-01-02"],
    ["visit-18935_20270102", "2027-01-02"],
    ["other-event_20261226", "2026-12-26"]
  ];
  const rows = [
    ...excluded.map(id => [id, id.slice(-8).replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")]),
    ...retained
  ].map(([id, day]) => ({ ...base, id, start: day + "T10:00:00-06:00" }));
  const warnings = [];
  const refresh = createSourceRefresher(rows, warnings, new Date("2026-12-23T00:00:00-06:00"));
  const fresh = await refresh(base.source, async () => rows);
  const cached = await refresh(base.source, async () => { throw new Error("HTTP 403"); });
  assert.deepEqual(fresh, rows);
  assert.deepEqual(cached, rows);
  assert.equal(warnings.length, 1);
  for (const imported of [fresh, cached]) {
    const ids = new Set(applyCuratedEvents(imported).map(({ id }) => id));
    for (const id of excluded) assert.ok(!ids.has(id), id);
    for (const [id] of retained) assert.ok(ids.has(id), id);
  }
});

test("final skating dates and market reopening survive missing, cached and fresh rows", async () => {
  const expected = [
    ["visit-19952_20261229", "2026-12-29T10:00:00-06:00", "2026-12-29T21:00:00-06:00", /\$12 per skater/],
    ["visit-19952_20261230", "2026-12-30T10:00:00-06:00", "2026-12-30T21:00:00-06:00", /\$15 per skater/],
    ["visit-19952_20261231", "2026-12-31T10:00:00-06:00", "2026-12-31T18:00:00-06:00", /\$15 per skater/],
    ["visit-19952_20270101", "2027-01-01T10:00:00-06:00", "2027-01-01T22:00:00-06:00", /\$15 per skater/],
    ["visit-19952_20270102", "2027-01-02T10:00:00-06:00", "2027-01-02T22:00:00-06:00", /\$15 per skater/],
    ["visit-19952_20270103", "2027-01-03T13:00:00-06:00", "2027-01-03T20:00:00-06:00", /\$10 per skater/],
    ["visit-14823_20270102", "2027-01-02T07:00:00-06:00", "2027-01-02T12:00:00-06:00", /Free admission/]
  ];
  const upstream = expected.map(([id, start]) => ({
    ...base, id, start: start.slice(0, 10) + "T00:00:00-06:00", allDay: true, timeStatus: "unknown"
  }));
  const today = new Date("2026-12-28T00:00:00-06:00");
  const warnings = [];
  const refresh = createSourceRefresher(upstream, warnings, today);
  const cached = await refresh(base.source, async () => { throw new Error("HTTP 403"); });
  assert.equal(warnings.length, 1);
  for (const rows of [[], cached, upstream]) {
    const events = dedupeAndSort(applyCuratedEvents(rows).map(normalizeEvent))
      .filter(event => new Date(event.start) >= today);
    assert.deepEqual(validateEvents(events), []);
    assert.equal(events.length, expected.length);
    for (const [id, start, end, description] of expected) {
      const matches = events.filter(event => event.id === id);
      assert.equal(matches.length, 1, id);
      assert.equal(matches[0].start, start);
      assert.equal(matches[0].end, end);
      assert.equal(matches[0].timeStatus, "confirmed");
      assert.equal(matches[0].allDay, false);
      assert.match(matches[0].description, description);
    }
    assert.equal(events.filter(event => new Date(event.start) >= new Date("2027-01-04T00:00:00-06:00")).length, 0);
  }
});
