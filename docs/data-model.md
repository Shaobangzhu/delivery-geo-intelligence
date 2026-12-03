# Data model and API

The application uses the native MongoDB Node.js driver. The application database is `delivery_geo_intelligence`. Merchant, Delivery, Payment, and Session IDs in HTTP responses are hexadecimal MongoDB ObjectId strings. The vehicle profile is a singleton and annual records are keyed by numeric tax year. The API validates request bodies and query parameters with Zod.

## Collections

| Collection | Fields | Indexes |
| --- | --- | --- |
| `merchants` | `_id`, `name`, `category`, `publicAddress`, `location`, `city` | `location` 2dsphere |
| `earningsAdjustments` | `_id`, `type`, `paymentDate`, `amount`, optional `platform`, `coverageStartDate`, `coverageEndDate`, `notes`, `settlementDetails`, `sessionCoverageConfirmed` | `paymentDate` descending |
| `historicalSettlementScenarios` | `paymentId`, `runId`, `scenarioId`, hypothetical coverage, estimated fields, methodology and uncertainty | unique `paymentId` + `runId` + `scenarioId` |
| `deliveries` | `_id`, `merchantId`, `pickedUpAt`, optional `platform`, `sessionId`, `payout`, `distanceMiles`, `deliveryDurationSeconds`, `destinationLocation`, `notes` | `destinationLocation` 2dsphere; `pickedUpAt` plus `_id`; `merchantId` plus `pickedUpAt`; sparse `sessionId` |
| `deliverySessions` | `_id`, `startedAt`, `endedAt`, optional `strategy`, `totalDrivenMiles`, `taxEligibleBusinessMiles`, `tripsOfferedByPlatform`, `notes`, server-owned `associationIntegrity` and `reconstruction` | `startedAt` descending plus `_id` |
| `vehicleEconomics` | `_id: "primary"`, vehicle name, energy/tire costs, optional tire life and marginal depreciation | built-in unique `_id` only |
| `uberAnnualSummaries` | `_id: year`, `year`, `sources`, `annual`, `taxForms`, `monthlyActivity`, `importedAt` | built-in unique numeric `_id` only |
| `vehicleTaxYears` | `_id: taxYear`, `taxYear`, annual vehicle miles and miles by purpose, `taxMethod` | built-in unique `_id` only |

A Merchant is one **physical pickup location**, not a brand. Two branches of one brand use separate IDs, even when they share a name. `category` is `restaurant`, `grocery`, `retail`, or `other`. `publicAddress` is a verified public business address; `location` is its exact stored-geocode GeoJSON Point in `[longitude, latitude]` order. New Merchant writes require an address and reject client-supplied coordinates. Earlier records can lack `publicAddress`; they retain their existing location until a verified address correction is supplied. No merchant or delivery records are seeded.

`merchantId` references a Merchant record. `pickedUpAt` is stored as a BSON Date. `payout` is the manually recorded gross payout; absence means unknown, while an explicit `0` means zero. The API does not default absent payout to zero. Payout must be finite/nonnegative and no larger than `Number.MAX_SAFE_INTEGER / 100`; existing fractional-payout semantics are preserved. Unsafe aggregate amounts are unavailable, not converted to zero or partial cash income. Optional `destinationLocation` holds a generalized GeoJSON Point and has a 2dsphere index. No persisted `destinationAddress` field exists.

`deliveryDurationSeconds?: number` is manually observed elapsed delivery duration from delivery history/Uber Eats records, stored as positive integer seconds. It is not derived from `pickedUpAt`. For example, 1 hr 12 mins 35 secs becomes `4355`. Missing means unknown/not yet entered, not zero. POST may omit the field; when supplied it must be a finite positive integer. PATCH accepts a positive integer to set/replace, `null` to `$unset`, or omission to preserve. API responses include the field only when present. No migration, estimates, or automatic backfill is performed.

The centered Add/Edit modal uses optional Hours (integer >= 0), Minutes (0–59), and Seconds (0–59). Blank components count as zero only when another component is entered; an all-blank group represents unknown duration. An entered total of zero is invalid. Known durations prepopulate the components; blanking all three clears a previously recorded duration. History shows formatted units or `—` for unknown values. A.2 Core implements payout per recorded hour. Duration distributions and duration-based rankings remain **DEFERRED**.

## Earnings adjustments

`EarningsAdjustment` is independent of Delivery and Merchant. Current type is only `prop22_guarantee`. `paymentDate` is a valid date-only `YYYY-MM-DD` string and `amount` is a finite positive USD number with at most two decimal places. Coverage dates are optional as a pair, valid date-only strings, with start <= end; no coverage period or 14-day interval is inferred. Notes are optional, trimmed, and limited to 2000 characters.

`/api/earnings-adjustments` supports GET (newest payment date first, ID breaks ties) and POST. `/:id` supports GET, PATCH, and DELETE, with the existing hexadecimal ObjectId validation and 404 for missing records. PATCH validates the resulting coverage pair, preserves omitted fields, and supports `null` to clear coverage dates or notes. Clearing coverage requires both dates to be removed together. Amount and payment date cannot be cleared. No Delivery migration or modifications occur.

## Endpoints

| Method and route | Behavior |
| --- | --- |
| `GET /api/health` | Returns `ok` after a MongoDB ping, or 503 if unavailable |
| `GET /api/merchants` | Lists merchants by name with `deliveryCount` |
| `GET /api/merchants/:id` | Gets one Merchant with `deliveryCount` |
| `POST /api/merchants` | Geocodes and creates a Merchant from `name`, `category`, `publicAddress`, `city` |
| `PATCH /api/merchants/:id` | Changes supplied metadata; re-geocodes only when `publicAddress` changes |
| `DELETE /api/merchants/:id` | Deletes an unused Merchant; returns 409 if any Delivery references it |
| `GET /api/deliveries` | Lists deliveries with filters and pagination |
| `GET /api/deliveries/:id` | Gets one delivery |
| `POST /api/deliveries` | Creates a delivery for an existing merchant |
| `PATCH /api/deliveries/:id` | Changes supplied fields; `null` clears optional payout, distance, duration, or notes |
| `DELETE /api/deliveries/:id` | Deletes a delivery and returns 204 |

The create and patch Delivery requests accept `platform`, `merchantId`, `pickedUpAt`, `payout`, `distanceMiles`, `deliveryDurationSeconds`, `notes`, and transient `destinationAddress` as applicable. They reject direct `destinationLocation` and other unknown fields. The backend geocodes and generalizes a supplied address before writing only `destinationLocation`. The History-oriented Delivery response exposes `hasDestinationLocation` but never exposes coordinates. Synthetic destination points may be inserted directly into an isolated test database for controlled index tests; the public API cannot write them directly.

Merchant list/detail responses include `deliveryCount`, derived from Delivery references, plus the public address and exact business point when available. Normal metadata edits preserve `location`; an address edit replaces both `publicAddress` and the exact point. Because Deliveries reference `merchantId`, an address edit is a correction to the pickup location for existing history. A moved store should be created as a separate Merchant. Deletion does not reassign or cascade-delete Deliveries.

`GET /api/deliveries` accepts:

- `search`: case-insensitive literal substring of merchant name.
- `category`: one of the four Merchant categories.
- `from` and `to`: ISO 8601 timestamps with timezone offsets. `from` is inclusive; `to` is exclusive.
- `sort`: `newest` (default), `oldest`, `payoutDesc`, `payoutAsc`, `distanceDesc`, or `distanceAsc`.
- `page`: positive integer, default 1.
- `pageSize`: integer from 1 to 100, default 20.

List responses contain `data` and `pagination` with `page`, `pageSize`, `total`, and `totalPages`. A malformed ID or request returns 400. A well-formed missing delivery returns 404. A missing referenced merchant returns 422. All API errors avoid echoing request contents or database errors.

## A.2.1 settlement completeness metadata

`EarningsAdjustmentDocument` adds only optional `sessionCoverageConfirmed?: boolean`. Legacy absence means unconfirmed; explicit false/true are accepted by the existing strict POST/PATCH schemas and returned through existing payment responses. Omitted PATCH preserves the flag; null and string coercion are rejected. The Payment modal sends the flag when manually changed or invalidated by platform correction. No defaults, automatic completeness inference, new collection, index, or migration are introduced. The flag never changes the actual received amount, A.0 reconciliation, or cash-basis earnings. It remains stored even if coverage dates are cleared or structural checks fail.

Coverage dates retain their inclusive ISO date meaning. Derived A.2.1 analysis resolves LA midnight boundaries and uses existing Delivery pickup times and explicit `sessionId` links; it stores no analytics results. `GET /api/efficiency/settlements` returns `{ data, limit: 20, totalSettlements, hasMore }` with newest-first settlement aggregates, confirmation/structural status, counts, rates, costs, and reasons. Output contains no Delivery IDs, notes or destination coordinates. Limits fail closed rather than truncating input cohorts; see [analytics model](analytics-model.md). No uniqueness constraint or automatic merging is applied to overlapping payments. A.2.2 audited and froze this local implementation.

## Verification data

Integration tests use a uniquely named temporary database on the DGI MongoDB service and delete it afterward. Test merchants use synthetic public-address tokens and coordinates returned by a mock geocoder. The tests do not contain customer addresses, real destination coordinates, or fabricated real delivery history.

## A.1 Session and vehicle data

```ts
interface DeliverySessionDocument {
  _id: ObjectId;
  startedAt: Date;
  endedAt: Date;
  strategy?: "wide_area_marathon" | "home_based_multi_order" | "eastvale_local_only" | "other";
  totalDrivenMiles?: number;
  taxEligibleBusinessMiles?: number;
  tripsOfferedByPlatform?: { uber_eats?: number; doordash?: number };
  notes?: string;
  associationIntegrity?: "pending"; // server-owned write/recovery guard
}
interface VehicleEconomicsProfile {
  _id: "primary";
  vehicleName: "2022 Tesla Model Y Long Range";
  energyCashCostPerMile: number;
  tireReplacementSetCost: number;
  expectedTireSetLifeMiles?: number;
  marginalDepreciationCostPerMile?: number;
}
interface VehicleTaxYearRecord {
  _id: number; // unique tax year, no duplicate year records
  taxYear: number;
  totalVehicleMiles: number;
  uberEatsBusinessMiles: number;
  realtorBusinessMiles?: number;
  otherBusinessMiles?: number;
  taxMethod: "standard_mileage";
}
```

Session input requires offset-aware ISO timestamps and `endedAt > startedAt`; UTC instants are stored as BSON Dates. `sessionDurationSeconds` is returned as `(end-start)/1000`, never persisted. Miles are optional finite nonnegative observations, with explicit zero valid. If both are provided, IRS eligible business miles cannot exceed total session miles. Missing miles remain absent. Strategy is optional per session; no year-based assignment or automatic reconstruction from Delivery timestamps occurs. Notes are trimmed and limited to 2000 characters.

Session POST/PATCH and GET list/detail support optional `tripsOfferedByPlatform`, manually observed Trips Offered counts keyed by the existing `uber_eats` and `doordash` platform identifiers. Each count must be a finite, nonnegative safe integer; strings, fractions, negatives, unsafe integers, and unknown keys are rejected. Zero is an observation, while an omitted platform is unknown. Both platforms may be recorded on the same Session, including Sessions with no linked Deliveries. Empty objects are omitted from persistence and responses. Legacy Sessions require no migration, and stored Session notes remain compatible with merged PATCH validation and are preserved when omitted.

For example, POST with the required timestamps and `"tripsOfferedByPlatform": { "uber_eats": 3, "doordash": 5 }` records both observations. PATCH `{"tripsOfferedByPlatform":{"uber_eats":0}}` updates only Uber Eats and preserves DoorDash; `{"tripsOfferedByPlatform":{"uber_eats":null}}` removes only Uber Eats; `{"tripsOfferedByPlatform":null}` removes all offer counts. PATCH omission preserves counts, and an empty nested PATCH object changes no observations. Removing the final count removes the entire field. POST does not accept null counts. These observations are independent of `deliveryIds` and are never inferred from completed work, payouts, duration, or settlements; they do not change efficiency, costs, taxes, or Prop 22 platform attribution.

History Add/Edit Session provides two optional Trips Offered inputs between strategy and mileage. Blank means unknown, explicit zero is retained, and only changed platform counts are sent on edit; clearing a recorded input sends that platform's `null`. History displays both platforms and uses `—` for missing observations. Session Notes is no longer shown or sent on create/edit, including `notes: null`; the backend retains legacy notes when omitted. Delivery Notes and Payment Notes are unchanged. Session duration does not establish either platform's online time.

`DeliveryDocument.sessionId?: ObjectId` is the sole persisted association and has a sparse query index. Existing unassociated deliveries remain valid. Session requests may supply distinct `deliveryIds` (maximum 500) to explicitly replace membership. Omission preserves links; `[]` unlinks all. Responses derive `deliveryIds` and safe `linkedDeliveries` summaries (ID, merchant ID, pickup instant) from Delivery references; they do not expose destination coordinates. A normal time/mileage edit preserves links even outside the edited interval. Deletion unlinks and retains Deliveries; deleted Deliveries cannot leave stale reverse arrays. Direct client assignment through Delivery POST/PATCH remains unsupported.

A.2.2 uses optional server-owned `associationIntegrity: "pending"` during Session writes and compensation. Clients cannot set it through strict request schemas. Recoverable failures restore prior Session fields and references; unrecovered changes retain the marker and fail complete revenue/rates/profit checks. Session DTOs expose the marker to support review. A marked Session PATCH without explicit `deliveryIds` returns 409; reviewed membership can be resubmitted (including `[]`) to finish the operation. Normal records need no migration or marker. No previous-membership journal is stored: a crash or persistent outage can require manual review. This is not a MongoDB transaction.

The single-process queue coordinates domain writes with multi-query analytics/Session reads. Payment PATCH read/merge/validation/write is serialized, preserving nested omission/clearing while preventing concurrent partial date edits from creating an invalid coverage pair. External database writers and other processes are outside this safeguard.

The vehicle profile's initial values are name above, energy cash cost `0`, and observed replacement-set cost `1600`; tire life and marginal depreciation are absent. Cost fields must be finite/nonnegative; tire life must be positive and produce a finite wear rate. Settings PATCH omission preserves values; `null` clears optional life/depreciation. Costs and coverage history are not linked to Prop 22, merchants, or customer destinations.

Annual miles must be finite/nonnegative; the sum of **known** purpose components cannot exceed total vehicle miles. There is no independently maintained business total: API sums components. It returns `knownBusinessMiles` for partial observations, and `reportedBusinessMiles`/`businessUsePercentage` only when Realtor and other purposes are also known. Zero total vehicle miles makes the percentage unavailable. Missing future Realtor/other miles are unknown, not zero. Annual PUT replaces the year's observations; omitted optional categories clear them. Years 2000–2100 are accepted.

Explicit idempotent initialization (`npm run data:init-a1` or History's initialize button) uses `$setOnInsert`: 2024 has 13,350 total/5,737 Uber Eats miles; 2025 has 11,549 total/2,310 Uber Eats miles. Both use Standard Mileage with Realtor/other miles explicitly zero. It preserves user edits and creates no Delivery/Session records. No migration or startup overwrite occurs.

| Route | Behavior |
| --- | --- |
| `GET /api/delivery-sessions` | Newest-first Session DTOs with derived links, duration, and current-profile vehicle-cost preview |
| `GET /api/delivery-sessions/:id` | One Session DTO; 404 if absent |
| `POST /api/delivery-sessions` | Create session, optionally link explicitly selected Deliveries; 201 |
| `PATCH /api/delivery-sessions/:id` | Validate merged observations; omitted fields/links preserved; `null` clears optional fields |
| `DELETE /api/delivery-sessions/:id` | Unlink all Deliveries and remove Session; 204 |
| `GET /api/vehicle-economics` | `{ data: profileOrNull, historicalMileage: derivedAnnualDtos }` |
| `POST /api/vehicle-economics/initialize` | Insert only missing confirmed profile/history; idempotent |
| `PATCH /api/vehicle-economics` | Update initialized singleton; 404 if not initialized |
| `PUT /api/vehicle-mileage/:taxYear` | Validate/replace year's annual observations; 201 create or 200 edit |

Malformed IDs/inputs return 400; unavailable selected Deliveries return 422; an association owned by another Session returns 409. Cost DTOs expose nullable `rates`, component `amounts`, `knownAndEstimatedCost`, `fullEconomicCost`, `missingComponents`, and `completeness` (`complete`, `partial`, `unavailable`). Computed estimates, percentages, and deductions are not stored.

## Optional official settlement observations (A.0)

The existing `earningsAdjustments` collection is extended, with no migration, competing collection, or new index:

```ts
{
  _id: ObjectId,
  type: "prop22_guarantee",
  paymentDate: string, // YYYY-MM-DD; date actual money was received
  amount: number, // positive USD, at most two decimals; authoritative receipt
  coverageStartDate?: string,
  coverageEndDate?: string,
  notes?: string,
  settlementDetails?: {
    engagedSeconds?: number, // nonnegative safe integer, official engaged time
    engagedMiles?: number, // nonnegative finite observation, not rounded in storage
    eligibleEarningsExcludingTips?: number, // nonnegative USD, at most two decimals
    reportedGuaranteedAmount?: number // nonnegative USD, at most two decimals
  }
}
```

Currency is bounded to a safe integer-cent range. Settlement zero is valid and differs from missing. Delivery duration and distance are manually recorded delivery observations; they do not substitute for official engaged time or miles. Delivery payouts are not used to derive eligible earnings. Tips do not enter the guarantee comparison. No statement files/screenshots, reconciliation output, expected amount, or other redundant calculations are persisted.

Coverage dates remain an inclusive pair of statement dates and may be equal. No automatic inference from payment date or timestamp conversion occurs. If a future calculation needs an exact window, interpret `[start date midnight, midnight after end date)` in `America/Los_Angeles`; Uber's actual cutoff hour may differ. A.0 does not allocate income over that window.

POST accepts optional `settlementDetails`; its fields cannot be null. PATCH omission preserves existing values. A nested partial object merges with its existing siblings; a field's `null` removes that field, and `settlementDetails: null` removes the entire object. Empty nested PATCH objects are rejected. The resulting document is validated before MongoDB dotted `$set`/`$unset` writes. Amount/date and original identity are preserved unless explicitly edited. Clearing all observations in the modal clears the object. Existing records with no details remain editable with blank controls.

GET list retains `{ data: [...] }`. GET detail, POST, and PATCH return `{ data, reconciliation }`. The derived result includes `method: "reported_guarantee"`, `status`, `receivedAdjustment`, nullable `expectedAdjustment`/`difference`, and `tolerance: 0.01`. Missing or unusable comparison inputs produce `insufficient_data`. A documented method identifies this calculation independently of any future sourced rate-based verification.

Uber statements supply the manually entered observations and receipts. No real statement is part of the repository or test fixtures.

## Historical Uber annual aggregates

`backend/src/uberAnnualSummary.ts` defines the strict Zod input and BSON document. Years are integers from 2000 through the most recently completed Los Angeles calendar year; current/future years fail. One collection stores annual/monthly observations together. `sources` has boolean `uberTaxSummary`, `form1099K`, `form1099NEC`; at least one source is required, and flags must agree with supplied source fields. A missing form remains absent. Optional annual trip/mile/financial fields support partial reports. No confidential metadata or arbitrary text is accepted at any nesting level.

`annual` supports completed trips, Online Miles, trip earnings before separately reported tips, tips, trip total, additional earnings, Gross Payment, Expenses/Fees/Tax and Net Payout. Optional service-fee/adjustment and OccAcc expense fields plus the optional incentives/miscellaneous/OccAcc additional breakdown preserve available categories. `expensesBreakdownComplete` and `additionalBreakdownComplete` are source-review assertions: only explicitly complete supplied components are subtotal-checked. Their omission means unknown breakdown coverage, not zero missing components. If a future report uses unsupported categories, retain its reported total, omit the incomplete breakdown/completeness assertion, and mark the subtotal check insufficient; do not reinterpret categories.

`taxForms` independently stores optional K Box 1a/payment transaction count and NEC Box 1. `monthlyActivity` contains at most 12 distinct month numbers (1–12), with independently optional completed trips, Online Miles and K gross transactions. Missing months are allowed and flagged insufficient for annual monthly-total reconciliation. Counts are nonnegative safe integers; miles are nonnegative finite safe-range values; monetary input must have at most two decimal places and safe integer cents. Source zeros survive. `importedAt` is a BSON Date, managed by the CLI, not a source field. Rates, checks and changes are never persisted.

Synthetic partial input (not personal financial history):

```json
{
  "year": 2022,
  "sources": { "uberTaxSummary": true, "form1099K": false, "form1099NEC": false },
  "annual": { "completedTrips": 12, "onlineMiles": 120, "grossPayment": 150, "expensesFeesTax": 24, "netPayout": 126 },
  "taxForms": {},
  "monthlyActivity": [{ "month": 1, "completedTrips": 0, "onlineMiles": 3 }]
}
```

`GET /api/uber-annual-summaries` exposes up to 20 completed years sorted descending, `hasMore`, and comparison records for adjacent available years. DTOs include `year`, `sources`, `annual`, `taxForms`, `monthlyActivity`, `metrics`, `monthlyGrossTransactionsPeak`, `reconciliation`; comparisons carry `fromYear`, `toYear`, `consecutiveYears` and metric changes. No document `_id`, `importedAt`, PDF paths or personal identifiers are returned. Empty data is valid; invalid stored records/DB failures yield a safe 503. POST/PATCH/DELETE are absent. Imports access only this collection, with insert-only year conflict protection and no migration of existing collections.

## Explicit local initialization and annual import

A fresh application database has no Merchant/Delivery history and imports nothing automatically. Add verified public merchants before entering deliveries. `npm run data:init-a1`, or History's **Initialize Missing Confirmed Records**, explicitly inserts only missing user-confirmed vehicle assumptions and annual mileage records. It preserves edits; it is not a generic synthetic-data seed. The [analytics model](analytics-model.md#a1-personal-session-economics) documents those assumptions.

Annual source PDFs stay outside the repository. After manual review, put **aggregate-only** JSON under Git-ignored `private-exports/uber-annual/`; omit names, addresses, tax/account identifiers and source paths. There is no runtime PDF upload/parser or automatic historical delivery reconstruction.

```sh
npm run db:status
npm run data:import-uber-annual -- --file private-exports/uber-annual/2024.json --dry-run
npm run data:import-uber-annual -- --file private-exports/uber-annual/2024.json --apply
```

The CLI requires exactly one mode and the existing **local** `MONGODB_URI` from `backend/.env`, using the fixed DGI database. Review dry-run reconciliation before applying. Apply is insert-only: identical observations return `already_imported`, changed observations for an existing year return `annual_conflict` without overwrite. JSON key/month order and import timestamps do not create a distinct report. No ArcGIS/OpenAI calls or unrelated-record initialization occur.

Missing fields/months remain unknown; financial equation mismatches block import, while documented monthly discrepancies remain warnings. Keep CLI reconciliation output private too. Conflicts require manual source review; no public annual write or automatic correction workflow is implemented. Schema and synthetic input are documented [above](#historical-uber-annual-aggregates).

## Multi-Platform Delivery Foundation

`DeliveryPlatform` is `"uber_eats" | "doordash"`, persisted as `platform` on Deliveries and existing `earningsAdjustments` records. New POSTs require an explicit valid platform; null, empty, missing and unknown values are rejected. Legacy absence is displayed as **Unknown**, never defaulted to Uber Eats. Unknown is not a persisted enum value. PATCH may omit platform to preserve it, including on legacy records, or explicitly assign/correct a known platform. No automatic migration or date/merchant-based classification occurs.

Delivery GET filtering accepts `platform=uber_eats`, `doordash`, or `unknown`; omission includes all. Unknown uses MongoDB `$exists: false`, excluding explicit null/corrupt values. It combines with merchant/category/date filters, sort, pagination and totals. Payment GET has the same validated platform choices and an independent History filter. A physical Merchant ID is shared across platforms; separate deliveries retain their own platform and identity.

Changing an existing Payment's platform always persists `sessionCoverageConfirmed: false`, even when the same PATCH supplies true. A subsequent explicit confirmation is required. Amount, dates, notes and official statement observations are preserved unless independently edited. Nested settlement PATCH omission/merge/null-clearing semantics remain intact. Delivery Notes were removed from the modal only; existing stored notes and the compatible API remain. Payment and Session notes remain editable.

Sessions have no platform field. Read-only settlement attribution uses all explicit linked Deliveries, including out-of-window pickups, and rejects incomplete, mixed or unknown associations. See the analytics model for completeness boundaries.

## Historical data provenance

**Recorded Sessions** have no `reconstruction` marker. This includes legacy rows and normal History adds, with no migration. **Reconstructed Sessions** have a server-owned marker with `runId`, `methodVersion` and an opaque `manifestRef` linking to the approved freeze and candidate. The `estimatedFields` object requires method descriptors for `startedAt`, `endedAt`, and `deliveryIds`, with confidence (`low`, `medium`, `high`, or `unknown`) where available. Stored estimated `totalDrivenMiles` additionally requires finite nonnegative `lowMiles` and `highMiles` containing the estimate. If driven mileage is unavailable, omit both the mileage value and its estimate. Membership is still stored only as `deliveries.sessionId`.

Session POST/PATCH reject `reconstruction`, including null and nested-key attempts. The existing Session read responses and PATCH result add optional `reconstruction.estimatedFields` and `reconstruction.manuallyEditedFields`; private run and manifest references stay server-side. A successful ordinary edit preserves the original field evidence and records actual changes to `startedAt`, `endedAt`, or `totalDrivenMiles` as manual edits. Current edited values remain unverified and original mileage bounds apply only to the historical estimate. Link changes retain the reconstructed membership classification. The existing pending marker and compensation continue to govern association integrity. History labels the source and separates edited or estimated values from unknowns.

### Historical settlement estimates

Each scenario references an existing `prop22_guarantee` Payment through a BSON ObjectId. A scenario has half-open hypothetical LA calendar dates (`coverageStartDate`, `coverageEndDateExclusive`), a `coverageScope` of `full_period` or `partial_period`, `coverageAssumptions`, a methodology `methodVersion`, `confidence`, and `limitations`. These dates are scenario assumptions. The Payment has its own inclusive statement dates.

Scenario `fields` may contain `estimatedEngagedSeconds`, `estimatedEngagedMiles`, `estimatedEligibleEarningsExcludingTips`, `modeledGuaranteeBenchmark`, and `reconciliationImpliedGuarantee`. An estimate contains `value`, `kind` (`estimated` or `hypothetical`), `method`, optional `confidence` and optional ordered `bounds` containing the value. Seconds are safe whole seconds. Numeric estimates must be finite and nonnegative. An absent field is unknown. Include an implied guarantee only with a scope-matched basis for the received adjustment and eligible earnings. An independent benchmark and a reconciliation-implied result are separate modeled values.

`GET /api/earnings-adjustments/:id/historical-settlement-scenarios` returns `{ data: [...] }`, sorted by run and scenario for the Payment, without MongoDB identifiers. Existing Payments with no estimates return an empty list. Malformed IDs return 400 and missing Payments return 404. The read is `Cache-Control: no-store`. No public scenario write route exists. Payment DELETE returns 409 when a scenario exists. Payment list, detail, statement reconciliation, PATCH and POST keep their existing contracts. The Payment Modal shows scenarios in a read-only section, with a warning for partial periods. Scenario fields are stored outside `settlementDetails` and the official `reportedGuaranteedAmount`.

### Separately authorized backfill

1. Review the private frozen approval manifests, validate their checksums and scope, and map approved candidate references and field methods to the server schemas. Keep raw evidence, source associations, and the manifest outside Git. Map approved scenario alternatives separately and omit unknown values. Omit modeled offers, strategy and tax mileage from Session import inputs.
2. Rehearse against a restored isolated archive. Stop application writers for a real maintenance run and capture a fresh backup and collection fingerprints. Ensure the scenario unique index, verify all Payment references, and check that candidate Session IDs are reserved and candidate Deliveries still match their expected before-images and are unlinked. Review a dry-run diff before any apply.
3. Maintain a private durable ledger with the batch, manifest checksums, preassigned Session IDs, candidate keys, verified before-images, scenario keys, and per-write progress. Stage Sessions as pending, claim only eligible unlinked Deliveries, and verify membership before clearing pending. Persist validated scenarios through the controlled insertion path. On duplicate scenario keys, compare the stored data before accepting a retry. Treat unexpected changes as conflicts.
4. Verify that Delivery facts, protected links, official Payments, and recorded history match the reviewed before-images and expected diff. Rehearse interrupted apply, retry, and rollback using that same ledger. Roll back only batch-created documents and the links recorded for that batch, with before-image checks. Retain a reviewed archive and rollback result before restarting writers.

The application has no backfill CLI, startup import, evidence-promotion workflow, or durable maintenance ledger. MongoDB's compound index enforces scenario uniqueness. The controlled insert helper validates the parent; Payment DELETE checks child references under the application coordinator. Imports and other direct writes require maintenance exclusivity because the standalone database has no cross-collection foreign keys or transactions.
