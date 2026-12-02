# Decision Intelligence demo

A driver can ask one of three questions about recent recorded work. Each answer connects an observation to a measurable next step, with the figures, time window and coverage available for inspection.

| Scenario and request ID | Approved question | What to inspect |
| --- | --- | --- |
| Operations · `platform_time_allocation` | How should I split my delivery time between Uber Eats and DoorDash next week? | Paired offer counts and actual exposure needed for a balanced weekday experiment |
| Economics · `profitability_diagnosis` | Why am I earning more but becoming less profitable? | Whether the premise holds across two matched periods, and which inputs support a follow-up |
| Geospatial · `localized_delivery_strategy` | How can I reduce unnecessary driving without sacrificing delivery earnings? | Public pickup clusters and separately measured session benchmarks for a local pilot |

## From evidence to recommendation

```mermaid
flowchart TD
    dashboard["Dashboard · three scenario IDs"] --> route["POST /api/ai/insights"]
    route --> snapshot["Coordinated read · fixed Los Angeles periods"]
    mongo[("MongoDB")] --> snapshot
    snapshot --> evidence["Immutable snapshot · domain calculations and claim choices"]
    evidence --> provider["Responses client · scenario-specific read-only tools"]
    provider --> validate["Validate claim, evidence IDs and action eligibility"]
    validate --> view["Insight, experiment and supporting chart"]
    evidence --> fallback["Deterministic summary on provider or selection failure"]
    snapshot --> map["Browser-only public pickup overlay"]
```

The server reads once and releases the coordinator before asking the provider to select a supported claim and action. Optional tools use that same snapshot. The server checks the returned claim, uncertainty, references and action parameters together. It renders the accepted text, chart, crossover schedule or pilot guardrails. The dashboard validates the envelope and lets the driver choose whether to focus the pickup map.

**Synthetic economics example.** In the evaluation fixture, two earlier one-hour sessions earn $25 each with 10 driven miles per session. Three recent one-hour sessions earn $20 each with 30 driven miles per session. At $0.50 modeled cost per mile, total recorded payout rises from $50 to $60 while modeled profit per session hour falls from $20 to $5. Changing only recent payout to $100 per session reverses the profit finding. Removing depreciation leaves full economic profit unknown.

## Local walkthrough

Use the repository Node version and installed workspace dependencies. The E2E backend starts its own disposable MongoDB. The frontend uses the synthetic ArcGIS adapter. From the repository root, start these commands in separate terminals.

```sh
npm run e2e:backend
```

```sh
npm run e2e:frontend
```

Load the scripted browser fixture. It uses its own March 8 clock and different synthetic records from the economics example above.

```sh
curl -fsS -X POST http://127.0.0.1:4310/__e2e/insights/scripted
```

Open [the local dashboard](http://127.0.0.1:4311/dashboard). Select each question and choose **Generate insight**. Expand **Evidence details**. For Operations, inspect the five weekdays and the two time windows. For Economics, compare the previous and recent values and read the premise check. For Geospatial, compare pickup payout per recorded delivery mile with the session-level payout floor and mileage cap. Use **Focus recommended pickup area** to inspect the synthetic overlay.

To demonstrate incomplete costs and provider failure, reset the synthetic server first, then select Economics and generate again.

```sh
curl -fsS -X POST http://127.0.0.1:4310/__e2e/reset
curl -fsS -X POST http://127.0.0.1:4310/__e2e/insights/provider-failure
```

A failed provider, missing key or rejected selection returns a labeled data summary with available evidence and a null recommendation. Evidence capture failure returns HTTP 503 with unavailable data. Canceling a request aborts pending work and suppresses its response. Stop both demo processes with Ctrl-C.

## Interpretation limits

The recent scope covers 28 complete Los Angeles calendar days. Economics compares the preceding 28 days using the same current vehicle assumptions. Missing links, mileage or costs limit interpretation. Manually recorded offers lack platform online exposure, and unrecorded work remains unknown. Public pickup cells describe observed deliveries. Whole-session mileage and costs have no per-cell attribution. A pilot tests a hypothesis about future work.

The scripted demo exercises the application using predetermined selections. For offline gates, the review rubric and the separately approved live smoke procedure, see [AI evaluation](ai-evaluation.md).
