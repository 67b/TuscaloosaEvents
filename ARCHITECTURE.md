# Architecture Overview

This document explains how **TuscaloosaEvents** works end-to-end in a beginner-friendly way.

The project is a **static-site event aggregator**:
- data is collected by scripts,
- saved as JSON in the repository,
- and served directly by GitHub Pages.

No backend server is required for public visitors.

## 1) High-level system diagram

```mermaid
flowchart TD
    A[Event Sources\nCommunity calendars and listings] --> B[scripts/fetch-events.mjs\nFetch + parse + normalize]
    B --> C[data/events.json\nCommitted snapshot of current events]
    C --> D[index.html + assets/app.js\nClient-side rendering + search + calendar export]
    D --> E[GitHub Pages\nStatic site hosting]
    E --> F[Public website users]

    G[GitHub Actions\nrefresh-events.yml daily schedule + manual run] --> B
    B --> H[npm run validate]
    H --> C
```

## 2) Data flow: from sources to `data/events.json`

The pipeline is implemented in `scripts/fetch-events.mjs`.

### Source ingestion
The daily job reads public event data with an identifying user agent. Each source has its own retrieval method.

| Source | How the refresh gets events |
| --- | --- |
| Visit Tuscaloosa | The publisher's WordPress API lists individual dated occurrences, including featured events when their dates enter the window. One paged query replaces the events page and the separate hard-coded Oktoberfest request. [Public API directory](https://visittuscaloosa.com/wp-json/kraken/v1) |
| Tuscaloosa Public Library | The library advertises both a REST API and an iCalendar export. The REST API provides all pages in a given date range, occurrence IDs, branch addresses and UTC timestamps. [Events API](https://www.tuscaloosa-library.org/wp-json/tribe/events/v1/events) · [iCalendar subscription](https://www.tuscaloosa-library.org/events/?ical=1) |
| The Arts Council of Tuscaloosa | Its public calendar reads a JSON feed of performances, films and workshops, including multiple showtimes at the Bama Theatre. This independently hosted source supplies local arts listings when a tourism or library request fails. For matching titles at the same street address on the same day, the council supplies the showtimes. [Council calendar](https://tuscarts.org/calendar) · [Calendar feed](https://tuscarts.org/fetch/calendar/) |
| Mercedes-Benz Amphitheater | The old WordPress calendar export now returns the homepage as HTML with HTTP 200. The refresh finds shows on the official listing and reads the published `MusicEvent` JSON-LD on each detail page. The start time is the performance time. [Upcoming shows](https://www.mercedesbenzamphitheater.com/shows) |
| University of Alabama and Alabama Athletics | The campus calendar supplies structured event data and the 15 official athletics schedules supply home fixtures. Each sport refreshes independently. [Campus calendar](https://calendar.ua.edu/) · [Athletics schedules](https://rolltide.com/) |

The November 27, 2026 refresh received HTTP 403 for both Visit Tuscaloosa HTML requests and the library HTML listing. It published 113 campus and athletics events. Visit and the library expose public machine-readable endpoints that return more than one page when necessary. The job requests today through 30 days ahead in Tuscaloosa and follows the pages sequentially. [Scheduled run](https://github.com/67b/TuscaloosaEvents/actions/runs/46060127579)

The GitHub-hosted branch refresh also received HTTP 403 from both public APIs, although they served current events to the local refresh. Upcoming events in the snapshot provide temporary coverage. New library-specific programs require a successful library request. The library also offers iCalendar on the same host. The independent Arts Council calendar provides fresh local programming under its own attribution. [Branch refresh](https://github.com/67b/TuscaloosaEvents/actions/runs/46173868027)

Browser automation would add a browser installation to the daily job and would still be subject to each publisher's access rules. The refresh uses the publishers' public interfaces and stops on HTTP refusals and recognized access challenges. Patch prohibits automated collection from its calendar. [Patch Terms of Use](https://patch.com/terms)

### Normalization and cleanup
After source fetches complete:
1. Results are merged.
2. Events are normalized to a common shape.
3. Duplicates are reduced.
4. Events are sorted by date.
5. Past events are filtered out.

### Weather enrichment (best effort)
The script also requests forecast data from `api.weather.gov` and attaches weather summaries to matching event dates when available.

If weather or a source fails, the pipeline **does not hard-fail the whole output**; warnings are recorded.

### Output structure
The script writes `data/events.json` with:
- `updatedAt`, `timezone`, and source metadata,
- optional weather metadata,
- `warnings` for partial failures,
- final normalized `events` array.

This keeps the frontend simple: it only needs to read one JSON file.

## 3) Validation flow

Validation is run with:
- `npm run validate`

In automation, validation runs after fetch and before committing refreshed data.

Conceptually:
1. Fetch data
2. Validate generated JSON and structure
3. Commit updated `data/events.json` if changed

## 4) GitHub Actions automation

Automation is defined in `.github/workflows/refresh-events.yml`.

The workflow:
1. Runs on a daily cron schedule (and supports manual dispatch).
2. Sets up Node.js.
3. Runs:
   - `npm run fetch`
   - `npm run validate`
4. Auto-commits `data/events.json` when refreshed.

This keeps event data current without adding backend infrastructure.

## 5) Deployment flow (GitHub Pages)

```mermaid
flowchart LR
    A[Commit to main] --> B[GitHub Pages build/deploy]
    B --> C[Serve repository static files]
    C --> D[index.html fetches data/events.json]
    D --> E[Users view current event list]
```

Because data is committed into the repo, deployment stays static and predictable.

## 6) Static-site design philosophy

TuscaloosaEvents intentionally favors:
- **clarity** over complexity,
- **committed data** over runtime infrastructure,
- **beginner-readable workflows** over heavy tooling.

Why this helps:
- easier onboarding for new contributors,
- fewer moving parts to debug,
- low-maintenance hosting on GitHub Pages.

## 7) Failure tolerance philosophy

The project prefers **graceful degradation**:
- Each failed source can retain its own still-upcoming events from the last snapshot. A failed sport or individual show keeps only records with that schedule or show URL. Successful refreshes, including empty calendars, replace earlier listings.
- If weather enrichment fails, events still publish.
- The log reports upcoming totals per source. Warnings in the log and snapshot describe the failure and how many events came from an earlier refresh. Those listings can miss cancellations or newly announced events until the source recovers.

This supports reliability and keeps the site useful even during partial outages.

## 8) Quick contributor mental model

If you are new to the repo, think of it as:
1. **Collect** events (`scripts/fetch-events.mjs`)
2. **Normalize + validate** into `data/events.json`
3. **Render** events in a static webpage (`index.html` + `assets/app.js`)
4. **Refresh automatically** with GitHub Actions
5. **Publish statically** via GitHub Pages
## Related Concepts

- [README.md](README.md)
- [LEARNING_GOALS_MATRIX.md](docs/LEARNING_GOALS_MATRIX.md)
- [TESTING_AND_VALIDATION.md](docs/TESTING_AND_VALIDATION.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
