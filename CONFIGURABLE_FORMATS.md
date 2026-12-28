# Configurable League Formats

The website supports a separate meet format for each season. Before importing
results for a season, enter the number of events in each category:

- Boys Singles (BS)
- Girls Singles (GS)
- Boys Doubles (BD)
- Girls Doubles (GD)
- Mixed Doubles (XD)

The standard format remains `4 BS + 4 GS + 3 BD + 3 GD + 3 XD = 17` events.
Accounts and seasons without a saved setting continue to use that format.

## What changes with the format

The saved counts determine:

- the numbered positions generated for the season;
- the eligible positions in historical rating replay and exact rows required for complete result entry;
- the number of boys and girls required by the implemented lineup constraints;
- the number of event assignments considered by the optimizer;
- the projected meet score; and
- the strict-majority threshold for an outright meet win.

For counts \(BS, GS, BD, GD, XD\), the roster requirements are:

```text
required boys  = BS + 2(BD) + XD
required girls = GS + 2(GD) + XD
```

If a meet contains \(M\) events, an outright win requires:

```text
floor(M / 2) + 1 wins
```

An even number of events is allowed, but the meet can end in a tie.

## What does not change

The revised rating formulas (linear rank prior, 50% seasonal regression,
average partner ratings, outcome-driven K=32, school shrinkage and discipline
calibration) do not change with the format. The majority threshold and lineup
positions adapt to the configured counts. The search uses three batches of
40 starts and up to 40 improving swap rounds per refined batch winner, for
standard and custom formats; the two objective options are expected wins
and conditional-independence majority probability. Pairs are ranked by summed
preseason rank percentile, not separately verified official pair order.

## Data protection rule

Once results have been stored for a season, its event format is locked. This
prevents old match rows from becoming inconsistent with a newly edited format.
To use a nonstandard historical format, save that season's five counts before
importing its results.

## Research-paper scope

The research paper may evaluate only the fixed 17-event format. The website's
configurable-format feature can be described as a software extension or future
generalization for leagues with different meet structures.
