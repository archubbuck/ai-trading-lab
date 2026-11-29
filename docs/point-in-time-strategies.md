# Imported point-in-time strategies

Use these original research rules with the existing version 1 raw portfolio dataset.
They require sourced, per-security evidence supplied in the JSON import. Existing
imports remain valid. Each record needs a stable source reference and an exact
UTC timestamp for when the information became available. The normalized dataset,
including these references and timestamps, is hashed and retained with the run.
A source reference links to the operator's provenance records. The application
validates input and timing without authenticating the uploaded document.

## Filing-based profitability

Add optional `filingFacts` to the security. Each record has `sourceRef`,
`availableAt`, `periodEnd`, `periodKind: "annual"`, `netIncomeUsd`, and
`totalAssetsUsd`. Use original annual figures and include subsequent amendments
as separate records with their own availability. Use the newest reported period
known by the prior session close. For multiple versions of that period, use the
latest eligible version. Enter at a return on assets of at least 5%, rank by that
ratio, and exit when the rule no longer passes or the period is over 550 days old.
Orders execute at the next open after the decision.

The SEC provides public filer submissions and entity-level XBRL data. A filing
import should align the facts to the source filing and availability, including
any later restatement. [SEC EDGAR API documentation](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)

## Earnings release drift

Add optional `earningsReleases` to the security. Each record has `sourceRef`,
`availableAt` (the announcement timestamp), `estimateAt`, `estimatedEpsUsd`,
and `actualEpsUsd`. The estimate must predate the release. On a new beat of at
least $0.05 per share, enter at the next open and exit at the next open after
five completed holding sessions. A release after an exchange close cannot
affect that close's decision. This strategy requires the actual pre-release
estimate snapshot. Filing history alone does not supply that estimate.

## Evidence behavior

The same evidence-driven input follows an imported run into durable replay and
walk-forward validation. Qualifying orders retain the source reference in saved
run exports. The portfolio results call out securities with missing eligible facts
or missing release histories. A strategy with no required evidence anywhere in the
import rejects the request. Hosted price-only backtests exclude these two strategies.
These named rules do not establish coverage of the original S-series inventory.
