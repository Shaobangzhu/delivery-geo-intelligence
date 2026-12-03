# Residential destination privacy model

## Public pickup locations versus private destinations

A Merchant is one physical **public business** pickup location. Its verified `publicAddress` and exact stored-geocoded GeoJSON `location` may be persisted and displayed. Merchant points are not rounded by destination privacy rules. Two stores with the same brand name remain separate records with separate IDs.

A Delivery destination is a private residential location. Its raw address is transient request input; the exact geocoder point is transient process data. Only a generalized `destinationLocation` is persisted. Delivery responses do not expose the address or point. The two geocoding workflows share only the lower-level stored ArcGIS lookup and remain separate after it returns an exact point.

The destination address is transient form input. The backend passes it to ArcGIS stored geocoding, obtains an exact coordinate in memory, reduces coordinate precision, and persists only the resulting GeoJSON Point. Neither `destinationAddress` nor the exact residential geocoder coordinate is a MongoDB field. Delivery API responses expose only `hasDestinationLocation`, not an address or coordinates. The application does not log request bodies, ArcGIS payloads, or provider error text.

```text
transient address → Express → ArcGIS stored geocode → exact coordinate in memory
                                                    ↓
                                         deterministic rounding
                                                    ↓
                                   generalized GeoJSON Point → MongoDB
```

## Coordinate reduction

`DESTINATION_COORDINATE_DECIMALS` controls rounding of WGS84 longitude and latitude to 0, 1, or 2 decimal places. The default is 2. At approximately 34° north, two decimal places form cells about 0.9 km east-west by 1.1 km north-south; rounding can move a point by roughly half a cell on each axis. These are approximations, not a fixed-radius privacy guarantee. Lower settings are coarser. The operation is a pure, deterministic function: the same input and setting produce the same point.

Precision reduction is **not guaranteed anonymity**. Repeated observations, sparse areas, or other information can still reveal patterns. Destination visualization avoids individual destination points and popups.

Changing the precision setting affects new or replaced destinations only; existing stored points are not recalculated automatically.

## Boundaries and limitations

- The private ArcGIS key is read only by the backend from `ARCGIS_GEOCODING_API_KEY`.
- Merchant public address corrections change the pickup point associated with every historical Delivery referencing that Merchant ID. A moved store should be recorded as a new Merchant; temporal Merchant location history is not implemented.
- The address is sent to ArcGIS over HTTPS in a POST body. ArcGIS necessarily receives it to geocode; it is not stored by this application's database or application logs.
- Exact coordinates and address strings exist briefly in process memory during the request; JavaScript does not provide a reliable memory-wipe guarantee.
- API writes reject direct `destinationLocation` input. The only application write path for a destination is geocode and generalize.
- Error responses do not include the address, provider response, or key.
- The dedicated destination heatmap API returns only grouped, persisted generalized coordinates and counts needed for heatmap rendering. It does not return addresses, exact geocoder results, delivery IDs, or per-delivery details. These generalized coordinates are transport data for ArcGIS, never a coordinate readout or list in the interface.
- Destination mode uses a heatmap-only layer with popups and individual point rendering disabled. Switching into this mode closes an open merchant popup and hides the public merchant layer. Time and category changes replace destination cells rather than keeping a previous filter's locations visible.
- Free-text notes must not be used for customer addresses or other private location details; this boundary concerns the dedicated destination field and cannot classify every possible free-text note.

No real address, exact residential coordinate, or fabricated delivery history is included in code, tests, or documentation.

## Decision Intelligence data boundary

The dashboard submits a fixed scenario ID. The server projects a snapshot into bounded aggregates and server-authored choices. Provider requests exclude record notes, addresses, identifiers, pickup geometry and destination points. Optional tools read that snapshot. Public pickup geometry travels separately to the browser. The backend keeps the API key private, requests provider storage off and records allowlisted diagnostics. The browser can cancel outstanding work. Provider-side retention and charges depend on the provider. [Decision workflow](ai-v1-demo.md) · [Privacy evaluation](ai-evaluation.md).

## Private historical Uber statements

Original PDFs remain in private local storage. Reviewed aggregate-only JSON is ignored under `private-exports/uber-annual/`; public fixtures/docs use synthetic financial values. The strict annual schema rejects legal/home identifiers, masked/unmasked TINs, account numbers, PDF contents/paths and arbitrary source text. MongoDB retains only source availability, operational/financial annual and monthly observations and an internal import time. Read DTOs exclude IDs/import timestamps and fail safely if stored records contain unsupported fields.

Import does not invoke ArcGIS or OpenAI and writes only `uberAnnualSummaries`. History loading likewise makes no AI calls. The V1 decision scenarios exclude historical annual statements. Human-readable CLI discrepancy amounts are private financial output: do not commit captured logs/screenshots. Annual statements never create historical GIS or individual delivery records. Existing residential-address/geocode/generalization boundaries remain unchanged.

## User-configured Home reference boundary

Home is a deliberate exact reference for a local/private instance, separate from delivery destinations. Optional `VITE_DGI_HOME_LONGITUDE` and `VITE_DGI_HOME_LATITUDE` belong only in a Git-ignored local frontend environment file; committed examples are empty. A one-time setup may send the supplied address to ArcGIS stored geocoding using the existing private backend credential, keeping address/result processing out of logs and never exposing that credential to React. Only the validated coordinate pair is retained in the ignored frontend file; there is no geocoding-on-load, Express endpoint or MongoDB write.

The existing MapView owns one graphics-overlay house marker, independent of Merchant and Destination FeatureLayers, map weights, analytics, financial/efficiency calculations and AI tools/evidence. Its only attribute is the generic Home label, with no popup or address tooltip. Filter changes do not recreate it; normal MapView destruction cleans up the overlay. Missing or invalid configuration creates no marker and no guessed fallback.

**This point is not generalized and is not secret from application viewers.** Vite substitutes local `VITE_` values into browser-accessible assets, and map geometry exposes the exact location to browser inspection. Git ignore protects the repository only. Keep this configuration local/private; remove both values and rebuild before publishing a shared/public application. Do not commit configured build artifacts or screenshots revealing the point. This explicit reference does not change residential destination geocode/generalize/discard rules. No real home address or coordinate is included in public source, fixtures, example environment files or documentation.

## Provider observability

The backend now retains a bounded, process-local allowlist of provider operation categories, completion timestamps, durations, sanitized outcomes and numeric AI usage. It never retains command/reply/error objects, namespaces, addresses, coordinates, prompts, responses, credentials or full URLs. System APIs expose aggregate snapshots only. Metrics expire after 24 hours, may be incomplete after capacity eviction, and reset on restart. MongoDB status uses a bounded local ping; system APIs never probe paid ArcGIS or OpenAI endpoints. Browser Maps SDK observations remain separate. See [Observability contracts and privacy](observability.md).

## Platform metadata

Platform values are bounded enums, not customer information. History adds platform labels and independent filters without exposing destination addresses or coordinates. Removing Delivery Notes from its form does not erase stored notes; Payment and Session notes remain supported. AI receives only projected aggregate metadata, validated platforms and bounded integrity reasons, never those notes or raw Delivery/Session records.

## Historical backfill evidence

Keep the frozen manifests, actual candidate/payment references, raw source records, and apply/rollback ledger under Git-ignored private storage. Session DTOs expose display provenance and estimates without the private manifest reference. Scenario descriptions and method labels are visible in the local History modal and should contain only the assumptions needed to understand the estimate. Keep source notes, identities, locations, private receipt records, bank details and raw evidence in the private ledger. AI V1 consumes neither reconstructed Session evidence nor historical settlement scenarios. Tests and local QEP evidence use synthetic records. [Historical data provenance](data-model.md#historical-data-provenance).
