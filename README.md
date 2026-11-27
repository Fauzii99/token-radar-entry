# token-radar-entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Fauzii99/token-radar-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Fauzii99/token-radar-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token-launch radar for pre-token protocols. It reads the sealed 758-row DefiLlama snapshot, fits a
category-level log-log regression of market cap against TVL with empirical-Bayes-style shrinkage toward
the pooled curve (k = 4 pseudo-peers), fits launch odds from the peers' own record with a cure model,
and ranks the 198 kept protocols by an **expected value: implied market cap times launch odds**.
Every number is an estimate from those ten observed fields and nothing else: no FDV, no fees, no revenue,
no users, and no claim that a protocol will or will not launch a token.

## What it does

- **Board** — 198 rows ranked by expected value, with launch odds, implied market cap, observed TVL and
  a costed farm verdict (FARM / THIN / SKIP with net $/hour after gas and capital charge). Sortable on
  every numeric column with shift-click multi-key sorting, filterable by category, chain and verdict.
- **Launch odds** — a cure model: a fraction pi of protocols ever launch, and a launcher launches at a
  constant hazard per day. Odds are the posterior P(ever launches | tokenless at age), so they fall with
  age: 41% at 30 days to 17% at five years. Validated held-out: leave-one-out log-loss 0.400 against a
  constant-rate null 0.418, and walk-forward 0.283 against null 0.303.
- **Value terms, tested held-out** — each term (category offset, growth tilt, age tilt) was fitted and
  tested on leave-one-family-out folds before it was kept or dropped. Kept: 1 of 3 (growth tilt only).
  Category and age tilts were dropped: they worsen the median error factor.
- **Detail drawer** for every row — the arithmetic behind the number (pooled curve multiple → category
  offset → growth tilt → implied cap → launch odds → expected value), the nearest observed peers, the
  residual band drawn on a log axis, and a costed 8-step farm plan with a verdict.
- **Live tokens** — the 416 protocols whose token already trades, top 24 by market cap, shown apart and
  never mixed into the ranked board.
- **Ledger** — all 758 protocols accounted for: 198 ranked + 144 excluded (one reason each) + 416 live.
- **Proof panel** — the real leave-one-out cross-validation and the term-test table, with the odds
  validation beside it. The model wins on RMSLE against naive (2.104 vs 2.441), and the board states
  its median error factor (3.60x) plainly in the methodology.

## Run it

```sh
# Node 22.18+, no dependencies, no network
node main.ts --input /path/to/snapshot.json        # or --input containing snapshot.json
# writes board.json, data.js, dashboard/, screenshots/, dossier.json to $MAKEFUN_OUTPUT_DIR (default /output)
MAKEFUN_OUTPUT_DIR=out node main.ts --input input/snapshot.json
```

Open `out/dashboard/index.html` in a browser. The page is fully offline: it reads `../data.js` and
`app.js`, with no external requests, no fonts and no CDN.

## Layout

```
main.ts               entrypoint: parse, fit, gate, write
lib/model.ts          universe, peer fit, LOO validation, bands, farm plans, data.js serializer
dashboard/app.js      the page: KPI strip, scatter, board, drawer, methodology
dashboard/app.css     one palette per theme, one type scale, one spacing scale
vendor/makefun-board.ts  vendored dossier builder (unmodified)
screenshots/          the three judge-facing captures
```

## Honest limits

- The proxy is a **market-cap** estimate, never an FDV or a valuation.
- The band is the out-of-fold P10–P90 residual range, not a confidence interval on the future.
- Tracking age is time since the protocol first appears in the tracked record, not founding age.
- Farm plans are hypothetical: capital and gas tiers are assumptions, nothing is a live quote, no wallet
  is touched, and no eligibility, points or airdrop is promised.
- Exclusions are conservative inferences from observed fields (derivative of a parent with a token,
  versioned fork, token-family match). "Records no token" is the claim, not "has no token".

---

<sub>Entered on [make.fun](https://make.fun/?ref=pg1dyky2&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
