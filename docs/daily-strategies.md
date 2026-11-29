# Daily strategy additions

Select single-asset rules in the backtest or independent research screens. Select ranked
rules in the shared-capital portfolio screen. The registered specifications are immutable.
All signals use completed bars, with simulated fills at the following executable open.
For ranked rules, decisions use the current eligible universe, then process exits before
entries. Entry allocation and cash reserve are configurable. Price changes and partial
fills can leave actual exposure different from the selected set.

## Internal bar strength

Compute `(close - low) / (high - low)` using the latest completed daily range. Enter at or
below 0.2 and exit at or above 0.8. A zero-width range produces a hold. Missing or invalid
ranges reject the requested strategy. Automatic single-asset catalog evaluations omit
the rule when a legacy input has no valid daily ranges and return the reason.

## Relative spread reversion

Use the chosen benchmark as the reference leg. Calculate the log price ratio and measure
its deviation from the prior 60 matched observations. Enter the target asset when the ratio
is at least two population standard deviations below that mean, and exit when it returns
to or exceeds the rolling mean. A flat reference window produces no entry. This is a named
long-only adaptation. The reference leg is never shorted and the engine does not fit pairs
or infer cointegration.

## Cross-sectional reversal

Rank eligible securities by the size of the decline over five completed sessions. Hold up
to two names, subject to the configured maximum positions. Exit when a holding drops out of
the ranked selection. Ties use stable security identifiers. A point-in-time universe must
expose at least two eligible securities with available history for any new selection.

## Sector relative-strength rotation

Use two or more explicitly supplied Select Sector SPDR ETFs from the supported universe.
Rank positive 63-session price returns that exceed the benchmark. Hold up to three names.
If the benchmark is at or below its 200-session close mean, the target allocation is cash.
Example hosted input uses XLK, XLF and XLE with SPY as the benchmark. Enter and exit based on
the daily selection subject to position, cash reserve, and entry allocation settings.
Imported data uses the symbol eligible at the decision date.

[State Street sector ETF directory](https://www.ssga.com/us/en/individual/capabilities/equities/sector-investing/sector-and-industry-etfs)

## Numbered research inventory

These are explicitly named research rules. Linking them or the existing momentum, trend,
and reversion implementations to the S-series inventory requires the original definitions
and citations. Separate overnight close-to-open fills require an execution model with an
order committed before the close. The daily next-open engine makes no such assumption.
