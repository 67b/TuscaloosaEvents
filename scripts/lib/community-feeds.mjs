import { cleanText, parseTime, TIMEZONE } from "./normalize.mjs";

export const VISIT = "Visit Tuscaloosa";
export const LIBRARY = "Tuscaloosa Public Library";
export const ARTS_COUNCIL = "The Arts Council of Tuscaloosa";
const artsCalendar = "https://tuscarts.org/calendar";
const artsFeed = "https://tuscarts.org/fetch/calendar/";
const visitApi = "https://visittuscaloosa.com/wp-json/kraken/v1/events-expanded";
const libraryApi = "https://www.tuscaloosa-library.org/wp-json/tribe/events/v1/events";
const pageSize = 50;
const localDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit"
});
const localClock = new Intl.DateTimeFormat("en-US", {
  timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset"
});

function daysAfter(date, days) {
  const midnight = new Date(date + "T00:00:00Z");
  midnight.setUTCDate(midnight.getUTCDate() + days);
  return midnight.toISOString().slice(0, 10);
}

function centralParts(instant) {
  return Object.fromEntries(localClock.formatToParts(instant).map(({ type, value }) => [type, value]));
}

function fromInstant(instant) {
  const p = centralParts(instant);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${p.timeZoneName.slice(3)}`;
}

function wallTime(date, time = { hour: 0, minute: 0 }) {
  const clock = [time.hour, time.minute].map((part) => String(part).padStart(2, "0")).join(":");
  const stamp = `${date}T${clock}:00`;
  const { timeZoneName } = centralParts(new Date(stamp + "-05:00"));
  return stamp + timeZoneName.slice(3);
}

export function startOfLocalDay(now = new Date()) {
  return new Date(wallTime(localDate.format(now)));
}

function visitDate(value) {
  if (!/^\d{8}$/.test(value)) throw new Error("missing or invalid Visit event date");
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`;
}

function sourceLink(value, api) {
  if (!value || new URL(value).origin !== new URL(api).origin) throw new Error("missing or unexpected event link");
  return value;
}

function localEventTimes(date, lastDay, startText, endText) {
  const time = parseTime(startText);
  const endTime = parseTime(endText);
  const start = wallTime(date, time ?? undefined);
  let end;
  if (!time) {
    end = wallTime(daysAfter(lastDay, 1));
  } else if (endTime) {
    // A show can run past midnight even when the feed gives it one calendar date.
    end = wallTime(lastDay, endTime);
    if (Date.parse(end) < Date.parse(start)) end = wallTime(daysAfter(lastDay, 1), endTime);
  } else {
    end = fromInstant(new Date(Date.parse(wallTime(lastDay, time)) + 3600000));
  }
  return { start, end, allDay: !time, timeStatus: time ? "confirmed" : "unknown" };
}

function visitEvent(row) {
  const fields = row.acf;
  const date = visitDate(fields.event_start_date);
  const lastDay = fields.event_end_date ? visitDate(fields.event_end_date) : date;
  return {
    id: `visit-${row.id}`, title: row.title, source: VISIT, sourceUrl: sourceLink(row.link, visitApi),
    ...localEventTimes(date, lastDay, fields.event_start_time, fields.event_end_time),
    venue: fields.events_addr_multi,
    address: [fields.events_addr1, fields.events_addr2, fields.events_city, fields.events_state, fields.events_zip].filter(Boolean).join(", "),
    category: "Community"
  };
}

function libraryEvent(row) {
  const venue = row.venue || {};
  const allDay = row.all_day;
  const start = allDay ? wallTime(row.start_date.slice(0, 10))
    : fromInstant(new Date(row.utc_start_date.replace(" ", "T") + "Z"));
  const end = allDay ? wallTime(daysAfter(row.end_date.slice(0, 10), 1))
    : fromInstant(new Date(row.utc_end_date.replace(" ", "T") + "Z"));
  return {
    id: `library-${row.id}`, title: row.title, source: LIBRARY, sourceUrl: sourceLink(row.url, libraryApi),
    start, end, allDay, venue: venue.venue,
    address: [venue.address, venue.city, venue.state, venue.zip].filter(Boolean).join(", "),
    description: cleanText((row.description || "").replace(/<[^>]*>/g, " ")),
    category: "Library", isVirtual: row.is_virtual
  };
}

async function readPages(url, decodePage, toEvent, getText, now) {
  const today = localDate.format(now);
  url.searchParams.set("start_date", today);
  url.searchParams.set("end_date", daysAfter(today, 30));
  url.searchParams.set("per_page", pageSize);
  const events = new Map();
  for (let page = 1; ; page++) {
    url.searchParams.set("page", page);
    const text = await getText(url.href);
    try {
      const { rows, lastPage } = decodePage(JSON.parse(text), page);
      if (!Array.isArray(rows)) throw new Error("expected an array of events");
      const before = events.size;
      for (const row of rows) {
        if (!row.id || !row.title) throw new Error("missing event ID or title");
        const event = toEvent(row);
        events.set(event.id, event);
      }
      if (rows.length && events.size === before) throw new Error("pagination repeated a page");
      if (lastPage) return [...events.values()];
      if (!rows.length) throw new Error("empty page before end of feed");
    } catch (error) {
      throw new Error(`${url.href}: ${error.message}`);
    }
  }
}

export function fetchVisitEvents(getText, now = new Date()) {
  const url = new URL(visitApi);
  url.searchParams.set("date_filter", "true");
  return readPages(url, (rows) => ({ rows, lastPage: rows.length < pageSize }), visitEvent, getText, now);
}

export function fetchLibraryEvents(getText, now = new Date()) {
  return readPages(new URL(libraryApi), (data, page) => {
    if (!Number.isInteger(data.total_pages)) throw new Error("missing library page count");
    return { rows: data.events, lastPage: page >= data.total_pages };
  }, libraryEvent, getText, now);
}

// Street addresses published at https://tuscarts.org/contact-us
const artsAddresses = {
  "Bama Theatre": "600 Greensboro Ave, Tuscaloosa, AL, 35401",
  "Cultural Arts Center": "620 Greensboro Ave, Tuscaloosa, AL, 35401"
};

export async function fetchArtsEvents(getText) {
  const text = await getText(artsFeed);
  try {
    const calendar = JSON.parse(text);
    if (!Array.isArray(calendar.filters)) throw new Error("unrecognized calendar response");
    const events = [];
    for (const [key, row] of Object.entries(calendar)) {
      if (!/^\d+$/.test(key)) continue; // Other entries describe the site's calendar controls.
      if (!row.id || !row.name || !row.startDate) throw new Error("missing performance ID, name or date");
      events.push({
        id: `tuscarts-${row.id}`, title: row.name, source: ARTS_COUNCIL,
        sourceUrl: /^https?:\/\//i.test(row.ticket_link) ? row.ticket_link : artsCalendar,
        ...localEventTimes(row.startDate, row.endDate || row.startDate, row.startTime, row.endTime),
        venue: row.location_name, address: artsAddresses[row.location_name] || "",
        category: "Arts"
      });
    }
    return events;
  } catch (error) {
    throw new Error(`${artsFeed}: ${error.message}`);
  }
}

// For a production at the same street address on the same day, the host
// lists each performance and has first-hand information about the showtimes.
export function preferArtsPerformances(events) {
  function production(event) {
    const street = event.address.split(",")[0].toLowerCase().replace(/\bavenue\b|\bave\./g, "ave").trim();
    return JSON.stringify([event.title.toLowerCase(), event.start.slice(0, 10), street]);
  }
  const hosted = new Set(events.filter((event) => event.source === ARTS_COUNCIL && event.address).map(production));
  return events.filter((event) => event.source !== VISIT || !hosted.has(production(event)));
}
