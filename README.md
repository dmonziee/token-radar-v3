# Token Radar v3

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/dmonziee/token-radar-v3/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard)
[![reward](https://make.fun/badge/token-radar-01/dmonziee/token-radar-v3/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar: it reads a frozen snapshot of the protocol
universe, finds the protocols whose token does not exist yet, ranks
them by an implied value — what a token would be worth if the
protocol's record stayed as it is — and shows a reader how to farm
each one. It predicts neither whether nor when a token launches.

## What it ranks

The board holds **198 protocols**: every pre-token protocol in the
snapshot that passes the rankability rules, including all **40/40**
of the snapshot's watchlist. A protocol is pre-token when the
snapshot records no market cap, no CoinGecko id and no symbol for
it. Excluded, with the exact rule named for each in the dashboard's
appendix: the Bridge, Canonical Bridge, Liquid Staking, Liquid
Restaking, Restaked BTC and CEX categories; names carrying a whole
word `wrapped`, `staked` or `staking`; names beginning with an
exchange name (Binance, Coinbase, Bybit, Kraken, Bitget, OKX,
Bitfinex, Gemini); and names ending in a version marker such as
`V2` or `2.0`. The watchlist is a floor, never a ceiling — the
board also ranks 158 pre-token protocols the watchlist does not
name — 138 below the $50,000,000 floor, and 20 at or above it that
the house's rule left out on its fuller record (the snapshot does
not carry the parent-protocol field the house's rule also uses, so
the radar ranks them on their own figures).

Measured on this snapshot: rank #1 is Sentora Curator at
$1,132,612,504 implied, rank #198 is Nucleus at $1,613,344.

The dashboard also shows a Live view: the 12 largest traded
non-CEX protocols by market cap, the comparables the model learns
its multiples from.

## The model — `radar-dmonziee-3`

Fitted on the traded set at build time: the 128 snapshot protocols
with market cap above zero and TVL above zero. Nothing is hardcoded
by name; the same code ranks future pre-token protocols it has
never seen.

```
log10(implied) = 0.80 · log10(ridge) + 0.15 · log10(category median)
               + 0.05 · log10(global median)
log10(market cap) = log10(TVL) + category dummy
               + 0.0140 · growth − 0.1579 · age − 0.0466 · breadth
```

- **Ridge.** Target `y = log10(mcap) − log10(tvl)`, one-hot dummies
  for every category with at least 5 traded rows (9 in this
  snapshot, derived from the data at fit time), plus three shared
  slopes. No separate intercept. `growth` is the 7-day TVL change
  clamped to [−30, 50] and divided by 100 (missing → 0); `age` is
  years since listing, capped at 3 (missing → 0); `breadth` is
  chains − 1, capped at 10. Ridge with λ = 100, penalty on every
  column including the dummies, solved by Gaussian elimination.
- **Category median.** The median market-cap/TVL of the protocol's
  category, shrunk toward the global median:
  `(n · catMedian + 10 · global) / (n + 10)` for categories with
  n ≥ 5, else the global median. No growth, age or breadth factors.
- **Global median.** TVL times the median market-cap/TVL over the
  traded set (×0.2138 in this snapshot).

Fitted slopes: growth **+0.0140**, age **−0.1579**, breadth
**−0.0466**. Fitted dummy multiples (10^dummy): Basis Trading
×1.013, Bridge ×0.995, CEX ×0.980, Canonical Bridge ×0.945, Dexs
×0.975, Lending ×0.890, Liquid Staking ×0.863, RWA ×0.959, Yield
×0.930.

Stated honestly: the fitted age slope is **negative** — older
protocols trade at lower multiples of TVL — and the breadth slope
is slightly negative too. That is what the traded set says, so the
radar reports it instead of assuming age and reach always help.

**Measured accuracy.** Model selection used 5-fold cross-validation
repeated 20 times on identical folds. This blend: median log10
error **0.6141**, mean **0.6152**, winning **20/20** repeats
against the v2 baseline of **0.6952**.

## How it runs

Node 22, standard library only, deterministic — two runs write
byte-identical outputs.

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot>
```

`main.ts` reads the snapshot (default `/input/snapshot.json`,
`--input` takes a file or a directory holding `snapshot.json`),
writes `board.json` (`{"rows": [...]}`), `data.js`
(`window.RADAR=...;`), copies `dashboard/` and `screenshots/` to
the output directory, and writes `dossier.json` (dashboard source
text capped at 65,536 bytes plus the screenshots). It exits
non-zero if the board fails validation — ranks 1..N, implied
values strictly non-rising, all 40 watchlist slugs present, farm
steps 3–12 per row at 20–600 characters — or if fewer than 3
screenshots exist.

The dashboard (`dashboard/index.html`, `app.css`, `app.js`) is
vanilla JavaScript with no network at render time: a sortable
board, a category filter and text search, a detail view per
protocol with the full valuation breakdown and a 5-step farm plan
with cost and time on every step, a model-card panel with every
coefficient, a watchlist-coverage panel, a Live view of traded
protocols, and an excluded-protocols appendix naming the rule that
removed each one. Open a detail or filtered view directly with
`#detail=<slug>` or `#category=<name>`.

## Files

- `main.ts` — entrypoint: reads the snapshot, writes the board, data, dashboard, screenshots and dossier
- `lib/model.ts` — snapshot parsing, rankability, the v3 model, board building, farm plans, validation
- `dashboard/` — the page (`index.html`, `app.css`, `app.js`)
- `screenshots/` — 1-board.png, 2-detail.png, 3-filtered.png
- `README.md` — this file
- `LICENSE` — MIT

## License

MIT — see `LICENSE`.
