<img src="assets/icon.svg" width="64" height="64" alt="">

# gcli-usage-viewer

Minimale, **Zero-Dependency Node.js CLI**, die deine lokalen Gemini-CLI-Logs aus `.gemini` (macOS, Linux & Windows) ausliest und einen interaktiven, vollständig offline lauffähigen **HTML-Report** erzeugt.

## Features

- **Plattformübergreifend (macOS, Windows, Linux):** Pfad zu `.gemini` per `--dir` oder `.env` konfigurierbar (Standard: `~/.gemini` bzw. `%USERPROFILE%\.gemini`).
- **Tage / Wochen (ISO KW) / Monate:** Umschaltbare Charts und Tabellen für Tokens (Input uncached, Cached, Output, Thoughts), Kosten, Cache-Ersparnis, Sessions, Prompts, API-Turns und aktive Dauer.
- **API-Preise über `.env`:** Modellpreise pro 1 Mio. Tokens (`INPUT`, `CACHED`, `OUTPUT`, optional `THOUGHTS`) inkl. Prefix-Matching (z. B. `PRICE_GEMINI_3_1_PRO_*` greift auch für `gemini-3.1-pro-preview-customtools`) und Währung (`USD`, `EUR`, …).
- **Sauberes Parsing:**
  - Dedupliziert doppelte Message-IDs in append-only `.jsonl`-Logs (z. B. bei Tool-Calls).
  - Unterscheidet echte User-Prompts von internen `functionResponse`-Nachrichten.
  - Erfasst auch verschachtelte Subagent-Sessions und ältere `.json`-Session-Dateien.
  - Berechnet **aktive Session-Dauer** (Pausen über der Idle-Schwelle, Standard 15 Min., werden ausgeblendet).
- **Zero Dependencies:** Läuft direkt mit Node.js (>= 18.3) ohne `npm install`.

## Schnellstart

1. `.env` anlegen (optional für Preise & Standardpfad):
   ```bash
   cp .env.example .env
   ```
   *(Windows PowerShell: `Copy-Item .env.example .env`)*

2. Report generieren:
   ```bash
   # macOS / Linux (nutzt automatisch ~/.gemini)
   node ./bin/cli.js --open

   # macOS / Linux mit explizitem Pfad
   node ./bin/cli.js --dir ~/.gemini --out ./gemini-usage-report.html --open

   # Windows (PowerShell / CMD)
   node .\bin\cli.js --dir "C:\Users\<DeinName>\.gemini" --out .\gemini-usage-report.html --open
   ```

## Report lesen

- In der **Übersicht** zeigt die grüne Linie alle Tokens. Die gestrichelte Linie zeigt, wie viele davon aus dem Cache stammen. Die Cache-Rate bezieht sich auf den gesamten Input. Über **Tokens gesamt** wechselst du zu Kosten, Sessions oder aktiver Zeit.
- **Woche** zeigt Montag bis Sonntag als Linie, **Monat** jeden Kalendertag als Balken. Pfeile und Auswahl wechseln zwischen Zeiträumen mit Einträgen. Die Kennzahlen gelten für die angezeigte Woche oder den Monat. Die Tabelle darunter behält alle Zeiträume im Filter. Tage ohne protokollierte Nutzung haben den Wert null.
- Auf kleinen Bildschirmen kannst du die Zeilen der Übersicht für Details aufklappen.
- Datum und Filter gelten auch für **Projekte**, **Modelle** und **Sessions**. Beim Modellfilter werden Tokens und Kosten pro Modell gezählt. Prompts und aktive Zeit gehören zum jeweiligen Session-Tag und lassen sich bei Modellwechseln nicht eindeutig aufteilen.
- **CSV-Export** speichert alle gefilterten Einträge der aktuellen Ansicht ohne Prompttexte oder lokale Projektpfade. Der lokale HTML-Report selbst enthält Pfade und erste Prompts.

## Preisvergleich

Wähle **Tag**, **Woche** oder **Monat** und dann den Zeitraum über dem Diagramm oder in der Tabelle. **Gesamt** vergleicht den kompletten gefilterten Verbrauch. Unter **Modelle** wählst du die Alternativen aus. Der globale Modellfilter grenzt ein, welche ursprünglichen Logs in den Vergleich eingehen. Der CSV-Export enthält die ausgewählten Tarife je Zeitraum.

Die Referenz entspricht den konfigurierten Preisen der tatsächlich verwendeten Modelle. Fehlen Preise, entfallen Referenz und Differenz für den betroffenen Zeitraum. Die Simulation behält die Tokenmengen und Cache-Treffer der Gemini-Logs bei. Andere Tokenizer, Antwortlängen, Cache-Schreibgebühren, Speicher, Kontextzuschläge und Abos sind nicht eingerechnet.

Die Vorlage enthält Standardtarife in USD für [Claude Opus 5.5](https://platform.claude.com/docs/en/about-claude/pricing), [GPT-6.3 Astra](https://openai.com/index/introducing-gpt-6-3-astra/) und [Gemini 4](https://ai.google.dev/gemini-api/docs/pricing) mit Stand 12.12.2026. Gemini 4 Live nutzt die Textpreise ohne Cache-Rabatt. [Live Translate](https://ai.google.dev/gemini-api/docs/models#all-gemini-4-models) ist ein Audiotarif und erscheint nur in der Preisliste.

Zum Ergänzen eines Tarifs in `.env` setze `PRICE_<KEY>_INPUT` und `_OUTPUT`. Optional sind `_CACHED` (sonst Inputpreis), `_LABEL` für den Anzeigenamen, `_COMPARE=true` für die Vorauswahl und `_TYPE=audio` zum Ausschluss von Audiotarifen. Ohne Vorauswahl erscheinen alle vollständigen Texttarife außer `DEFAULT`. Nach Änderungen den Report mit `npm run report` neu erzeugen.

## CLI-Optionen

| Option | Beschreibung | Standard |
|---|---|---|
| `-d, --dir <pfad>` | Pfad zum `.gemini`-Ordner (oder direkt `.gemini/tmp`) | `GEMINI_DIR` aus `.env` oder `~/.gemini` |
| `-o, --out <datei>` | Zielpfad für den HTML-Report | `./gemini-usage-report.html` |
| `-e, --env <datei>` | Pfad zur `.env`-Datei | `./.env` |
| `--idle-minutes <n>` | Idle-Schwelle in Minuten für aktive Session-Dauer | `15` |
| `--include-empty` | Auch leere Sessions (0 Prompts, 0 Token-Turns) anzeigen | `false` |
| `--utc` | Tage/Wochen/Monate in UTC statt lokaler Zeitzone gruppieren | `false` |
| `--json <datei>` | Aggregierte Rohdaten zusätzlich als JSON speichern | – |
| `--open` | Generierten HTML-Report direkt im Browser öffnen | `false` |

## Preise in `.env` konfigurieren

Alle Preise werden pro **1.000.000 Tokens** in der unter `CURRENCY` gesetzten Währung angegeben. Siehe [`.env.example`](.env.example):

```env
CURRENCY=USD

PRICE_GEMINI_3_5_FLASH_INPUT=1.50
PRICE_GEMINI_3_5_FLASH_CACHED=0.15
PRICE_GEMINI_3_5_FLASH_OUTPUT=9.00

PRICE_GEMINI_3_1_PRO_INPUT=2.00
PRICE_GEMINI_3_1_PRO_CACHED=0.20
PRICE_GEMINI_3_1_PRO_OUTPUT=12.00
```

- `input` in Gemini-CLI-Logs enthält bereits `cached`; abgerechnet wird `(input - cached) * INPUT + cached * CACHED`.
- `thoughts` werden standardmäßig zum `OUTPUT`-Preis berechnet, sofern kein eigener `*_THOUGHTS`-Preis gesetzt ist.
- Fehlt für ein gefundenes Modell ein Preis, zeigt der HTML-Report automatisch das passende `.env`-Snippet zum Kopieren an.

## Tests

```bash
npm test
```
