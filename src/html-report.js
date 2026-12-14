import { readFileSync } from 'node:fs';
import { calculateTokenCost } from './env.js';
import { computeFiltered, calendarDays } from './report/filter.js';

const asset = name => readFileSync(new URL('./report/' + name, import.meta.url), 'utf8');
const css = asset('report.css');
const script = asset('report.js');

const icons = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  comparison: '<path d="M4 5h16M4 12h10M4 19h5"/><path d="M20 3v4m-6 3v4m-5 3v4"/>',
  projects: '<path d="M2.5 7V5.5a2 2 0 0 1 2-2H9l2.5 3h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2Z"/>',
  models: '<path d="m12 2 10 5.5L12 13 2 7.5ZM2 12l10 5.5L22 12M2 16.5 12 22l10-5.5"/>',
  sessions: '<rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="m6.5 9 3 3-3 3M13 15h4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7.5 3v4m9-4v4M3 10h18"/>',
  filter: '<path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  cost: '<ellipse cx="9" cy="5.5" rx="6.5" ry="3"/><path d="M2.5 5.5v9c0 1.6 2.9 3 6.5 3M2.5 10c0 1.6 2.9 3 6 3M15.5 5.5V8"/><circle cx="16" cy="16" r="5.5"/>',
  duration: '<circle cx="12" cy="12" r="9.5"/><path d="M12 6v6l4 2.5"/>',
  prompts: '<path d="M8 19 3 22v-16a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3Z M7.5 8.5h9m-9 5h5"/>',
  info: '<circle cx="12" cy="12" r="9.5"/><path d="M12 11v5m0-9v.4"/>',
};

function icon(name) {
  return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
}

/**
 * Safely serialize an object for embedding inside an HTML <script> tag.
 */
function safeJsonForScript(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Generate a completely self-contained, offline-ready interactive HTML usage report.
 */
export function generateHtmlReport(report) {
  // The browser recomputes totals from daySlices when filters change.
  const clientPayload = {
    meta: report.meta,
    modelsMeta: Object.fromEntries(
      report.models.map((m) => [m.key, m.pricing]),
    ),
    sessions: report.sessions.map((s) => ({
      id: s.id,
      sessionId: s.sessionId,
      projectSlug: s.projectSlug,
      projectRoot: s.projectRoot,
      kind: s.kind,
      summary: s.summary,
      firstPrompt: s.firstPrompt,
      startTime: s.startTime,
      startMs: s.startMs,
      wallDurationMs: s.wallDurationMs,
      models: s.models,
      daySlices: s.daySlices,
    })),
  };

  const embeddedJson = safeJsonForScript(clientPayload);

  return `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <title>Gemini CLI Usage Report</title>
  <script>
    (function () {
      var t = null;
      try { t = localStorage.getItem('gcli-usage-theme'); } catch (e) {}
      if (t !== 'light' && t !== 'dark') {
        t = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
      document.documentElement.dataset.theme = t;
    })();
  </script>
  <style>${css}</style>
</head>
<body>
  <header>
    <div class="wrap top">
      <div class="brand">
        <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
          <path fill="var(--green)" d="M16 0Q18 14 32 16Q18 18 16 32Q14 18 0 16Q14 14 16 0"/>
          <path fill="var(--mint)" d="M16 0Q18 14 32 16H16L0 16Q14 14 16 0"/>
          <path fill="var(--deep)" d="M16 0V16H0Q14 14 16 0M16 32V16H32Q18 18 16 32"/>
        </svg>
        Gemini CLI
      </div>
      <nav aria-label="Ansichten">
        ${Object.entries({overview:'Übersicht', projects:'Projekte', models:'Modelle', sessions:'Sessions', comparison:'Preisvergleich'}).map(([id,label]) =>
          `<button data-view="${id}" aria-controls="${id}">${icon(id)}${label}</button>`).join('')}
      </nav>
      <div class="actions">
      <button class="icon-btn" id="themeToggle" type="button" aria-label="Darstellung wechseln" title="Hell / Dunkel">
        <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>
        <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/></svg>
      </button>
        <button id="export" class="btn" title="Aktuelle Tabelle als CSV exportieren" aria-label="Aktuelle Tabelle als CSV exportieren">${icon('download')}<span>CSV-Export</span></button>
      </div>
    </div>
  </header>
  <main class="wrap">
    <div class="heading">
      <h1 id="pageTitle">Tokenverbrauch</h1>
      <div class="controls">
        <details class="popover" id="dates">
          <summary class="btn">${icon('calendar')}<span id="range"></span>${icon('chevron')}</summary>
          <form id="dateForm" class="menu">
            <label>Von<input type="date" id="from" required></label>
            <label>Bis<input type="date" id="to" required></label>
            <div class="row"><button id="allDates" type="button" class="link-btn">Gesamter Zeitraum</button>
              <button class="btn primary">Anwenden</button></div>
          </form>
        </details>
        <details class="popover" id="filters">
          <summary class="btn">${icon('filter')}Filter<span id="filterCount" hidden></span></summary>
          <div class="menu">
            <label>Projekt<select id="projectFilter"></select></label>
            <label>Modell<select id="modelFilter"></select></label>
            <label class="check"><input type="checkbox" id="includeSubagents" checked> Subagents einbeziehen</label>
            <div class="row"><button class="link-btn" id="resetFilters">Zurücksetzen</button>
              <button class="btn primary" id="done">Fertig</button></div>
          </div>
        </details>
      </div>
    </div>
    <div class="notice" id="unpricedNotice" hidden></div>

    <section id="overview">
      <div class="dashboard">
        <section class="panel trend">
          <div class="chartHead">
            <div>
              <label class="metric">
                <select id="metric" aria-label="Kennzahl">
                  <option value="tokens">Tokens gesamt</option>
                  <option value="cost">Kosten</option>
                  <option value="activity">Sessions</option>
                  <option value="duration">Aktive Zeit</option>
                </select>${icon('chevron')}
              </label>
              <div id="amount" aria-live="polite"></div>
            </div>
            <div class="segmented" id="granularityTabs" role="group" aria-label="Gruppierung">
              <button data-gran="daily" class="active">Tag</button>
              <button data-gran="weekly">Woche</button>
              <button data-gran="monthly">Monat</button>
            </div>
          </div>
          <div id="calendarNav" hidden>
            <button id="prevPeriod" class="icon-btn" aria-label="Vorheriger Zeitraum">${icon('chevron')}</button>
            <select id="calendarPeriod" aria-label="Zeitraum im Diagramm"></select>
            <button id="nextPeriod" class="icon-btn" aria-label="Nächster Zeitraum">${icon('chevron')}</button>
          </div>
          <div id="chart"></div>
          <div id="legend"></div>
          <div class="stats">
            ${Object.entries({cost:'Geschätzte Kosten',sessions:'Sessions',prompts:'Prompts',duration:'Aktive Zeit'}).map(([id,label]) =>
              `<div><div class="label">${icon(id)}${label}</div><strong id="${id}Stat"></strong></div>`).join('')}
          </div>
        </section>

        <section class="panel cache">
          <h2>Cache-Nutzung
            <button type="button" id="info" aria-label="Wie wird die Cache-Rate berechnet?" aria-expanded="false" aria-controls="help">${icon('info')}</button>
          </h2>
          <p id="help" hidden>Die Cache-Rate gibt an, welcher Anteil aller Input-Tokens aus dem Cache stammt. Die Ersparnis bezieht sich auf den vollen Input-Preis.</p>
          <div class="gauge">
            <svg id="ring" viewBox="0 0 200 200" aria-hidden="true"></svg>
            <div><strong id="rate"></strong>Cache-Rate</div>
          </div>
          <dl>
            <div><dt><i class="swatch hit"></i>Aus dem Cache</dt><dd id="cached"></dd></div>
            <div><dt><i class="swatch"></i>Ohne Cache</dt><dd id="fresh"></dd></div>
            <div><dt>Ersparnis</dt><dd id="saved"></dd></div>
          </dl>
        </section>
      </div>
      <section class="panel breakdown">
        <div class="row"><h2 id="periodTitle"></h2><span class="dim" id="turns"></span></div>
        <div id="periodList"></div>
        <div class="table-scroll">
          <table>
            <thead><tr>
              <th id="periodHeader"></th><th>Tokens gesamt</th><th>Input ohne Cache</th>
              <th>Cache</th><th>Output</th><th>Thinking</th><th id="toolHead">Tools</th>
              <th>Sessions</th><th>Prompts</th><th>Aktive Zeit</th><th>Kosten</th>
            </tr></thead>
            <tbody id="periodBody"></tbody>
            <tfoot id="periodFoot"></tfoot>
          </table>
        </div>
      </section>
    </section>
    <section id="comparison" hidden>
      <section class="panel comparisonSummary">
        <div class="section-head">
          <div>
            <h2>Geschätzte API-Kosten</h2>
            <div class="dim" id="comparisonVolume"></div>
          </div>
          <div class="compareControls">
          <div class="segmented" role="group" aria-label="Kosten gruppieren">
            <button data-gran="daily" class="active">Tag</button>
            <button data-gran="weekly">Woche</button>
            <button data-gran="monthly">Monat</button>
          </div>
            <label class="btn">
              <select id="comparePeriod" aria-label="Kosten für Zeitraum"></select>${icon('chevron')}
            </label>
            <details class="popover" id="targets">
              <summary class="btn">${icon('models')}Modelle <span id="targetCount"></span></summary>
              <div class="menu">
                <div id="targetOptions"></div>
                <div class="row"><button id="defaults" class="link-btn">Standardauswahl</button>
                <button id="closeTargets" class="btn primary">Fertig</button></div>
              </div>
            </details>
          </div>
        </div>
        <div id="ranking" aria-live="polite"></div>
        <p class="assumptions dim">Die Schätzung verwendet dieselben Tokenmengen und Cache-Treffer für alle Modelle. Cache-Schreibkosten, Speicherung und Kontextzuschläge sind ausgenommen.</p>
      </section>
      <section class="panel comparisonTable">
        <div class="section-head">
          <h2 id="comparisonTitle"></h2>
          <span class="dim" id="currencyCode"></span>
        </div>
        <div class="table-scroll"><table id="costTable"></table></div>
      </section>
    </section>
    <section id="models" hidden>
        <div class="panel table-scroll">
          <table>
            <thead>
              <tr>
                <th>Modell</th>
                <th class="num">Turns</th>
                <th class="num">Tokens</th>
                <th class="num">Cache</th>
                <th class="num">Kosten</th>
              </tr>
            </thead>
            <tbody id="modelsBody"></tbody>
          </table>
        </div>
      </section>
    <section id="projects" hidden>
        <div class="panel table-scroll">
          <table>
            <thead>
              <tr>
                <th>Projekt</th>
                <th class="num">Sessions</th>
                <th class="num">Prompts</th>
                <th class="num">Aktive Dauer</th>
                <th class="num">Cache</th>
                <th class="num">Tokens</th>
                <th class="num">Kosten</th>
              </tr>
            </thead>
            <tbody id="projectsBody"></tbody>
          </table>
        </div>
      </section>

    <section id="sessions" class="panel" hidden>
      <div class="section-head">
        <h2>Sessions <span class="count" id="sessionsCount"></span></h2>
        <input type="search" class="search" id="sessionSearch" placeholder="Sessions durchsuchen" aria-label="Sessions durchsuchen" />
      </div>
      <div>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th class="sortable" data-sort="startMs">Start<span class="sort-ind"></span></th>
                <th class="sortable" data-sort="projectSlug">Projekt<span class="sort-ind"></span></th>
                <th>Modell</th>
                <th class="num sortable" data-sort="prompts">Prompts<span class="sort-ind"></span></th>
                <th class="num sortable" data-sort="activeDurationMs">Dauer<span class="sort-ind"></span></th>
                <th class="num sortable" data-sort="cached">Cache<span class="sort-ind"></span></th>
                <th class="num sortable" data-sort="totalTokens">Tokens<span class="sort-ind"></span></th>
                <th class="num sortable" data-sort="cost">Kosten<span class="sort-ind"></span></th>
                <th>Erster Prompt</th>
              </tr>
            </thead>
            <tbody id="sessionsBody"></tbody>
          </table>
        </div>
        <div class="table-foot" id="sessionsMore" hidden>
          <button class="link-btn" type="button" id="showAllSessions"></button>
        </div>
      </div>
    </section>

    <details class="panel" id="pricingDetails">
      <summary>Preise &amp; Berechnung <svg class="chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg></summary>
      <div class="details-body" id="pricingBody"></div>
    </details>

    <footer id="footer"></footer>
  </main>

  <div class="tooltip" id="tooltip" role="status" aria-live="polite"></div>

  <script id="report-data" type="application/json">${embeddedJson}</script>
  <script>
    (() => {
      ${computeFiltered.toString()}
      ${calendarDays.toString()}
      ${calculateTokenCost.toString()}
      ${script}
    })();
  </script>
</body>
</html>
`;
}
