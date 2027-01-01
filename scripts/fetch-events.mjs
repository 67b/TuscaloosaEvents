import { pathToFileURL } from "node:url";
import { applyCuratedEvents, YMCA } from "./lib/curated-events.mjs";
import { ATHLETICS_SCHEDULES, combineQuadMeet, parseAthleticsSchedule } from "./lib/athletics.mjs";
import {
  ARTS_COUNCIL, LIBRARY, VISIT, fetchArtsEvents, fetchLibraryEvents, fetchVisitEvents,
  preferArtsPerformances, startOfLocalDay
} from "./lib/community-feeds.mjs";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import {
  addHours,
  cleanText,
  dedupeAndSort,
  normalizeEvent,
  TIMEZONE
} from "./lib/normalize.mjs";

const OUTPUT_PATH = new URL("../data/events.json", import.meta.url);
const execFileAsync = promisify(execFile);
const UA = "University of Alabama";
const ATHLETICS = "Alabama Athletics";
const AMPHITHEATER = "Mercedes-Benz Amphitheater";
const universityCalendar = "https://calendar.ua.edu/";
const showCalendar = "https://www.mercedesbenzamphitheater.com/shows";

const WEATHER_POINT = "33.2098,-87.5692";

const fetchOptions = {
  headers: {
    "user-agent": "TuscaloosaEventsBot/1.0 (+https://github.com/67b/TuscaloosaEvents)",
    "accept": "text/html,application/json,application/xml;q=0.9,*/*;q=0.8"
  }
};

// Only a failed request may reuse its own upcoming events. A successful empty
// calendar is authoritative, including when an organizer removes a show.
export function createSourceRefresher(previous, warnings, today = startOfLocalDay()) {
  return async function refresh(source, load, sourceUrl) {
    try {
      return await load();
    } catch (error) {
      const upcoming = previous.filter((event) => event.source === source
        && (!sourceUrl || event.sourceUrl === sourceUrl) && new Date(event.start) >= today);
      const cached = source === ATHLETICS ? combineQuadMeet(upcoming) : upcoming;
      const label = sourceUrl ? `${source} (${sourceUrl})` : source;
      warnings.push(`${label}: ${error.message}. Retained ${cached.length} upcoming event(s) from the previous snapshot.`);
      return cached;
    }
  };
}

async function main() {
  const today = startOfLocalDay();
  let previous = [];
  try {
    previous = JSON.parse(await readFile(OUTPUT_PATH, "utf8")).events;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const failures = [];
  const refresh = createSourceRefresher(previous, failures, today);
  const results = await Promise.all([
    refresh(UA, fetchUaEvents),
    ...ATHLETICS_SCHEDULES.map((sport) =>
      refresh(ATHLETICS, () => fetchAthleticsEvents(sport), sport.url)),
    refresh(VISIT, () => fetchVisitEvents(fetchText)),
    refresh(LIBRARY, () => fetchLibraryEvents(fetchText)),
    refresh(ARTS_COUNCIL, () => fetchArtsEvents(fetchText)),
    refresh(AMPHITHEATER, () => fetchAmphitheaterEvents(refresh))
  ]);

  const events = applyCuratedEvents(results.flat()).map(normalizeEvent).filter(Boolean);
  let normalized = dedupeAndSort(preferArtsPerformances(events))
    .filter((event) => new Date(event.start) >= today);

  let weatherUpdatedAt = "";
  try {
    const weatherByDate = await fetchTuscaloosaWeather();
    weatherUpdatedAt = new Date().toISOString();
    normalized = normalized.map((event) => ({
      ...event,
      weather: matchWeather(event, weatherByDate)
    })).map((event) => {
      if (!event.weather) {
        const { weather, ...rest } = event;
        return rest;
      }
      return event;
    });
  } catch (error) {
    failures.push(`weather.gov forecast unavailable: ${error?.message || error}`);
  }

  const payload = {
    updatedAt: new Date().toISOString(),
    timezone: TIMEZONE,
    weatherSource: "https://api.weather.gov/",
    weatherUpdatedAt,
    sources: [UA, ATHLETICS, VISIT, LIBRARY, ARTS_COUNCIL, AMPHITHEATER, YMCA],
    warnings: failures,
    events: normalized
  };

  await mkdir(new URL("../data/", import.meta.url), { recursive: true });
  await writeFile(OUTPUT_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  for (const source of payload.sources) {
    console.log(`${source}: ${normalized.filter((event) => event.source === source).length} upcoming event(s)`);
  }
  console.log(`Wrote ${normalized.length} events to data/events.json`);
  if (failures.length) {
    console.warn(`Completed with ${failures.length} source warning(s):`);
    for (const failure of failures) console.warn(`- ${failure}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

async function fetchAthleticsEvents(sport) {
  return parseAthleticsSchedule(await fetchText(sport.url), sport);
}

async function fetchUaEvents() {
  const html = await fetchText(universityCalendar);
  const events = [];

  for (const block of extractJsonLd(html)) {
    const items = Array.isArray(block) ? block : [block];
    for (const item of items) {
      if (item?.["@type"] !== "Event" || !item.name || !item.startDate) continue;
      const location = item.location || {};
      const venue = typeof location === "string" ? location : location.name;
      const address = typeof location === "string" ? "" : flattenAddress(location.address);
      const allDay = !String(item.startDate).includes("T");

      events.push({
        title: item.name,
        source: UA,
        sourceUrl: item.url || universityCalendar,
        start: item.startDate,
        end: item.endDate || (allDay ? addHours(`${item.startDate}T00:00:00-05:00`, 24) : addHours(item.startDate, 1)),
        allDay,
        venue,
        address,
        description: item.description || "University of Alabama event listed on the campus calendar.",
        category: "Campus",
        isVirtual: /virtual|online/i.test(`${venue} ${address}`)
      });
    }
  }

  if (events.length) return events;

  const cardPattern = /<div[^>]+class="[^"]*em-card[^"]*"[\s\S]*?<\/div>\s*<\/div>/gi;
  for (const match of html.matchAll(cardPattern)) {
    const card = match[0];
    const title = cleanText(htmlToText(card.match(/class="[^"]*event-name[^"]*"[\s\S]*?<\/a>/i)?.[0] || ""));
    const start = card.match(/<em-local-time[^>]+start="([^"]+)"/i)?.[1];
    if (!title || !start) continue;

    const end = card.match(/<em-local-time[^>]+end="([^"]+)"/i)?.[1];
    const venue = cleanText(htmlToText(card.match(/em-card_event-text[\s\S]*?<\/p>/i)?.[0] || ""));
    events.push({
      title,
      source: UA,
      sourceUrl: universityCalendar,
      start,
      end: end || addHours(start, 1),
      allDay: !String(start).includes("T"),
      venue: /share|interested|free|new/i.test(venue) ? "" : venue,
      address: /virtual/i.test(venue) ? "" : "Tuscaloosa, AL",
      description: "University of Alabama event listed on the campus calendar.",
      category: "Campus",
      isVirtual: /virtual/i.test(card)
    });
  }

  return events;
}

export async function fetchAmphitheaterEvents(refresh, getText = fetchText) {
  const listing = await getText(showCalendar);
  const section = listing.match(/<section\b[^>]*aria-label=["']Upcoming shows["'][^>]*>([\s\S]*?)<\/section>/i);
  if (!section) throw new Error(`${showCalendar}: upcoming shows section missing`);
  const links = new Set();
  for (const match of section[1].matchAll(/<a\b[^>]*\shref=["'](\/shows\/[\w-]+)\/?["']/gi)) {
    links.add(new URL(match[1], showCalendar).href);
  }
  if (!links.size && /<article\b/i.test(section[1])) throw new Error(`${showCalendar}: show links missing`);

  const events = [];
  for (const url of links) {
    const show = await refresh(AMPHITHEATER, async () => {
      const item = extractJsonLd(await getText(url)).find((item) => item?.["@type"] === "MusicEvent");
      if (!item?.name || !item.startDate) throw new Error("MusicEvent name or start date missing");
      if (/EventCancelled|EventPostponed/.test(item.eventStatus)) return [];
      const allDay = !item.startDate.includes("T");
      return [{
        title: item.name, source: AMPHITHEATER, sourceUrl: url, start: item.startDate,
        end: item.endDate || (allDay ? undefined : new Date(Date.parse(item.startDate) + 3 * 3600000).toISOString()),
        allDay, timeStatus: allDay ? "unknown" : "confirmed", venue: item.location?.name || AMPHITHEATER,
        address: flattenAddress(item.location?.address), description: item.description, category: "Music"
      }];
    }, url);
    events.push(...show);
  }
  return events;
}

async function fetchTuscaloosaWeather() {
  const pointResponse = await fetch(`https://api.weather.gov/points/${WEATHER_POINT}`, {
    headers: {
      "user-agent": fetchOptions.headers["user-agent"],
      "accept": "application/geo+json,application/json"
    }
  });
  if (!pointResponse.ok) throw new Error(`points endpoint returned ${pointResponse.status}`);

  const point = await pointResponse.json();
  const forecastUrl = point.properties?.forecast;
  if (!forecastUrl) throw new Error("points endpoint did not include a forecast URL");

  const forecastResponse = await fetch(forecastUrl, {
    headers: {
      "user-agent": fetchOptions.headers["user-agent"],
      "accept": "application/geo+json,application/json"
    }
  });
  if (!forecastResponse.ok) throw new Error(`forecast endpoint returned ${forecastResponse.status}`);

  const forecast = await forecastResponse.json();
  const periods = forecast.properties?.periods || [];
  const byDate = new Map();

  for (const period of periods) {
    const date = period.startTime?.slice(0, 10);
    if (!date) continue;

    const bucket = byDate.get(date) || {};
    const normalizedPeriod = {
      temperature: period.temperature,
      temperatureUnit: period.temperatureUnit || "F",
      precipitationChance: period.probabilityOfPrecipitation?.value ?? null,
      periodName: period.name
    };

    if (period.isDaytime) {
      bucket.day = normalizedPeriod;
    } else {
      bucket.night = normalizedPeriod;
    }
    byDate.set(date, bucket);
  }

  return byDate;
}

// Keep response metadata in the job log only. Error messages reach events.json.
function logCalendarRefusal(source, headers) {
  const details = [];
  const server = headers.get("server");
  const ray = headers.get("cf-ray");
  const type = headers.get("content-type")?.split(";", 1)[0].trim();
  if (server && /^[a-z0-9._-]{1,40}$/i.test(server)) details.push(`server=${server}`);
  if (ray && /^[a-f0-9]{16}(-[a-z]{3})?$/i.test(ray)) details.push(`cf-ray=${ray}`);
  if (type && /^[a-z0-9.+-]{1,24}\/[a-z0-9.+-]{1,48}$/i.test(type)) details.push(`content-type=${type}`);
  if (headers.get("cf-mitigated") === "challenge") details.push("cf-mitigated=challenge");
  if (details.length) console.warn(`${source} HTTP 403: ${details.join(" ")}`);
}

export async function fetchText(url) {
  let requestLabel = url;
  let text;
  try {
    const response = await fetch(url, { ...fetchOptions, signal: AbortSignal.timeout(20000) });
    if (response.status === 403) {
      const host = new URL(url).hostname;
      const source = host === "visittuscaloosa.com" ? VISIT
        : host === "www.tuscaloosa-library.org" ? LIBRARY : null;
      if (source) {
        logCalendarRefusal(source, response.headers);
        requestLabel = host;
      }
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    text = await response.text();
  } catch (error) {
    if (!shouldUseCurlFallback(error)) throw new Error(`${requestLabel}: ${error.message}`);
    text = await fetchTextWithCurl(url);
  }
  if (/<title[^>]*>\s*(?:Just a moment\.{0,3}|Access denied|Attention Required!.*Cloudflare)\s*<\/title>|<form\b[^>]*id=["']challenge-form["']/i.test(text)) {
    throw new Error(`${url} returned an access challenge`);
  }
  return text;
}

function extractJsonLd(html) {
  const blocks = [];
  const pattern = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    try {
      blocks.push(JSON.parse(match[1]));
    } catch {
      // Ignore malformed structured data from third-party embeds.
    }
  }
  return blocks;
}

async function fetchTextWithCurl(url) {
  const { stdout } = await execFileAsync("curl", [
    "-L",
    "--fail",
    "--max-time", "20",
    "--silent",
    "--show-error",
    "--user-agent",
    fetchOptions.headers["user-agent"],
    url
  ], {
    maxBuffer: 10 * 1024 * 1024
  });

  return stdout;
}

function shouldUseCurlFallback(error) {
  const message = String(error?.message || error?.cause?.message || error);
  return /certificate|unable to verify|fetch failed/i.test(message);
}

function flattenAddress(address) {
  if (!address) return "";
  if (typeof address === "string") return cleanText(address);
  return cleanText([
    address.streetAddress,
    address.addressLocality,
    address.addressRegion,
    address.postalCode
  ].filter(Boolean).join(", "));
}

function matchWeather(event, weatherByDate) {
  const date = event.start.slice(0, 10);
  const hour = Number(event.start.slice(11, 13));
  const bucket = weatherByDate.get(date);
  if (!bucket) return null;

  const forecast = hour >= 18 ? bucket.night || bucket.day : bucket.day || bucket.night;
  if (!forecast) return null;

  return {
    forecastDate: date,
    temperature: forecast.temperature,
    temperatureUnit: forecast.temperatureUnit,
    precipitationChance: forecast.precipitationChance,
    periodName: forecast.periodName
  };
}

function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(?:h1|h2|h3|h4|p|li|div|section|article|br)>/gi, "\n")
    .replace(/<h3[^>]*>/gi, "\n### ")
    .replace(/<h4[^>]*>/gi, "\n#### ")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}
