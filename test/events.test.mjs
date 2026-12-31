import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createSourceRefresher, fetchAmphitheaterEvents, fetchText } from "../scripts/fetch-events.mjs";
import { ARTS_COUNCIL, VISIT, fetchArtsEvents, fetchVisitEvents, fetchLibraryEvents, preferArtsPerformances, startOfLocalDay } from "../scripts/lib/community-feeds.mjs";

const now = new Date("2026-10-01T03:00:00Z"); // Still September 30 in Tuscaloosa.
const visit = {
  id: "42_20261003", title: "Tuscaloosa Oktoberfest", link: "https://visittuscaloosa.com/event/oktoberfest/",
  acf: { event_start_date: "20261003", event_end_date: "20261003", event_start_time: "10:00 am",
    event_end_time: "4:00 pm", events_addr_multi: "Government Plaza", events_city: "Tuscaloosa" }
};
const library = {
  id: 3, title: "Sewing Lab", url: "https://www.tuscaloosa-library.org/event/sewing-lab/",
  utc_start_date: "2026-11-30 15:30:00", utc_end_date: "2026-11-30 18:30:00",
  all_day: false, venue: { venue: "Weaver Bolden Branch" }, description: "<p>All ages</p>"
};

test("Visit reads each occurrence page within the local date window", async () => {
  const dates = [];
  const events = await fetchVisitEvents(async (href) => {
    const query = new URL(href).searchParams;
    assert.equal(query.get("start_date"), "2026-09-30");
    assert.equal(query.get("end_date"), "2026-10-30");
    dates.push(query.get("page"));
    const rows = query.get("page") === "1"
      ? Array.from({ length: Number(query.get("per_page")) }, (_, i) => ({ ...visit, id: i + 1 }))
      : [{ ...visit, acf: { ...visit.acf, event_start_time: "", event_end_time: "" } }];
    return JSON.stringify(rows);
  }, now);
  assert.deepEqual(dates, ["1", "2"]);
  assert.equal(events.length, 51);
  assert.equal(events[0].start, "2026-10-03T10:00:00-05:00");
  assert.equal(events[0].end, "2026-10-03T16:00:00-05:00");
  assert.equal(events[0].venue, "Government Plaza");
  assert.equal(events[0].sourceUrl, visit.link);
  assert.equal(events.at(-1).timeStatus, "unknown");
  assert.equal(events.at(-1).end, "2026-10-04T00:00:00-05:00");
});

test("library follows its page count and preserves local times, all-day bounds and attribution", async () => {
  const events = await fetchLibraryEvents(async (href) => {
    const first = new URL(href).searchParams.get("page") === "1";
    const row = first ? library : { ...library, id: 8, all_day: true,
      start_date: "2026-03-07 00:00:00", end_date: "2026-03-08 23:59:59" };
    return JSON.stringify({ total_pages: 2, events: [row] });
  }, now);
  assert.equal(events[0].sourceUrl, library.url);
  assert.equal(events[0].description, "All ages");
  assert.equal(events[0].venue, "Weaver Bolden Branch");
  assert.deepEqual(events.map(({ start, end }) => [start, end]), [
    ["2026-11-30T09:30:00-06:00", "2026-11-30T12:30:00-06:00"],
    ["2026-03-07T00:00:00-06:00", "2026-03-09T00:00:00-05:00"]
  ]);
});

test("an invalid response names the feed URL and page, while an empty calendar is valid", async () => {
  await assert.rejects(fetchVisitEvents(async () => "<html>Unexpected</html>", now), /events-expanded.*page=1:/);
  await assert.rejects(fetchLibraryEvents(async () => "{}", now), /missing library page count/);
  assert.deepEqual(await fetchLibraryEvents(async () => '{"events":[],"total_pages":0}', now), []);
});

test("the refresh retains only upcoming rows belonging to the failed schedule", async () => {
  const url = "https://rolltide.com/sports/football/schedule";
  const game = { source: "Alabama Athletics", sourceUrl: url, start: "2026-10-03T10:00:00-05:00" };
  const warnings = [];
  const refresh = createSourceRefresher([game, { ...game, sourceUrl: url.replace("football", "baseball") },
    { ...game, start: "2026-09-29T23:59:00-05:00" }, { ...game, source: "Other" }], warnings, startOfLocalDay(now));
  assert.deepEqual(await refresh(game.source, () => { throw new Error("HTTP 403"); }, url), [game]);
  assert.match(warnings[0], /football.*HTTP 403.*Retained 1/);
  assert.deepEqual(await refresh(game.source, async () => [], url), []);
  assert.equal(warnings.length, 1);
});

test("HTTP refusal and HTTP 200 challenge pages fail once without transport retries", async (t) => {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    res.writeHead(req.url === "/limited" ? 429 : 200);
    res.end("<title>Just a moment...</title>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(fetchText(base + "/limited"), /limited.*HTTP 429/);
  await assert.rejects(fetchText(base + "/challenge"), /challenge.*access challenge/);
  assert.deepEqual(hits, ["/limited", "/challenge"]);
});

test("amphitheater uses show start time and keeps other shows when a listing disappears or fails", async () => {
  const base = "https://www.mercedesbenzamphitheater.com/shows";
  const listing = '<section aria-label="Upcoming shows"><a href="/shows/live">Live</a><a href="/shows/cancelled">Cancelled</a><a href="/shows/silent">Silent</a></section>';
  const prior = { source: "Mercedes-Benz Amphitheater", sourceUrl: base + "/silent", start: "2027-01-01" };
  const warnings = [];
  const refresh = createSourceRefresher([prior, { ...prior, sourceUrl: base + "/gone" }], warnings, now);
  const events = await fetchAmphitheaterEvents(refresh, async (url) => {
    if (url === base) return listing;
    if (url.endsWith("/silent")) return "<html>Changed markup</html>";
    const show = { "@type": "MusicEvent", name: "Artist", startDate: "2027-04-01T19:00:00-05:00",
      doorTime: "2027-04-01T18:00:00-05:00",
      eventStatus: url.endsWith("/cancelled") ? "https://schema.org/EventCancelled" : "https://schema.org/EventScheduled" };
    return `<script type="application/ld+json">${JSON.stringify(show)}</script>`;
  });
  assert.deepEqual(events.map((event) => event.sourceUrl), [base + "/live", prior.sourceUrl]);
  assert.equal(events[0].start, "2027-04-01T19:00:00-05:00");
  assert.match(warnings[0], /shows\/silent.*MusicEvent.*Retained 1/);
  await assert.rejects(fetchAmphitheaterEvents(refresh, async () => "<html>Homepage</html>"), /section missing/);
});

test("the Arts Council supplies independent performances and its venue's published showtimes win", async () => {
  const row = { id: "1", name: "Film", startDate: "2026-12-15", endDate: "2026-12-15",
    startTime: "07:00 PM", endTime: "08:37 PM", location_name: "Bama Theatre" };
  const shows = await fetchArtsEvents(async () => JSON.stringify({
    0: row, 1: { ...row, id: "2", startTime: "02:00 PM" }, filters: []
  }));
  assert.equal(shows[0].source, ARTS_COUNCIL);
  assert.equal(shows[0].start, "2026-12-15T19:00:00-06:00");
  assert.equal(shows[0].sourceUrl, "https://tuscarts.org/calendar");
  const visitorListing = { ...shows[0], source: VISIT, start: "2026-12-15T07:00:00-06:00",
    venue: "", address: "600 Greensboro Avenue, Tuscaloosa" };
  const otherVenue = { ...visitorListing, address: "Another venue" };
  assert.deepEqual(preferArtsPerformances([...shows, visitorListing, otherVenue]), [...shows, otherVenue]);
  assert.deepEqual(await fetchArtsEvents(async () => '{"filters":[]}'), []);
  await assert.rejects(fetchArtsEvents(async () => "{}"), /tuscarts.org.*unrecognized/);
});

test("calendar refusals log only safe fields and retain rows until expiry", async (t) => {
  const log = t.mock.method(console, "warn", () => {});
  const request = t.mock.method(globalThis, "fetch", async () => new Response("private body", {
    status: 403,
    headers: {
      server: "cloudflare", "cf-ray": "0123456789abcdef-ATL", "cf-mitigated": "challenge",
      "content-type": "text/html; boundary=private", "set-cookie": "private",
      authorization: "private", location: "https://example.org/?token=private"
    }
  }));
  const warnings = [];
  const load = () => fetchVisitEvents(fetchText, now);
  const fresh = await fetchVisitEvents(async () => JSON.stringify([visit]), now);
  const refresh = createSourceRefresher(fresh, warnings, startOfLocalDay(now));
  const cached = await refresh(VISIT, load);
  assert.deepEqual(cached, fresh);
  assert.equal(warnings[0], "Visit Tuscaloosa: visittuscaloosa.com: HTTP 403. Retained 1 upcoming event(s) from the previous snapshot.");
  assert.deepEqual(log.mock.calls[0].arguments, [
    "Visit Tuscaloosa HTTP 403: server=cloudflare cf-ray=0123456789abcdef-ATL content-type=text/html cf-mitigated=challenge"
  ]);

  request.mock.mockImplementation(async () => new Response(null, {
    status: 403, headers: { server: "x".repeat(41), "cf-ray": "::warning::", "content-type": "text/html?key=private" }
  }));
  const later = createSourceRefresher(cached, warnings, new Date("2026-10-05T05:00:00Z"));
  assert.deepEqual(await later(VISIT, load), []);
  assert.match(warnings[1], /Retained 0/);
  await assert.rejects(fetchText("https://www.tuscaloosa-library.org/?token=private"),
    { message: "www.tuscaloosa-library.org: HTTP 403" });
  assert.equal(log.mock.callCount(), 1);
  assert.equal(request.mock.callCount(), 3);
});
