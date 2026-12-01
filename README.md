# Delivery Geo Intelligence

[![CI](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/workflows/ci.yml)

Explore **personally recorded last-mile delivery activity** through maps, earnings, operating efficiency, and an optional evidence-grounded AI analyst. DGI is a local full-stack application built around a convenience sample, so its maps and rankings describe recorded activity rather than market-wide demand.

**MERN + TypeScript** · React 19 · Node.js / Express · MongoDB native driver · ArcGIS · optional agentic AI (OpenAI Responses) · quality-gated CI

[CI runs](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/workflows/ci.yml) · [Quality Engineering Platform (QEP)](https://github.com/Shaobangzhu/quality-engineering-platform) · [Quick start](#quick-start) · [Engineering docs](#engineering-docs)

Multi-platform History supports Uber Eats and DoorDash Deliveries and Prop 22 payments. New records require platform; legacy records remain Unknown until explicitly corrected. Settlement analysis requires exclusive Session attribution; Dashboard cash earnings remain an all-platform aggregate. See [data contracts](docs/data-model.md#multi-platform-delivery-foundation) and [settlement boundaries](docs/analytics-model.md#platform-specific-settlement-boundaries).

## Application preview

### Dashboard

![Dashboard with synthetic delivery totals, earnings, filters, charts, and the offline map panel](docs/images/dashboard-synthetic.png)

_The Dashboard demo highlights the Merchant Diversity view for the 2026 year-to-date period, displaying 84 recorded deliveries, 21 unique merchants, 43 observed destination areas, and $1,127.99 in total earnings. Interactive map markers, merchant category distribution, pickup activity trends, and merchant rankings demonstrate the platform's geospatial analytics capabilities._

### History

![History page listing three synthetic deliveries and one synthetic Prop 22 payment](docs/images/history-synthetic.png)

_Three synthetic delivery records and one synthetic Prop 22 payment demonstrate the list and entry controls._

### Merchants

![Merchants page listing two synthetic public pickup locations](docs/images/merchants-synthetic.png)

_Two synthetic public pickup locations demonstrate merchant search and management._

### Data & Settings

![Data & Settings page showing synthetic MongoDB health and unverified browser and provider states](docs/images/settings-synthetic.png)

_The Dashboard, History, and Merchants captures were taken November 1, 2026 in isolated Chromium at 1200 × 820; this Settings capture was taken October 25, 2026. All use synthetic E2E fixtures, a local Express API and disposable MongoDB, an offline ArcGIS SDK adapter, injected geocoding, and no OpenAI configuration. They contain no personal records or Home coordinates. No capture verifies live ArcGIS rendering or connectivity. [Capture boundaries](docs/e2e-testing.md#readme-showcase-screenshots)._

## MERN architecture

```mermaid
flowchart LR
  User["Observer"] --> React["React 19<br/>TypeScript + Vite"]
  subgraph Browser["Browser"]
    React --> Maps["ArcGIS Maps SDK"]
  end
  subgraph Server["Node.js backend"]
    API["Express + Zod API"] --> Analyst["Optional AI analyst"]
    Analyst --> Services["Read-only domain services"]
  end
  React --> API
  API --> Mongo[(MongoDB)]
  API --> Geocoder["ArcGIS geocoding"]
  Mongo -- "read aggregates" --> Services
  Analyst <--> OpenAI["OpenAI Responses API"]
```

React owns interaction and browser maps; Express validates requests and owns persistence, geocoding, analytics, and optional AI orchestration.

| Layer                       | Responsibility                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| **React + TypeScript**      | Four routed pages, forms, charts, browser ArcGIS map lifecycle.                            |
| **Node.js + Express + Zod** | Validated HTTP API, business rules, provider boundaries, read-only analytics and AI tools. |
| **MongoDB native driver**   | Merchant, delivery, settlement, session, vehicle, and annual records; no Mongoose layer.   |
| **ArcGIS**                  | Browser Maps SDK for visualization; separate backend geocoding for submitted locations.    |
| **OpenAI Responses API**    | Optional analyst invoked by an explicit user question.                                     |

The frontend and backend run locally on the host; Docker Compose starts MongoDB only. The application has no public hosting or multi-user authentication. [Architecture and API](docs/architecture.md) · [Data model](docs/data-model.md).

## Product at a glance

```mermaid
flowchart LR
  App["DGI application"] --> Dashboard["Dashboard<br/>Analytics · maps<br/>Efficiency · Ask DGI"]
  App --> History["History<br/>Deliveries · Prop 22<br/>Sessions · vehicle costs"]
  App --> Merchants["Merchants<br/>Pickup records<br/>Public geocoding"]
  App --> Settings["Data & Settings<br/>Provider health<br/>Requests · AI usage"]
```

The four routes let one observer record work, inspect its geographic and economic patterns, manage public pickup locations, and inspect observed dependency health.

- **Dashboard** (`/dashboard`) filters recorded deliveries by period and category, then shows earnings, rankings, maps, efficiency, and Ask DGI.
- **History** (`/history`) maintains deliveries, Prop 22 receipts, linked work sessions, vehicle assumptions, and independent annual statements.
- **Merchants** (`/merchants`) manages public pickup locations and geocodes their addresses on the backend.
- **Data & Settings** (`/settings`) shows backend and browser-session observations over 1h/24h windows; refresh makes no paid-provider probe.

Missing earnings, time, mileage, and settlement links stay unknown until recorded. Cash receipts, work periods, and annual statements have separate accounting scopes. [Analytics rules](docs/analytics-model.md) · [Page behavior](docs/dashboard.md) · [Settings contract](docs/data-settings.md).

## How data becomes insight

```mermaid
flowchart LR
  Action["Record a delivery"] --> Form["React History form"]
  Form --> Post["POST /api/deliveries"]
  Post --> Validate["Zod validation"]
  Validate --> Save["MongoDB delivery"]
  Save --> Open["Open Dashboard"] --> Get["GET /api/dashboard"]
  Get --> Compute["Deterministic analytics"]
  Compute --> View["React Dashboard"]
```

The observer enters records explicitly; a later Dashboard read derives summaries from saved data rather than persisting AI-generated metrics or importing delivery-platform activity automatically.

The backend computes calendar-filtered delivery totals, settlement-aware completeness, and session or vehicle economics with defined cohorts and denominators. A destination entered with a delivery also passes through the separate privacy flow below. [Analytics model](docs/analytics-model.md) · [HTTP and collections](docs/data-model.md).

## Geospatial intelligence and privacy

```mermaid
flowchart TB
  subgraph Public["Public merchant pickup"]
    direction LR
    Merchant["Enter merchant"] --> MGeo["Backend geocode"] --> MCheck["Validate point"] --> MStore["Store public point"] --> Pickup["Pickup activity map"]
  end
  subgraph Private["Private delivery destination"]
    direction LR
    Delivery["Enter destination"] --> DGeo["Backend geocode"] --> Reduce["Generalize coordinates"] --> DStore["Store reduced point"] --> Heatmap["Aggregate heatmap"]
    Reduce -.-> Discard["Discard raw address<br/>and exact result"]
  end
```

Public business pickup coordinates remain precise; submitted destination addresses and exact geocodes are transient, while only generalized destination points are saved for aggregate mapping.

The geocoder validates WGS84 results before storage. Generalization reduces spatial precision, **not** the risk of identifying a sparse observation; no private Home coordinates belong in shared builds or screenshots. Browser and backend ArcGIS keys have separate roles. [Geocoding contract](docs/geocoding.md) · [Privacy model](docs/privacy-model.md).

## Evidence-grounded AI analyst

```mermaid
flowchart TD
  Question["Submit Ask DGI question"] --> ValidateAI["Express validates request"] --> Responses["OpenAI Responses API"]
  Responses --> Calls["Bounded Tool Calling"] --> Tools["Read-only tools"] --> Analytics["Deterministic analytics"]
  Data[(MongoDB)] -- "read results" --> Analytics --> Privacy["Aggregate privacy projection"] --> Evidence["Evidence facts + provenance"] --> Responses
  Responses --> Structured["Structured output"] --> Grounding["Server evidence grounding"] --> Answer["Displayed answer"]
  Evidence --> Grounding
```

After explicit submission, bounded model tool calls retrieve projected aggregates; the server validates selected fact IDs and renders its own values and provenance in the answer.

Seven strict tools cover activity, delivery and session efficiency, strategies, settlements, data quality, and independent annual summaries. The model cannot write records or issue arbitrary database queries. Requests omit stored notes, addresses, and coordinates, but the submitted question reaches OpenAI; avoid putting private information in it. Analytics work without an AI key. The offline scripted evaluation checks orchestration and grounding, not live-model accuracy. [AI implementation](docs/architecture.md#ai-tool-and-http-reference) · [Evaluation limits](docs/ai-evaluation.md) · [AI privacy](docs/privacy-model.md#prompt-b-ai-explanation-data-boundary).

## Quality engineering

```mermaid
flowchart TB
  Change["Code change / PR"] --> CI["GitHub Actions CI"]
  CI --> Static["ESLint · TypeScript<br/>Production build"]
  CI --> Tests["Backend + frontend tests<br/>MongoDB integration"]
  CI --> Policy["Security<br/>Offline AI evaluation"]
  CI --> EndToEnd["Chromium E2E"]
  CI --> Coverage["Coverage floors"]
  Static --> Gate["Aggregate Quality gate"]
  Tests --> Gate
  Policy --> Gate
  Coverage --> Gate
  Coverage --> Evidence
  EndToEnd --> Gate
  Tests --> Evidence["Audited Allure evidence and JUnit"]
  EndToEnd --> Evidence
  Evidence --> Gate
  Evidence -.-> QEP["QEP unified reports, history and verification"]
  QEP --> Site["QEP static report hosting"]
```

The CI workflow runs for PRs to `main`, pushes to `main`, and manual dispatch. It uses isolated MongoDB data and mocked provider boundaries. DGI produces audited raw Allure results and JUnit artifacts and independently enforces the Quality gate. QEP owns unified Allure report generation, history, verification, and static hosting. [CI details](docs/ci.md) · [Evidence and reporting](docs/allure-reporting.md).

### Verified quality evidence

**DGI hosted CI, November 30, 2026.** After PR #25 merged, **12 of 12 jobs passed**, including the **Quality gate**. The reporting job recorded **991 audited test executions** with `partial=false`. The total counts executions across unit, integration, coverage, and Chromium E2E batches. Overlap between unit and coverage batches means the number of unique logical test cases is lower. [PR #25](https://github.com/Shaobangzhu/delivery-geo-intelligence/pull/25) · [Post-merge CI run](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/runs/46500970416).

**Accepted QEP report for INFRA-04.7.** The report covers three selected unit suites and records **511 passing cases** across DGI backend (**171**), DGI frontend (**257**), and CLU (**83**). The broader hosted CI evidence above covers DGI's own CI batches. [Report scope](docs/allure-reporting.md#infra-047-acceptance) · [Historical coverage and audit context](docs/quality-architecture.md).

## Quick start

Use Node **22.23.4** from `.nvmrc`, npm **10.9.0**, and Docker Desktop/Compose. Run these commands at the repository root, preferably outside a cloud-synced folder:

```sh
nvm use
npm ci
cp .env.example .env
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Set private local configuration before starting:

| File            | Required values                                                                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.env`          | `DGI_MONGO_ROOT_USERNAME` and a private `DGI_MONGO_ROOT_PASSWORD` for Compose.                                                                                                                            |
| `backend/.env`  | `MONGODB_URI` using those credentials, loopback port 27017, database `delivery_geo_intelligence`, and `authSource=admin`; URL-encode password characters. Set `ARCGIS_GEOCODING_API_KEY` for the backend. |
| `frontend/.env` | Set a separate browser-consumed `VITE_ARCGIS_API_KEY`. Keep optional Home coordinates empty in shared builds.                                                                                             |

`OPENAI_API_KEY` is optional in `backend/.env`; `OPENAI_MODEL` defaults to `gpt-4.1-mini`. The backend needs its geocoding credential at startup. Browser `VITE_` variables are visible to clients, so never place the backend key there. Default backend port is 3000; the frontend uses 5173.

```sh
npm run db:up            # MongoDB only; wait for its healthcheck
npm run dev:backend      # terminal 1
npm run dev:frontend     # terminal 2
```

Open [127.0.0.1:5173](http://127.0.0.1:5173), add a verified public merchant, then enter your own deliveries in History. Startup creates indexes, not delivery history. [Explicit initialization and imports](docs/data-model.md#explicit-local-initialization-and-annual-import).

### Run quality checks without application credentials

```sh
npm run quality:check    # lint, types, credential-free build, coverage, offline AI, floors
npm run security:check   # production and full dependency-tree audits
npx playwright install --only-shell chromium
npm run test:e2e         # offline servers and synthetic MongoDB
npm run allure:verify    # isolated adapter, integrity, and privacy probes
npm run quality:demo     # prove a backend regression and recovery in a disposable copy
```

The E2E command uses disposable MongoDB data and injected provider responses. Package, browser, and test MongoDB binary downloads may need network access. `security:check` and Chromium E2E run separately from `quality:check`. `allure:test` runs all three test layers and summarizes audited evidence. `allure:clean` clears local Allure evidence outputs. Node 22 uses Allure's native backend reporter-only mode. [Local and CI commands](docs/quality-engineering.md) · [E2E isolation](docs/e2e-testing.md) · [Allure commands](docs/allure-reporting.md).

## Engineering docs

| Topic                      | Deep dive                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MERN architecture and data | [System/API](docs/architecture.md) · [Collections and endpoints](docs/data-model.md)                                                                                        |
| Analytics and GIS          | [Dashboard](docs/dashboard.md) · [Accounting and completeness](docs/analytics-model.md) · [Geocoding](docs/geocoding.md)                                                    |
| Privacy and operations     | [Privacy model](docs/privacy-model.md) · [Provider observations](docs/observability.md) · [Data & Settings](docs/data-settings.md)                                          |
| AI                         | [Tools and API](docs/architecture.md#ai-tool-and-http-reference) · [Offline evaluation](docs/ai-evaluation.md)                                                              |
| Quality and CI             | [Quality baseline](docs/quality-engineering.md) · [Reliability tests](docs/reliability-testing.md) · [CI gate](docs/ci.md) · [Gate failure demo](docs/quality-gate-demo.md) |
| Reporting                  | [Audited Allure evidence and QEP consumption](docs/allure-reporting.md)                                                             |

## Scope and limits

- **Local proof of concept:** The application has one Express process and local MongoDB. Multi-user authentication, distributed coordination, production application hosting, and scale testing are outside the demonstrated scope.
- **Convenience sample:** Recorded deliveries do not represent overall demand. Missing values stay unknown; delivery, session, settlement, and annual measures have different time and accounting bases.
- **Geography:** Reduced coordinate precision is not anonymization. Sparse observations and browser-visible optional Home settings still need care.
- **Validation:** CI does not prove live ArcGIS/OpenAI availability, WebGL behavior, model accuracy, or a historical flakiness rate. Process-local provider metrics reset on restart.

DGI is an independent portfolio project with no claimed affiliation with delivery platforms or map providers.
