# Ferieberegner

Interactive tool for visualising and planning holiday under the **Danish Holiday Act**
(*ferieloven*, the "samtidighedsferie" model in force since 1 September 2020).

Plan your holiday on a 16-month calendar and see, at every point in time, how many
days you have actually earned — so you know whether a given holiday is covered or would
be *forskudsferie* (advance holiday requiring employer agreement).

## Features

- **Continuous multi-ferieår calendar**: pick a *from* and *to* ferieår and the calendar
  runs continuously across them (earning never stops at the 31 Aug boundary). Each month is
  colour-coded by the ferieår it accrues into; the holding-only tail months are marked
  separately. Click a weekday to plan a holiday day; drag with the mouse to paint a range;
  tap on touch devices.
- **Accrual model**: 2.08 days/month → 25 days/year, earned 1 Sep → 31 Aug, holdable until
  31 Dec the following year. Overlapping ferieår are tracked as separate pools and holidays
  are drawn **FIFO** (oldest/expiring days first).
- **Start point**: either a **new job** (balance starts at 0) or an **existing employment**
  with a starting balance of already-accrued days (e.g. from the HR/payroll system) as of an
  arbitrary start date. Because a holding window is 16 months long but a new one opens every
  12, a start date in **Sep–Dec** has *two* open ferieår pools — the expiring *overført* one
  plus the new one — so the balance is entered **per pool** (each field labelled with its 31
  Dec lapse date, the expiring one highlighted); Jan–Aug starts have a single pool and one
  field. Accrual then continues from the start date; months before it are locked and hidden.
- **Live balance chart**: available balance (earned-so-far minus taken-so-far) plotted daily.
  Each ferieår's saldo is drawn as its **own colour *and* texture**, stacked FIFO so the
  oldest ferieår (bottom band) is drawn down first — the textures keep the pools apart even
  in greyscale / for colour-blind users. Forskudsferie (negative saldo) stacks below zero,
  red-tinted but keeping each ferieår's texture. A dashed line marks total earned (the *loft*);
  a pool dropping out at its 31 Dec deadline shows as a downward step (lapsed days).
  **Hover** (or move along on touch) for a tooltip with the exact per-ferieår figures, total
  saldo and earned total for any day, with a crosshair marking the spot.
- **Per-ferieår breakdown**: earned / planned / main-holiday progress and a lapse warning
  ("bortfalder X dage inden 31. dec …") for each ferieår.
- **Rules baked in**: weekends and Danish public holidays don't consume holiday days;
  Easter-based holidays are computed (computus); Store Bededag correctly omitted from 2024.
  The 10 statutory *helligdage* are always days off; **customary days off** (1. maj,
  Grundlovsdag, Juleaftensdag, Nytårsaftensdag) are shown dashed and can be toggled on/off
  per workplace practice (Christmas Eve + New Year's Eve on by default). Planned days that
  become a day off are pruned automatically.
- **Main-holiday check** (3 weeks in 1 May → 30 Sep) and warnings for over-planning /
  advance holiday.
- **Money**: enter a gross monthly salary and pick your scheme — *ferie med løn* (shows the
  1% *ferietillæg*) or *feriegodtgørelse* (shows the 12.5%). Only the relevant payout is shown,
  with a note on what it is and when it's paid.
- Plan is saved in `localStorage`; light/dark theme.

## Running / deploying

No build step, no dependencies — plain HTML/CSS/JS. Just serve the folder statically:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Deploy by uploading `index.html`, `styles.css`, `app.js` to any static host
(GitHub Pages, Netlify, S3, …). Everything runs in the browser; no data leaves the device.

## Files

| File          | Purpose                                             |
|---------------|-----------------------------------------------------|
| `index.html`  | Markup / layout                                     |
| `styles.css`  | Styling, light + dark themes, responsive grid       |
| `app.js`      | Calendar, accrual maths, SVG chart, persistence     |

## Disclaimer

A vejledende (indicative) simulation, not legal advice. It approximates the samtidighedsferie
rules; edge cases (carry-over of unused days, transfer agreements, part-time accounting,
collective-agreement 6th-week *feriefridage*) are out of scope.
