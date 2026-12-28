# High School Badminton Lineup Optimizer

A full-stack website for high school badminton programs. It maintains a continuous Elo history for the home roster, estimates opponent position strength with regularized chronological updates, and searches rank-proxy-constrained lineups for expected event wins or modeled meet-win probability.

## Main features

- Custom username-and-password accounts with separate data for every user
- One fixed home school per account
- Rank-based preseason player Elo initialization
- Returning-player Elo regressed toward the current preseason rank
- Date-frozen forecasts, school-level opponent shrinkage and discipline calibration
- Independently constructed ridge-logistic scorer for the selected lineup
- Actual lineup and score entry with previewed rating changes
- Per-season league formats with separate BS, GS, BD, GD, and XD counts
- Format-aware lineup search with a fixed 120-start budget and two objectives
- CSV roster and historical-match imports

## Account security

Passwords are stored as PBKDF2-HMAC-SHA256 hashes with independent random salts and 600,000 iterations. Authentication uses random server-side sessions in `HttpOnly`, `Secure`, `SameSite=Strict` cookies. Repeated failed logins are rate-limited. The API derives the account from the protected session and scopes every database operation to that account; it never trusts an account identifier sent by the browser.

The current version does not provide password recovery. A production administrator should add a verified recovery process before serving a large public user base.

## Run in Codespaces

```bash
npm install
npm test
npm run dev
```

Open the forwarded port shown by Codespaces. Create a local account, import a roster, save the season's league format, and then import or enter match data.

## Publish from GitHub

The source lives in GitHub, while Cloudflare Workers and D1 provide the server and database that GitHub Pages does not support. Follow [GITHUB_DEPLOYMENT.md](GITHUB_DEPLOYMENT.md). Once configured, every push to `main` is tested and deployed by the included GitHub Actions workflow.

## CSV formats

Roster columns:

```text
school,season,player_id,name,gender,rank,ladder_size,active
```

Historical match columns:

```text
date,home_school,opponent_school,position,home_player_1,home_player_2,g1_home,g1_opponent,g2_home,g2_opponent,g3_home,g3_opponent
```

The website provides downloadable templates for both formats. Every match position is checked against the format saved for the year in the `date` column. Seasons without an explicit setting retain the original 4 BS, 4 GS, 3 BD, 3 GD, and 3 XD format (17 total events).

## League formats

Before entering a season's results, users choose the number of boys singles, girls singles, boys doubles, girls doubles, and mixed doubles events. The website then generates the numbered positions, calculates the required roster size, and uses a strict majority as the outright-win threshold. Even-sized formats are supported, although they can produce tied meets. A format cannot be changed after results for that season have been saved.

## Revised rating rules (experimental)

The live dashboard uses `revised-date-frozen-pooled-elo-v1`, while the frozen v6 gate and original evaluator remain unchanged for reproducibility.

- Rank percentile: q = (N − r)/(N − 1), or 1 for a one-player ladder. New preseason Elo: 1400 + 400q.
- Season transition: average the carried rating and the current rank initializer.
- Doubles: average the two player ratings; all ratings have the same 400-unit probability scale.
- Opponent estimate: (n × position rating + 4 × school rating)/(n + 4); both start at 1600.
- Raw log-odds: ln(10)(home − opponent)/400 + logit((wins + 2)/(events + 4)).
- All forecasts dated the same day are frozen before any updates. Update by 32 × (outcome − raw probability), shared equally among home partners. Opponent position and school changes are −32 and −8 times the same error.
- Regularized logistic calibration fits all previous raw forecasts, with partially pooled coefficients for singles, same-gender doubles and mixed doubles. Before 17 observations it uses the raw model.
- The separate ridge-logistic scorer is trained on earlier rank, prior outcome and position features, without Elo inputs. It evaluates the selected lineup but does not select it.
- Search uses the top supplied ranks among active players, three batches of 40 starts, up to 40 best improving swaps for each batch winner, and either expected event wins or an independent-Bernoulli majority probability objective.

The software does not claim that the revised model is superior to a rolling baseline or that hypothetical lineups yield actual extra wins. No new match outcomes were used; the revision remains exploratory.

## Existing account data and eligibility

The dashboard replays raw account-scoped roster/match records instead of trusting the old v6 rating caches. Those legacy derived columns and audit files are preserved, not used for revised forecasting. The old roster storage rounded an Elo initializer and did not retain ladder size; where the exact size is unavailable, the website inverts the old curve and flags the estimate. Reimport the original roster CSV to preserve exact sizes. Historical events lacking a season-specific rank, or with invalid/obsolete assignments, are retained but excluded from the rating replay. Complete new meet entry requires known season ranks. Historical preview and saved results use the same date-frozen recalculation. A saved meet's format cannot be changed.

## Rules boundary

Every generated position is filled once, each player is unique, gender categories are respected, singles follow preseason rank, and each discipline's pairs are sorted strongest-first by summed rank percentile. This is a proxy—not certified official pair skill. Coaches must verify availability, actual skill order and league compliance. The majority-probability objective assumes event outcomes are conditionally independent.

## Research evaluation

The aggregate v6 audit is recorded in [`audit/verified-results-v6.json`](audit/verified-results-v6.json). Authorized users can regenerate it with private input files by setting `RESEARCH_DATA_DIR` and running `npm run evaluate`. The raw student records are intentionally not committed. See [`audit/README.md`](audit/README.md) for file names, hashes, and interpretation limits.

The frozen research model is `active-format-full-match-time-calibrated-once-v6`. It is kept separately from the revised model.

To validate the new TypeScript engine against the same private research CSVs:

```sh
RESEARCH_DATA_DIR=/path/to/authorized/csvs npm run evaluate:revised
```

The expected complete-rank (9 meets) Elo Brier score is 0.23987629887181955. The bottom-rank sensitivity (25 meets) is 0.21674928695892032; bottom imputation is **not** the website's default. Independent logistic predictions match the Python benchmark to within 0.0001 Brier (minor solver-tolerance differences). The test suite also checks the actual server-store adapter on a synthetic local SQLite database (Node 22.15+ or later). No private CSVs are committed.

See the research paper, audit notes, and source comments for the assumptions, limitations, and validation plan.
