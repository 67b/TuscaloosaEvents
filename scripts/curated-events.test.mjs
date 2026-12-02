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
    assert.equal(events.length, 2);
    const [race, parade] = events;
    assert.equal(race.source, YMCA);
    assert.equal(race.start, "2026-12-05T07:45:00-06:00");
    assert.match(race.description, /5K and 8K start at 8 a\.m\./);
    assert.equal(parade.id, base.id);
    assert.equal(parade.start, "2026-12-07T18:30:00-06:00");
    assert.match(parade.description, /tree lighting starts at 5:30 p\.m\./);
    assert.match(createIcs(parade), /DTSTART:20261208T003000Z/);
  }
});
