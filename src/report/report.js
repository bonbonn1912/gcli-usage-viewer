const $ = id => document.getElementById(id);
const DATA = JSON.parse($('report-data').textContent);
const CURRENCY = DATA.meta.currency || { code: 'USD', symbol: '$' };
const SESSION_PAGE = 25;

const state = {
  view: 'overview',
  from: '', to: '',
  project: 'ALL',
  model: 'ALL',
  includeSubagents: true,
  granularity: 'daily',
  metric: 'tokens',
  search: '',
  sortBy: 'startMs',
  sortDir: 'desc',
  showAllSessions: false,
};

const nfInt = new Intl.NumberFormat('de-DE');
const nfPct = new Intl.NumberFormat('de-DE', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nfPct0 = new Intl.NumberFormat('de-DE', { style: 'percent', maximumFractionDigits: 0 });

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtInt(n) {
  return nfInt.format(Math.round(Number(n) || 0));
}

function fmtCost(v, rate = false) {
  const num = Number(v) || 0;
  const decimals = num > 0 && num < 0.01 ? 4 : 2;
  const formatted = num.toLocaleString('de-DE', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: rate ? 6 : decimals,
  });
  const sym = CURRENCY.symbol;
  return sym.endsWith(' ') ? esc(sym) + formatted : (sym === '€' ? formatted + ' €' : esc(sym) + formatted);
}

function fmtDuration(ms) {
  const totalSec = Math.round((Number(ms) || 0) / 1000);
  if (totalSec <= 0) return '0 s';
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return h + ' h ' + m + ' min';
  if (m > 0) return m + ' min ' + s + ' s';
  return s + ' s';
}

function fmtDateTime(iso) {
  if (!iso) return '–';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function parseDayKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function parseMonthKey(key) {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, 1) : null;
}
function fmtDayLong(key) {
  const d = parseDayKey(key);
  return d ? d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : key;
}

// Kurzes Label für Achse, ausführliches für Tabelle/Tooltip
function shortLabel(b) {
  const d = parseDayKey(b.key);
  if (!d) return b.key;
  if (state.granularity === 'weekly') return d.toLocaleDateString('de-DE', {weekday:'short'});
  if (state.granularity === 'monthly') return String(d.getDate());
  return d.toLocaleDateString('de-DE', {day:'numeric', month:'short'});
}
function longLabel(b) {
  if (state.granularity === 'daily') return fmtDayLong(b.key);
  if (state.granularity === 'weekly') return b.label || b.key;
  const d = parseMonthKey(b.key);
  return d ? d.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }) : b.key;
}

function costCell(b, key = 'cost') {
  if (b.unpricedTurns && b.turns === b.unpricedTurns) return '–';
  return fmtCost(b[key]) + (b.unpricedTurns ? '*' : '');
}

function renderStatic() {
  $('footer').innerHTML =
    '<span>Quelle <code>' + esc(DATA.meta.geminiRoot) + '</code></span>' +
    '<span>Erstellt ' + esc(fmtDateTime(DATA.meta.generatedAt)) + '</span>' +
    '<span>' + fmtInt(DATA.meta.scannedFiles) + ' Dateien gelesen</span>' +
    (DATA.meta.skippedEmptySessions > 0 ? '<span>' + fmtInt(DATA.meta.skippedEmptySessions) + ' leere Sessions ausgeblendet</span>' : '') +
    '<span>Aktive Dauer ohne Pausen über ' + fmtInt(DATA.meta.idleThresholdMinutes) + ' Min.</span>';

  const unpriced = DATA.meta.unpricedModels || [];
  if (unpriced.length > 0) {
    const notice = $('unpricedNotice');
    notice.hidden = false;
    notice.innerHTML =
      '<span><strong>Preise fehlen</strong> für ' + unpriced.map((m) => '<code>' + esc(m.model) + '</code>').join(', ') + '. Beträge mit * enthalten nur Turns mit Preis.</span>' +
      '<button class="link-btn" type="button" id="showPricing">Vorlage für .env anzeigen</button>';
    $('showPricing').addEventListener('click', () => {
      const d = $('pricingDetails');
      d.open = true;
      d.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  const projects = Array.from(new Set(DATA.sessions.map((s) => s.projectSlug))).sort();
  const models = Array.from(new Set(DATA.sessions.flatMap((s) => s.models))).sort();
  $('projectFilter').innerHTML =
    '<option value="ALL">Alle Projekte</option>' +
    projects.map((p) => '<option value="' + esc(p) + '">' + esc(p) + '</option>').join('');
  $('modelFilter').innerHTML =
    '<option value="ALL">Alle Modelle</option>' +
    models.map((m) => '<option value="' + esc(m) + '">' + esc(m) + '</option>').join('');

  renderPricing();
}

function renderPricing() {
  const rules = DATA.meta.configuredPriceRules || [];
  const unpriced = DATA.meta.unpricedModels || [];
  let html = '';

  if (rules.length > 0) {
    html += '<p>Preise pro 1 Mio. Tokens in ' + esc(CURRENCY.code) + ', geladen aus <code>.env</code>.</p>';
    html += '<div class="panel table-scroll"><table><thead><tr><th>Variable</th><th class="num">Input</th><th class="num">Cached</th><th class="num">Output</th><th class="num">Thoughts</th></tr></thead><tbody>';
    for (const r of rules) {
      html += '<tr><td>' + (r.label !== r.key ? esc(r.label) + '<br>' : '') + '<code>PRICE_' + esc(r.key) + '_*</code></td>' +
        '<td class="num">' + fmtCost(r.input, true) + '</td>' +
        '<td class="num">' + fmtCost(r.cached, true) + '</td>' +
        '<td class="num">' + fmtCost(r.output, true) + '</td>' +
        '<td class="num">' + fmtCost(r.thoughts, true) + '</td></tr>';
    }
    html += '</tbody></table></div>';
  } else {
    html += '<p>In <code>.env</code> sind keine <code>PRICE_*</code>-Variablen gesetzt. Kosten werden deshalb nicht berechnet.</p>';
  }

  const modelRows = Object.entries(DATA.modelsMeta || {});
  if (modelRows.length > 0) {
    html += '<p>Zuordnung der Modelle aus den Logs:</p>';
    html += '<div class="panel table-scroll"><table><thead><tr><th>Modell</th><th>Regel</th><th class="num">Input</th><th class="num">Cached</th><th class="num">Output</th></tr></thead><tbody>';
    for (const [name, pm] of modelRows) {
      const ok = pm && pm.configured && pm.rates;
      const match = !ok ? '<span class="dim">kein Preis</span>' : (pm.matchType === 'prefix' ? 'Präfix' : pm.matchType === 'default' ? 'Standard' : 'Exakt');
      html += '<tr><td><code>' + esc(name) + '</code></td><td>' + match + '</td>' +
        '<td class="num">' + (ok ? fmtCost(pm.rates.input, true) : '–') + '</td>' +
        '<td class="num">' + (ok ? fmtCost(pm.rates.cached, true) : '–') + '</td>' +
        '<td class="num">' + (ok ? fmtCost(pm.rates.output, true) : '–') + '</td></tr>';
    }
    html += '</tbody></table></div>';
  }

  if (unpriced.length > 0) {
    const snippet = unpriced.map((u) =>
      '# ' + u.model + '\n' +
      u.envPrefix + '_INPUT=0.00\n' +
      u.envPrefix + '_CACHED=0.00\n' +
      u.envPrefix + '_OUTPUT=0.00'
    ).join('\n\n');
    html += '<p>Vorlage für fehlende Modelle, in <code>.env</code> einfügen und Werte ergänzen:</p><pre>' + esc(snippet) + '</pre>';
  }

  html += '<p class="dim">Input-Kosten = (input − cached) × INPUT + cached × CACHED. Thoughts werden zum OUTPUT-Preis berechnet, solange kein eigener <code>_THOUGHTS</code>-Preis gesetzt ist. Die Cache-Ersparnis ist die Differenz zu den Kosten ohne Cache.</p>';
  $('pricingBody').innerHTML = html;
}

const metrics = {
  tokens: { keys: ['totalTokens', 'cached'], labels: ['Tokens gesamt', 'Davon im Cache'], format: fmtInt },
  cost: { keys: ['cost', 'cacheSavings'], labels: ['Kosten', 'Ersparnis'], format: fmtCost },
  activity: { keys: ['sessions', 'prompts'], labels: ['Sessions', 'Prompts'], format: fmtInt },
  duration: { keys: ['activeDurationMs'], labels: ['Aktive Zeit'], format: fmtDuration },
};

function renderSummary(t) {
  const metric = metrics[state.metric];
  $('amount').innerHTML = state.metric === 'cost' ? costCell(t) : metric.format(t[metric.keys[0]]);
  $('sessionsStat').textContent = fmtInt(t.sessions);
  $('promptsStat').textContent = fmtInt(t.prompts);
  $('durationStat').textContent = fmtDuration(t.activeDurationMs);
  $('costStat').innerHTML = costCell(t);
  $('rate').textContent = t.input ? nfPct.format(t.cacheHitRate) : '–';
  $('cached').textContent = fmtInt(t.cached);
  $('fresh').textContent = fmtInt(t.uncachedInput);
  $('saved').innerHTML = costCell(t, 'cacheSavings');

  // One mark per percentage point of input. The number retains the exact rounding.
  const active = Math.round(t.cacheHitRate * 100);
  $('ring').innerHTML = Array.from({length: 100}, (_, i) =>
    `<path d="M100 3V24" transform="rotate(${i * 3.6} 100 100)" stroke="${i < active ? 'var(--green)' : 'var(--track)'}" stroke-linecap="round" stroke-width="3.1"/>`
  ).join('');
}

function tooltipHtml(b) {
  const title = parseDayKey(b.key) ? fmtDayLong(b.key) : longLabel(b);
  if (b.empty) return `<div class="tt-title">${esc(title)}</div>${b.excluded ? 'Außerhalb des Datumsfilters' : 'Keine Nutzung protokolliert'}`;
  const row = (label, value) => `<div class="tt-row"><span>${label}</span><span>${value}</span></div>`;
  return `<div class="tt-title">${esc(title)}</div>` +
    row('Tokens gesamt', '<strong>' + fmtInt(b.totalTokens) + '</strong>') +
    row('Input ohne Cache', fmtInt(b.uncachedInput)) +
    row('Cache (' + nfPct.format(b.cacheHitRate) + ')', fmtInt(b.cached)) +
    row('Output', fmtInt(b.output)) + row('Thinking', fmtInt(b.thoughts)) +
    (b.tool ? row('Tools', fmtInt(b.tool)) : '') +
    '<div class="tt-sep"></div>' +
    row('Kosten', costCell(b)) + row('Ersparnis', costCell(b, 'cacheSavings')) +
    row('Sessions · Prompts', fmtInt(b.sessions) + ' · ' + fmtInt(b.prompts)) +
    row('API-Turns', fmtInt(b.turns)) + row('Aktive Zeit', fmtDuration(b.activeDurationMs));
}

// Monotone cubic interpolation keeps local extrema at observed values.
function curve(points) {
  const slope = points.map(([x, y], i) => i ? (y - points[i-1][1]) / (x - points[i-1][0]) : 0);
  const tangent = slope.map((s, i) => {
    if (!i) return slope[1];
    if (i === slope.length - 1) return s;
    const next = slope[i+1];
    return s * next > 0 ? 2 * s * next / (s + next) : 0;
  });
  let path = 'M' + points[0];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i-1], [x, y] = points[i];
    const d = (x - x0) / 3;
    path += `C${x0+d},${y0 + tangent[i-1]*d} ${x-d},${y - tangent[i]*d} ${x},${y}`;
  }
  return path;
}

function scale(max) {
  const duration = state.metric === 'duration';
  const unit = duration ? (max >= 3600000 ? 3600000 : max >= 60000 ? 60000 : 1000) : 1;
  const raw = (max || unit) / unit / 4;
  const order = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * order >= raw) * order;
  if (state.metric === 'activity' || state.metric === 'tokens') step = Math.ceil(step);
  const label = i => {
    const value = step * i;
    if (!value) return '0';
    if (state.metric === 'cost') return fmtCost(value);
    const suffix = duration ? (unit === 3600000 ? ' h' : unit === 60000 ? ' min' : ' s')
      : value >= 1e9 ? ' Mrd.' : value >= 1e6 ? ' Mio.' : value >= 1000 ? ' Tsd.' : '';
    const n = duration ? value : value >= 1e9 ? value / 1e9 : value >= 1e6 ? value / 1e6 : value >= 1e3 ? value / 1e3 : value;
    return n.toLocaleString('de-DE', {maximumFractionDigits: 3}) + suffix;
  };
  return { limit: 4 * step * unit, label };
}

let chartDays = [];
let chartTotals;
let selectedPeriod = '';
let comparisonPeriod = '';

function periodLabel(b) {
  if (state.granularity !== 'weekly' || b.key === 'unknown') return longLabel(b);
  return b.label.replace(/(KW \d+) \/ \d{4} \((.*)\)/, '$1 · $2');
}

function renderOverview() {
  const periods = agg.periods.filter(b => b.key !== 'unknown');
  const calendar = state.granularity !== 'daily' && periods.length > 0;
  $('calendarNav').hidden = !calendar;
  if (calendar) {
    const current = periods.find(b => b.key === selectedPeriod) || periods.at(-1);
    selectedPeriod = current.key;
    comparisonPeriod = current.key;
    $('calendarPeriod').replaceChildren(...periods.map(b => new Option(periodLabel(b), b.key)));
    $('calendarPeriod').value = selectedPeriod;
    $('prevPeriod').disabled = current === periods[0];
    $('nextPeriod').disabled = current === periods.at(-1);
    chartDays = calendarDays(current.key, agg.daily, state.from, state.to);
    chartTotals = current;
  } else {
    comparisonPeriod = '';
    chartDays = agg.periods;
    chartTotals = agg.totals;
  }
  renderSummary(chartTotals);
  renderChart();
}

$('calendarPeriod').onchange = e => {
  selectedPeriod = e.target.value;
  renderOverview();
};
function stepPeriod(delta) {
  const select = $('calendarPeriod');
  selectedPeriod = select.options[select.selectedIndex + delta].value;
  renderOverview();
}
$('prevPeriod').onclick = () => stepPeriod(-1);
$('nextPeriod').onclick = () => stepPeriod(1);

function renderChart() {
  const buckets = chartDays;
  const monthly = state.granularity === 'monthly';
  const chart = $('chart'), tip = $('tooltip');
  tip.classList.remove('visible');
  if (chart.clientWidth === 0) return;
  const {keys} = metrics[state.metric];
  const labels = monthly && state.metric === 'tokens'
    ? ['Übrige Tokens', 'Cache-Tokens'] : metrics[state.metric].labels;
  $('legend').classList.toggle('bars', monthly);
  $('legend').innerHTML = labels.map(label => `<span><i></i>${label}</span>`).join('');
  const unpriced = state.metric === 'cost' && chartTotals.unpricedTurns && chartTotals.unpricedTurns === chartTotals.turns;
  if (!buckets.length || unpriced) {
    chart.innerHTML = '<div class="empty">' + (unpriced ? 'Für diese Auswahl fehlen Modellpreise.' :
      DATA.sessions.length ? 'Keine Daten für diese Auswahl.' : 'Keine Nutzungsdaten in den Logs gefunden.') + '</div>';
    $('legend').innerHTML = '';
    return;
  }
  if (buckets.length === 1) {
    // A lone point has no trend. Show which projects account for this period.
    const {format} = metrics[state.metric];
    const key = keys[0];
    const rows = [...agg.projects].sort((a,b) => b[key] - a[key]);
    const visible = rows.slice(0, 3);
    if (rows.length > 3) {
      const rest = rows.slice(3);
      const sum = field => rest.reduce((total, b) => total + b[field], 0);
      visible.push({key: 'Weitere Projekte', [key]: sum(key), turns: sum('turns'), unpricedTurns: sum('unpricedTurns')});
    }
    $('legend').innerHTML = '';
    chart.innerHTML = `<div class="single"><strong>${esc(longLabel(buckets[0]))}</strong>` +
      visible.map(b => {
        const share = agg.totals[key] ? 100 * b[key] / agg.totals[key] : 0;
        return `<div><div class="row"><span>${esc(b.key)}</span>${key === 'cost' ? costCell(b) : format(b[key])}</div>
          <div class="meter"><span style="width:${share}%"></span></div></div>`;
      }).join('') + '</div>';
    return;
  }
  const width = chart.clientWidth, height = chart.clientHeight;
  const max = buckets.reduce((n, b) => Math.max(n, ...keys.map(k => b[k])), 0);
  const {limit, label} = scale(max);
  const left = Math.max(32, label(4).length * 7 + 12), right = width - 24;
  const top = 10, bottom = height - 32;
  const last = buckets.length - 1;
  const slot = (right - left) / buckets.length;
  const x = i => monthly ? left + (i + 0.5) * slot : left + i / last * (right - left);
  const y = n => bottom - n / limit * (bottom - top);
  let svg = `<defs><linearGradient id="wash" x1="0" x2="0" y1="0" y2="1">
    <stop stop-color="var(--green)" stop-opacity=".24"/>
    <stop offset="1" stop-color="var(--green)" stop-opacity=".025"/>
    </linearGradient></defs>`;
  for (let i = 0; i <= 4; i++) {
    const lineY = y(limit * i / 4);
    svg += `<text x="0" y="${lineY+4}">${label(i)}</text>
      <path d="M${left} ${lineY}H${right}" stroke="var(--border)" stroke-dasharray="${i ? '3 4' : 'none'}"/>`;
  }
  const spacing = state.granularity === 'weekly' ? 26 : 68;
  const ticks = Math.min(last, Math.max(1, Math.floor((right-left) / spacing)));
  const indices = monthly
    ? buckets.map((_,i) => i).filter(i => slot >= 20 || i === 0 || (i+1) % (slot >= 12 ? 2 : 5) === 0)
    : Array.from({length: ticks+1}, (_,j) => Math.round(j * last / ticks));
  for (const i of indices) {
    svg += `<text x="${x(i)}" y="${height-5}" text-anchor="middle">${esc(shortLabel(buckets[i]))}</text>`;
  }

  const colors = ['var(--green)', 'var(--comparison)'];
  const points = keys.map(k => buckets.map((b,i) => [x(i), y(b[k])]));
  if (monthly) {
    // Cached tokens are a subset of the total. Independent measures use side-by-side bars.
    const inset = state.metric === 'tokens';
    const bar = Math.max(2, slot * 0.72);
    const w = inset ? bar : bar / keys.length;
    buckets.forEach((b, i) => {
      svg += `<g data-day="${esc(b.key)}">`;
      if (b.excluded) {
        svg += `<rect x="${x(i)-slot/2}" y="${top}" width="${slot}" height="${bottom-top}" fill="var(--subtle)" opacity=".55"/>`;
      } else if (b.empty || !keys.some(k => b[k])) {
        svg += `<rect x="${x(i)-bar/2}" y="${bottom-2}" width="${bar}" height="2" fill="var(--track)"/>`;
      } else {
        keys.forEach((key, k) => {
          if (!b[key]) return;
          const h = Math.max(1, bottom - y(b[key]));
          const bx = x(i) - bar/2 + (inset ? 0 : k*w);
          svg += `<rect x="${bx}" y="${bottom-h}" width="${w}" height="${h}" rx="${Math.min(2,w/4)}" fill="${colors[k]}"/>`;
        });
      }
      svg += '</g>';
    });
  } else {
    const visible = points.map(series => series.filter((_, i) => !buckets[i].excluded));
    if (visible[0].length > 1) {
      svg += `<path d="${curve(visible[0])}V${bottom}H${visible[0][0][0]}Z" fill="url(#wash)"/>`;
    }
    for (let k = keys.length - 1; k >= 0; k--) {
      if (visible[k].length > 1) svg += `<path fill="none" stroke="${colors[k]}" stroke-width="${k ? 2 : 2.8}"
          stroke-linecap="round" stroke-dasharray="${k ? '5 5' : 'none'}" d="${curve(visible[k])}"/>`;
      if (last < 15 && !k) {
        for (const [cx, cy] of visible[k]) {
          svg += `<circle cx="${cx}" cy="${cy}" r="4" fill="${colors[k]}" stroke="var(--panel)" stroke-width="2"/>`;
        }
      }
    }
  }
  chart.innerHTML = `<svg role="img" tabindex="0" aria-label="${labels.join(', ')}. Mit Pfeiltasten durch die Zeiträume navigieren.">
    ${svg}<g id="cursor"></g></svg>`;

  const plot = chart.firstElementChild;
  let index = last;
  while (index && buckets[index].empty) index--;
  function show(i) {
    index = i;
    $('cursor').innerHTML = monthly
      ? `<rect x="${x(i)-slot/2}" y="${top}" width="${slot}" height="${bottom-top}" fill="var(--green)" opacity=".12"/>`
      : `<path stroke="var(--muted)" stroke-dasharray="3 4" d="M${x(i)} ${top}V${bottom}"/>` +
      points.map((series,k) => `<circle cx="${x(i)}" cy="${series[i][1]}" r="5" fill="${colors[k]}" stroke="var(--panel)" stroke-width="2"/>`).join('');
    tip.innerHTML = tooltipHtml(buckets[i]);
    tip.classList.add('visible');
    const rect = plot.getBoundingClientRect();
    const cx = rect.left + x(i);
    const tx = cx + tip.offsetWidth + 24 > innerWidth ? cx - tip.offsetWidth - 16 : cx + 16;
    tip.style.left = Math.max(6, tx) + 'px';
    tip.style.top = Math.max(6, Math.min(innerHeight - tip.offsetHeight - 8, rect.top - 24)) + 'px';
  }
  function hide() {
    plot.lastElementChild.replaceChildren();
    tip.classList.remove('visible');
  }
  plot.onpointermove = plot.onpointerdown = e => {
    const pct = (e.clientX - plot.getBoundingClientRect().left - left) / (right - left);
    show(Math.max(0, Math.min(last, monthly ? Math.floor(pct * buckets.length) : Math.round(pct * last))));
  };
  plot.onpointerleave = e => { if (e.pointerType !== 'touch') hide(); };
  plot.onfocus = () => show(index);
  plot.onblur = hide;
  plot.onkeydown = e => {
    if (e.key === 'Escape') hide();
    if (e.key === 'ArrowLeft') show(Math.max(0,index-1));
    if (e.key === 'ArrowRight') show(Math.min(last,index+1));
  };
}

function renderPeriodTable(buckets, totals) {
  const [name, title] = {
    daily: ['Tag','Tagesübersicht'], weekly: ['Woche','Wochenübersicht'], monthly: ['Monat','Monatsübersicht'],
  }[state.granularity];
  $('periodTitle').textContent = title;
  $('turns').textContent = fmtInt(totals.turns) + ' API-Turns';
  $('periodHeader').textContent = name;
  $('toolHead').hidden = !totals.tool;
  function row(b, label) {
    return `<tr><td>${esc(label)}</td>
      <td class="strong">${fmtInt(b.totalTokens)}</td>
      <td>${fmtInt(b.uncachedInput)}</td><td>${fmtInt(b.cached)}</td>
      <td>${fmtInt(b.output)}</td><td>${fmtInt(b.thoughts)}</td>
      ${totals.tool ? '<td>' + fmtInt(b.tool) + '</td>' : ''}
      <td>${fmtInt(b.sessions)}</td><td>${fmtInt(b.prompts)}</td>
      <td>${fmtDuration(b.activeDurationMs)}</td><td>${costCell(b)}</td></tr>`;
  }
  $('periodList').innerHTML = [...buckets].reverse().map(b => `
    <details><summary><span>${esc(longLabel(b))}</span><strong>${fmtInt(b.totalTokens)}</strong></summary>
      ${tooltipHtml(b)}</details>`).join('') || '<div class="empty">Keine Einträge</div>';
  $('periodBody').innerHTML = buckets.length ? [...buckets].reverse().map(b => row(b, longLabel(b))).join('')
    : '<tr><td colspan="11" class="empty">Keine Einträge</td></tr>';
  $('periodFoot').innerHTML = buckets.length > 1 ? row(totals, 'Gesamt') : '';
}

function renderModelsAndProjects(agg) {
  const maxM = Math.max(1, ...agg.models.map((m) => m.totalTokens));
  $('modelsBody').innerHTML = agg.models.length ? agg.models.map((m) => {
    const pm = DATA.modelsMeta[m.key];
    const priced = pm && pm.configured;
    return '<tr>' +
      '<td><code>' + esc(m.key) + '</code></td>' +
      '<td class="num">' + fmtInt(m.turns) + '</td>' +
      '<td class="num">' + fmtInt(m.totalTokens) + '<span class="meter"><span style="width:' + Math.round((m.totalTokens / maxM) * 100) + '%"></span></span></td>' +
      '<td class="num">' + nfPct0.format(m.cacheHitRate) + '</td>' +
      '<td class="num strong">' + (priced ? fmtCost(m.cost) : '<span class="dim" title="Kein Preis in .env">–</span>') + '</td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="5" class="empty">Keine Modelle</td></tr>';

  const maxP = Math.max(1, ...agg.projects.map((p) => p.totalTokens));
  $('projectsBody').innerHTML = agg.projects.length ? agg.projects.map((p) =>
    '<tr>' +
      '<td title="' + esc(p.projectRoot || p.key) + '">' + esc(p.key) +
        (p.projectRoot ? '<div class="sub-line">' + esc(p.projectRoot) + '</div>' : '') + '</td>' +
      '<td class="num">' + fmtInt(p.sessions) + '</td>' +
      '<td class="num">' + fmtInt(p.prompts) + '</td>' +
      '<td class="num">' + fmtDuration(p.activeDurationMs) + '</td>' +
      '<td class="num">' + nfPct0.format(p.cacheHitRate) + '</td>' +
      '<td class="num">' + fmtInt(p.totalTokens) + '<span class="meter"><span style="width:' + Math.round((p.totalTokens / maxP) * 100) + '%"></span></span></td>' +
      '<td class="num strong">' + costCell(p) + '</td>' +
    '</tr>'
  ).join('') : '<tr><td colspan="7" class="empty">Keine Projekte</td></tr>';
}

function sortedSessions(sessions) {
  const q = state.search.trim().toLowerCase();
  let list = sessions;
  if (q) {
    list = sessions.filter((s) =>
      s.projectSlug.toLowerCase().includes(q) ||
      (s.projectRoot && s.projectRoot.toLowerCase().includes(q)) ||
      s.sessionId.toLowerCase().includes(q) ||
      s.models.some((m) => m.toLowerCase().includes(q)) ||
      (s.firstPrompt && s.firstPrompt.toLowerCase().includes(q))
    );
  }

  const dir = state.sortDir === 'asc' ? 1 : -1;
  list = [...list].sort((a, b) => {
    const k = state.sortBy;
    if (k === 'projectSlug') return a.projectSlug.localeCompare(b.projectSlug) * dir;
    if (k === 'cached') {
      const ra = a.input > 0 ? a.cached / a.input : 0;
      const rb = b.input > 0 ? b.cached / b.input : 0;
      return (ra - rb) * dir;
    }
    return ((Number(a[k]) || 0) - (Number(b[k]) || 0)) * dir;
  });

  return list;
}

function renderSessions(sessions) {
  const list = sortedSessions(sessions);
  document.querySelectorAll('th.sortable').forEach((th) => {
    const on = th.dataset.sort === state.sortBy;
    th.classList.toggle('sorted', on);
    th.querySelector('.sort-ind').textContent = on ? (state.sortDir === 'asc' ? '↑' : '↓') : '';
    th.setAttribute('aria-sort', on ? (state.sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
  });

  $('sessionsCount').textContent = fmtInt(list.length);
  $('export').disabled = !list.length;

  const body = $('sessionsBody');
  const more = $('sessionsMore');
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="9" class="empty">Keine Sessions gefunden.</td></tr>';
    more.hidden = true;
    return;
  }

  const visible = state.showAllSessions ? list : list.slice(0, SESSION_PAGE);
  body.innerHTML = visible.map((s) => {
    const cacheRate = s.input > 0 ? s.cached / s.input : 0;
    const prompt = s.firstPrompt || s.summary || '';
    return '<tr>' +
      '<td>' + esc(fmtDateTime(s.startTime)) + '</td>' +
      '<td title="' + esc(s.projectRoot || s.projectSlug) + '">' + esc(s.projectSlug) + (s.kind === 'subagent' ? '<span class="tag">Subagent</span>' : '') + '</td>' +
      '<td class="muted" title="' + esc(s.models.join(', ')) + '">' + s.models.map((m) => esc(m)).join(', ') + '</td>' +
      '<td class="num">' + fmtInt(s.prompts) + '</td>' +
      '<td class="num" title="Gesamtdauer: ' + esc(fmtDuration(s.wallDurationMs)) + '">' + fmtDuration(s.activeDurationMs) + '</td>' +
      '<td class="num">' + nfPct0.format(cacheRate) + '</td>' +
      '<td class="num strong">' + fmtInt(s.totalTokens) + '</td>' +
      '<td class="num">' + costCell(s) + '</td>' +
      '<td class="prompt-cell" title="' + esc(prompt) + '">' + (prompt ? esc(prompt) : '<span class="dim">–</span>') + '</td>' +
    '</tr>';
  }).join('');

  if (list.length > SESSION_PAGE) {
    more.hidden = false;
    $('showAllSessions').textContent = state.showAllSessions
      ? 'Weniger anzeigen'
      : 'Alle ' + fmtInt(list.length) + ' Sessions anzeigen';
  } else {
    more.hidden = true;
  }
}

// Theme: folgt dem System, bis manuell umgeschaltet wird
$('themeToggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('gcli-usage-theme', next); } catch (e) {}
});
if (window.matchMedia) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onSystem = (e) => {
    let stored = null;
    try { stored = localStorage.getItem('gcli-usage-theme'); } catch (err) {}
    if (stored !== 'light' && stored !== 'dark') document.documentElement.dataset.theme = e.matches ? 'dark' : 'light';
  };
  if (mq.addEventListener) mq.addEventListener('change', onSystem);
}

const tariffs = (DATA.meta.configuredPriceRules || []).filter(rate => rate.comparable);
const hasDefaults = tariffs.some(rate => rate.compare);
const defaultTargets = tariffs.filter(rate => !hasDefaults || rate.compare);
let targets = [...defaultTargets];

function tariffLabel(rate) {
  return rate.label !== rate.key ? rate.label : rate.key.replaceAll('_', ' ');
}

function setupTargets() {
  $('targetOptions').innerHTML = tariffs.map((rate, i) =>
    `<label class="check"><input type="checkbox" value="${i}" ${targets.includes(rate) ? 'checked' : ''}>
      ${esc(tariffLabel(rate))}</label>`).join('');
  $('targets').hidden = !tariffs.length;
}
$('targetOptions').onchange = () => {
  targets = Array.from($('targetOptions').querySelectorAll('input:checked'), el => tariffs[el.value]);
  renderComparison();
};
$('defaults').onclick = () => {
  targets = [...defaultTargets];
  setupTargets();
  renderComparison();
};
$('closeTargets').onclick = () => { $('targets').open = false; };
$('comparePeriod').onchange = e => {
  comparisonPeriod = e.target.value;
  if (state.granularity !== 'daily') selectedPeriod = comparisonPeriod;
  renderComparison();
};

function referenceCost(bucket) {
  return bucket.unpricedTurns ? null : bucket.cost;
}

function renderComparison() {
  const periods = [...agg.periods].reverse();
  const selected = periods.find(b => b.key === comparisonPeriod) || agg.totals;
  const [period, title] = {
    daily: ['Tag', 'Kosten pro Tag'], weekly: ['Woche', 'Kosten pro Woche'], monthly: ['Monat', 'Kosten pro Monat'],
  }[state.granularity];
  $('comparisonTitle').textContent = title;
  $('currencyCode').textContent = 'Beträge in ' + CURRENCY.code;
  $('comparePeriod').replaceChildren(new Option('Gesamt', ''),
    ...periods.map(b => new Option(periodLabel(b), b.key)));
  comparisonPeriod = selected === agg.totals ? '' : selected.key;
  $('comparePeriod').value = comparisonPeriod;
  $('targetCount').textContent = targets.length;
  $('comparisonVolume').textContent = fmtInt(selected.totalTokens) + ' Tokens · ' + fmtInt(selected.turns) + ' API-Turns';
  const empty = !periods.length ? 'Keine Nutzung für diese Auswahl.'
    : !tariffs.length ? 'Hinterlege Input- und Output-Preise in der .env und erstelle den Report erneut.'
    : !targets.length ? 'Wähle mindestens ein Vergleichsmodell aus.' : '';
  $('export').disabled = Boolean(empty);
  if (empty) {
    $('ranking').innerHTML = '<div class="empty">' + empty + '</div>';
    $('costTable').innerHTML = '';
    return;
  }

  const base = referenceCost(selected);
  const ranked = targets.map(rate => ({
    label: tariffLabel(rate), price: calculateTokenCost(selected, rate).totalCost,
  })).sort((a,b) => a.price - b.price);
  const max = Math.max(base || 0, ...ranked.map(r => r.price));
  function line(label, price, reference = false) {
    const delta = price - base;
    let difference = '–';
    if (reference) difference = base === null ? 'Preise fehlen' : 'Referenz';
    else if (base !== null) {
      difference = Math.abs(delta) < 1e-8 ? '±' + fmtCost(0)
        : (delta > 0 ? '+' : '−') + fmtCost(Math.abs(delta));
    }
    const width = max && price !== null ? price / max * 100 : 0;
    return `<div class="priceRow${reference ? ' reference' : ''}">
      <span>${esc(label)}</span><div class="priceTrack"><i style="width:${width}%"></i></div>
      <strong>${price === null ? '–' : fmtCost(price)}</strong>
      <span class="${!reference && base !== null && delta < -1e-8 ? 'saving' : 'dim'}">${difference}</span>
    </div>`;
  }
  $('ranking').innerHTML = line('Verwendete Modelle', base, true) +
    ranked.map(r => line(r.label, r.price)).join('');

  const head = `<thead><tr><th>${period}</th><th>Tokens</th><th>Referenz</th>` +
    targets.map(r => `<th>${esc(tariffLabel(r))}</th>`).join('') + '</tr></thead>';
  function row(b) {
    const total = b === agg.totals;
    const label = total ? 'Gesamt' : longLabel(b);
    return `<tr class="${b === selected ? 'chosen' : ''}">
      <td><button class="link-btn" data-period="${total ? '' : esc(b.key)}">${esc(label)}</button></td>
      <td>${fmtInt(b.totalTokens)}</td><td>${referenceCost(b) === null ? '–' : fmtCost(b.cost)}</td>` +
      targets.map(r => `<td>${fmtCost(calculateTokenCost(b,r).totalCost)}</td>`).join('') + '</tr>';
  }
  $('costTable').innerHTML = head + '<tbody>' + periods.map(row).join('') +
    '</tbody><tfoot>' + row(agg.totals) + '</tfoot>';
}

$('costTable').onclick = e => {
  const button = e.target.closest('[data-period]');
  if (!button) return;
  comparisonPeriod = button.dataset.period;
  if (state.granularity !== 'daily') selectedPeriod = comparisonPeriod;
  renderComparison();
  $('comparePeriod').focus({preventScroll:true});
  $('ranking').parentElement.scrollIntoView({block:'nearest'});
};

function comparisonRows() {
  return [...agg.periods].reverse().map(b => {
    const row = {Zeitraum:b.key, Tokens:b.totalTokens, Währung:CURRENCY.code,
      Referenz:referenceCost(b) === null ? '' : Number(b.cost.toFixed(8))};
    for (const rate of targets) {
      row[rate.key] = Number(calculateTokenCost(b,rate).totalCost.toFixed(8));
    }
    return row;
  });
}

let agg;
const range = DATA.meta.dateRange;
if (!range.from) $('dates').hidden = true;
const rangeFormat = new Intl.DateTimeFormat('de-DE', {day:'numeric', month:'short', year:'numeric'});

function renderAll() {
  agg = computeFiltered(DATA.sessions, state);
  const from = state.from || range.from, to = state.to || range.to;
  if (from && to) {
    $('range').textContent = rangeFormat.formatRange(parseDayKey(from),parseDayKey(to));
  }
  $('filterCount').textContent = [state.project !== 'ALL', state.model !== 'ALL', !state.includeSubagents].filter(Boolean).length;
  $('filterCount').hidden = $('filterCount').textContent === '0';
  $('resetFilters').disabled = $('filterCount').hidden;
  $('export').disabled = !agg.sessions.length;
  $('tooltip').classList.remove('visible');
  if (state.view === 'overview') {
    renderOverview();
    renderPeriodTable(agg.periods, agg.totals);
  } else if (state.view === 'comparison') {
    renderComparison();
  } else if (state.view === 'sessions') {
    renderSessions(agg.sessions);
  } else {
    renderModelsAndProjects(agg);
  }
}

function navigate() {
  const views = {overview:'Tokenverbrauch', projects:'Projekte', models:'Modelle', sessions:'Sessions', comparison:'Preisvergleich'};
  const key = location.hash.slice(2);
  state.view = Object.hasOwn(views,key) ? key : 'overview';
  $('pageTitle').textContent = views[state.view];
  document.querySelectorAll('nav button').forEach(button => {
    const current = button.dataset.view === state.view;
    $(button.dataset.view).hidden = !current;
    if (current) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  renderAll();
}

document.querySelectorAll('nav button').forEach(button => {
  button.onclick = () => { location.hash = '/' + button.dataset.view; };
});
window.addEventListener('hashchange', navigate);
$('metric').onchange = e => {
  state.metric = e.target.value;
  renderSummary(chartTotals);
  renderChart();
};
const tabs = document.querySelectorAll('[data-gran]');
tabs.forEach(button => {
  button.setAttribute('aria-pressed', button.classList.contains('active'));
  button.onclick = () => {
    if (state.granularity === button.dataset.gran) return;
    state.granularity = button.dataset.gran;
    comparisonPeriod = '';
    tabs.forEach(b => {
      const active = b.dataset.gran === state.granularity;
      b.setAttribute('aria-pressed', active);
      b.classList.toggle('active', active);
    });
    renderAll();
  };
});

function dismiss(except) {
  document.querySelectorAll('.popover[open]').forEach(p => {
    if (!p.contains(except)) p.open = false;
  });
  if (!$('info').contains(except)) {
    $('help').hidden = true;
    $('info').setAttribute('aria-expanded','false');
  }
  if (!$('chart').contains(except)) {
    $('cursor')?.replaceChildren();
    $('tooltip').classList.remove('visible');
  }
}
document.addEventListener('click', e => dismiss(e.target));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    document.querySelector('.popover[open] summary')?.focus();
    dismiss(null);
  }
});
$('info').onclick = () => {
  $('help').hidden = !$('help').hidden;
  $('info').setAttribute('aria-expanded', !$('help').hidden);
};
$('done').onclick = () => { $('filters').open = false; };
$('projectFilter').onchange = e => { state.project = e.target.value; renderAll(); };
$('modelFilter').onchange = e => { state.model = e.target.value; renderAll(); };
$('includeSubagents').onchange = e => { state.includeSubagents = e.target.checked; renderAll(); };
$('resetFilters').onclick = () => {
  state.project = $('projectFilter').value = 'ALL';
  state.model = $('modelFilter').value = 'ALL';
  state.includeSubagents = $('includeSubagents').checked = true;
  renderAll();
};

for (const input of [$('from'),$('to')]) {
  input.min = range.from || '';
  input.max = range.to || '';
  input.oninput = () => $('to').setCustomValidity('');
}
$('dates').querySelector('summary').onclick = () => {
  $('from').value = state.from || range.from || '';
  $('to').value = state.to || range.to || '';
  $('to').setCustomValidity('');
};
$('dateForm').onsubmit = e => {
  e.preventDefault();
  if ($('from').value > $('to').value) {
    $('to').setCustomValidity('Das Enddatum muss am oder nach dem Startdatum liegen.');
    $('to').reportValidity();
    return;
  }
  state.from = $('from').value;
  state.to = $('to').value;
  $('dates').open = false;
  renderAll();
};
$('allDates').onclick = () => {
  state.from = state.to = '';
  $('dates').open = false;
  renderAll();
};

$('sessionSearch').oninput = e => {
  state.search = e.target.value;
  renderSessions(agg.sessions);
};
$('showAllSessions').onclick = () => {
  state.showAllSessions = !state.showAllSessions;
  renderSessions(agg.sessions);
};
document.querySelectorAll('th.sortable').forEach(th => {
  th.tabIndex = 0;
  th.onclick = () => {
    const key = th.dataset.sort;
    if (state.sortBy === key) state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
    else { state.sortBy = key; state.sortDir = key === 'projectSlug' ? 'asc' : 'desc'; }
    renderSessions(agg.sessions);
  };
  th.onkeydown = e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); th.click(); }
  };
});

// Export the filtered measurements. Omit private prompts, paths and summaries.
$('export').onclick = () => {
  const source = state.view === 'overview' ? [...agg.periods].reverse()
    : state.view === 'sessions' ? sortedSessions(agg.sessions) : agg[state.view];
  const rows = state.view === 'comparison' ? comparisonRows() : source.map(b => {
    const name = state.view === 'sessions'
      ? {Start: b.startTime, Projekt: b.projectSlug, Modell: b.models.join(', '), Session: b.sessionId}
      : {[{overview:'Zeitraum',models:'Modell',projects:'Projekt'}[state.view]]: b.key};
    const activity = state.view === 'models' ? {} : {Prompts:b.prompts, 'Aktive Sekunden':b.activeDurationMs / 1000};
    return {...name, Tokens:b.totalTokens, 'Input ohne Cache':b.uncachedInput, Cache:b.cached,
      Output:b.output, Thinking:b.thoughts, Tools:b.tool, Sessions:b.sessions, ...activity, Turns:b.turns,
      ['Kosten (' + CURRENCY.code + ')']: b.unpricedTurns === b.turns && b.turns ? '' : Number(b.cost.toFixed(8)),
      'Turns ohne Preis':b.unpricedTurns};
  });
  if (!rows.length) return;
  function quote(v) {
    if (typeof v === 'number') return String(v).replace('.', ',');
    let s = String(v ?? '');
    if (/^\s*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"','""') + '"';
  }
  const csv = [Object.keys(rows[0]), ...rows.map(Object.values)].map(row => row.map(quote).join(';')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\ufeff',csv], {type:'text/csv;charset=utf-8'}));
  link.download = 'gemini-' + (state.view === 'overview' ? state.granularity : state.view === 'comparison' ? 'vergleich-' + state.granularity : state.view) + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

renderStatic();
setupTargets();
navigate();
new ResizeObserver(() => {
  if (state.view === 'overview') renderChart();
}).observe($('chart'));
