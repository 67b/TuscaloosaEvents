// Verified, date-specific additions and corrections. Past dates are filtered by
// the same Central Time cutoff as the upstream listings in fetch-events.mjs.
export const YMCA = "YMCA of Tuscaloosa";

// Final week of the city rink's 2026–27 seasonal calendar.
const skatingDates = [
  ["2026-12-29", "10:00", "21:00", 12],
  ["2026-12-30", "10:00", "21:00", 15],
  ["2026-12-31", "10:00", "18:00", 15],
  ["2027-01-01", "10:00", "22:00", 15],
  ["2027-01-02", "10:00", "22:00", 15],
  ["2027-01-03", "13:00", "20:00", 10]
];

const curatedEvents = [
  ...skatingDates.map(([date, opens, closes, price]) => ({
    id: `visit-19952_${date.replaceAll("-", "")}`,
    title: "Holidays on the Plaza 2026 – Ice Skating",
    source: "Visit Tuscaloosa",
    sourceUrl: "https://liveplaytuscaloosa.com/city-events/holidays-on-the-plaza/",
    start: `${date}T${opens}:00-06:00`,
    end: `${date}T${closes}:00-06:00`,
    venue: "Government Plaza",
    address: "Almon Avenue, Tuscaloosa, AL",
    description: `$${price} per skater, including skate rental. Pay on site (cashless). Adult supervision required; check the organizer for weather closures.`,
    category: "Community"
  })),
  {
    id: "visit-14823_20270102",
    title: "Tuscaloosa Farmers Market",
    source: "Visit Tuscaloosa",
    sourceUrl: "https://www.tuscaloosafarmersmarket.com/",
    start: "2027-01-02T07:00:00-06:00",
    end: "2027-01-02T12:00:00-06:00",
    venue: "Tuscaloosa River Market",
    address: "1900 Jack Warner Parkway, Tuscaloosa, AL 35401",
    description: "The Saturday market reopens after the holiday closure. Free admission and parking; held inside, rain or shine.",
    category: "Community"
  },
  {
    id: "visit-19835_20261207",
    title: "50th Annual West Alabama Christmas Parade",
    source: "Visit Tuscaloosa",
    sourceUrl: "https://www.tcpara.org/parade",
    start: "2026-12-07T18:30:00-06:00",
    end: "2026-12-07T20:00:00-06:00",
    venue: "Downtown Tuscaloosa",
    address: "714 Greensboro Ave., Tuscaloosa, AL, 35401",
    description: "The parade begins at 6:30 p.m. The tree lighting starts at 5:30 p.m. on the Tuscaloosa County Courthouse steps."
  },
  {
    id: "ymca-rudolph-run-2026-12-05",
    title: "YMCA Rudolph Run",
    source: YMCA,
    sourceUrl: "https://runsignup.com/Race/AL/Tuscaloosa/YMCARudolphRun2023",
    start: "2026-12-05T07:45:00-06:00",
    end: "2026-12-05T10:00:00-06:00",
    venue: "Downtown YMCA",
    address: "2300 13th St., Tuscaloosa, AL, 35401",
    description: "The one-mile fun run starts at 7:45 a.m. The 5K and 8K start at 8 a.m.",
    recommendedAges: "All ages",
    category: "Recreation"
  }
];

// Organizer-confirmed closures, scoped to individual upstream occurrences.
const excludedOccurrenceIds = new Set([
  // City rink calendar: closed Christmas Eve and Christmas Day.
  "visit-19952_20261224",
  "visit-19952_20261225",
  // Market's annual holiday closure and Kentuck's posted holiday hours.
  "visit-14823_20261226",
  "visit-18935_20261226"
]);

// Replace by the upstream occurrence ID rather than by time, which is the
// field being corrected. Applying this after source retrieval handles both
// fresh rows and cached rows, or a source that omitted the listing entirely.
export function applyCuratedEvents(events) {
  const curatedIds = new Set(curatedEvents.map(({ id }) => id));
  return [...events.filter(({ id }) => !curatedIds.has(id) && !excludedOccurrenceIds.has(id)), ...curatedEvents];
}
