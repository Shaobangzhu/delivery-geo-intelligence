# DGI project guide

[Portfolio overview](../README.md) · [Documentation index](README.md)

This guide contains the implementation, setup and operating detail previously on the repository homepage. The current application uses React, Express and MongoDB. For the accepted December 1, 2026 seven-suite QEP snapshot, see [reporting evidence](allure-reporting.md#qep-v1-extended-evidence-december-1-2026); older results below remain dated historical records.

## Product context

DGI explores personally recorded last-mile delivery activity through maps, earnings, operating efficiency and an optional evidence-grounded AI analyst. It is a local application built around a convenience sample; maps and rankings describe recorded activity rather than market-wide demand.

Multi-platform History supports Uber Eats and DoorDash Deliveries and Prop 22 payments. New records require a platform; legacy records remain Unknown until explicitly corrected. Settlement analysis requires exclusive Session attribution; Dashboard cash earnings remain an all-platform aggregate. See [data contracts](data-model.md#multi-platform-delivery-foundation) and [settlement boundaries](analytics-model.md#platform-specific-settlement-boundaries).

## MERN architecture

```mermaid
flowchart LR
  User["Observer"] --> React["React 19 · TypeScript + Vite"]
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

The frontend and backend run locally on the host; Docker Compose starts MongoDB only. The application has no public hosting or multi-user authentication. [Architecture and API](architecture.md) · [Data model](data-model.md).

## Product at a glance

```mermaid
flowchart LR
  App["DGI application"] --> Dashboard["Dashboard · Analytics · maps · Efficiency · Ask DGI"]
  App --> History["History · Deliveries · Prop 22 · Sessions · vehicle costs"]
  App --> Merchants["Merchants · Pickup records · Public geocoding"]
  App --> Settings["Data & Settings · Provider health · Requests · AI usage"]
```

The four routes let one observer record work, inspect its geographic and economic patterns, manage public pickup locations, and inspect observed dependency health.

- **Dashboard** (`/dashboard`) filters recorded deliveries by period and category, then shows earnings, rankings, maps, efficiency, and Ask DGI.
- **History** (`/history`) maintains deliveries, Prop 22 receipts, linked work sessions, vehicle assumptions, and independent annual statements.
- **Merchants** (`/merchants`) manages public pickup locations and geocodes their addresses on the backend.
- **Data & Settings** (`/settings`) shows backend and browser-session observations over 1h/24h windows; refresh makes no paid-provider probe.

Missing earnings, time, mileage, and settlement links stay unknown until recorded. Cash receipts, work periods, and annual statements have separate accounting scopes. [Analytics rules](analytics-model.md) · [Page behavior](dashboard.md) · [Settings contract](data-settings.md).

## How data becomes insight

```mermaid
flowchart TD
  Action["Record a delivery"] --> Form["React History form"]
  Form --> Post["POST /api/deliveries"]
  Post --> Validate["Zod validation"]
  Validate --> Save["MongoDB delivery"]
  Save --> Open["Open Dashboard"] --> Get["GET /api/dashboard"]
  Get --> Compute["Deterministic analytics"]
  Compute --> View["React Dashboard"]
```

The observer enters records explicitly; a later Dashboard read derives summaries from saved data rather than persisting AI-generated metrics or importing delivery-platform activity automatically.

The backend computes calendar-filtered delivery totals, settlement-aware completeness, and session or vehicle economics with defined cohorts and denominators. A destination entered with a delivery also passes through the separate privacy flow below. [Analytics model](analytics-model.md) · [HTTP and collections](data-model.md).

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
    Reduce -.-> Discard["Discard raw address · and exact result"]
  end
```

Public business pickup coordinates remain precise; submitted destination addresses and exact geocodes are transient, while only generalized destination points are saved for aggregate mapping.

The geocoder validates WGS84 results before storage. Generalization reduces spatial precision, **not** the risk of identifying a sparse observation; no private Home coordinates belong in shared builds or screenshots. Browser and backend ArcGIS keys have separate roles. [Geocoding contract](geocoding.md) · [Privacy model](privacy-model.md).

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

Seven strict tools cover activity, delivery and session efficiency, strategies, settlements, data quality, and independent annual summaries. The model cannot write records or issue arbitrary database queries. Requests omit stored notes, addresses, and coordinates, but the submitted question reaches OpenAI; avoid putting private information in it. Analytics work without an AI key. The offline scripted evaluation checks orchestration and grounding, not live-model accuracy. [AI implementation](architecture.md#ai-tool-and-http-reference) · [Evaluation limits](ai-evaluation.md) · [AI privacy](privacy-model.md#prompt-b-ai-explanation-data-boundary).

## Quality engineering

```mermaid
flowchart TB
  Change["Code change / PR"] --> CI["GitHub Actions CI"]
  CI --> Static["ESLint · TypeScript · Production build"]
  CI --> Tests["Backend + frontend tests · MongoDB integration"]
  CI --> Policy["Security · Offline AI evaluation"]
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

The CI workflow runs for PRs to `main`, pushes to `main`, and manual dispatch. It uses isolated MongoDB data and mocked provider boundaries. DGI produces audited raw Allure results and JUnit artifacts and independently enforces the Quality gate. QEP owns unified Allure report generation, history, verification, and static hosting. [CI details](ci.md) · [Evidence and reporting](allure-reporting.md).

### Verified quality evidence

**DGI hosted CI, November 30, 2026.** After PR #25 merged, **12 of 12 jobs passed**, including the **Quality gate**. The reporting job recorded **991 audited test executions** with `partial=false`. The total counts executions across unit, integration, coverage, and Chromium E2E batches. Overlap between unit and coverage batches means the number of unique logical test cases is lower. [PR #25](https://github.com/Shaobangzhu/delivery-geo-intelligence/pull/25) · [Post-merge CI run](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/runs/46500970416).

**Historical QEP report for INFRA-04.7 (November 30, 2026).** That earlier report covers three selected unit suites and records **511 passing cases** across DGI backend (**171**), DGI frontend (**257**), and CLU (**83**). The broader hosted CI evidence above covers DGI's own CI batches. [Historical report scope](allure-reporting.md#infra-047-acceptance) · [Historical coverage and audit context](quality-architecture.md).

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

Open [127.0.0.1:5173](http://127.0.0.1:5173), add a verified public merchant, then enter your own deliveries in History. Startup creates indexes, not delivery history. [Explicit initialization and imports](data-model.md#explicit-local-initialization-and-annual-import).

### Run quality checks without application credentials

```sh
npm run quality:check    # lint, types, credential-free build, coverage, offline AI, floors
npm run security:check   # production and full dependency-tree audits
npx playwright install --only-shell chromium
npm run test:e2e         # offline servers and synthetic MongoDB
npm run allure:verify    # isolated adapter, integrity, and privacy probes
npm run quality:demo     # prove a backend regression and recovery in a disposable copy
```

The E2E command uses disposable MongoDB data and injected provider responses. Package, browser, and test MongoDB binary downloads may need network access. `security:check` and Chromium E2E run separately from `quality:check`. `allure:test` runs all three test layers and summarizes audited evidence. `allure:clean` clears local Allure evidence outputs. Node 22 uses Allure's native backend reporter-only mode. [Local and CI commands](quality-engineering.md) · [E2E isolation](e2e-testing.md) · [Allure commands](allure-reporting.md).

## Engineering docs

| Topic                      | Deep dive                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MERN architecture and data | [System/API](architecture.md) · [Collections and endpoints](data-model.md)                                                                                        |
| Analytics and GIS          | [Dashboard](dashboard.md) · [Accounting and completeness](analytics-model.md) · [Geocoding](geocoding.md)                                                    |
| Privacy and operations     | [Privacy model](privacy-model.md) · [Provider observations](observability.md) · [Data & Settings](data-settings.md)                                          |
| AI                         | [Tools and API](architecture.md#ai-tool-and-http-reference) · [Offline evaluation](ai-evaluation.md)                                                              |
| Quality and CI             | [Quality baseline](quality-engineering.md) · [Reliability tests](reliability-testing.md) · [CI gate](ci.md) · [Gate failure demo](quality-gate-demo.md) |
| Reporting                  | [Audited Allure evidence and QEP consumption](allure-reporting.md)                                                             |

## Scope and limits

- **Local proof of concept:** The application has one Express process and local MongoDB. Multi-user authentication, distributed coordination, production application hosting, and scale testing are outside the demonstrated scope.
- **Convenience sample:** Recorded deliveries do not represent overall demand. Missing values stay unknown; delivery, session, settlement, and annual measures have different time and accounting bases.
- **Geography:** Reduced coordinate precision is not anonymization. Sparse observations and browser-visible optional Home settings still need care.
- **Validation:** CI does not prove live ArcGIS/OpenAI availability, WebGL behavior, model accuracy, or a historical flakiness rate. Process-local provider metrics reset on restart.

DGI is an independent portfolio project with no claimed affiliation with delivery platforms or map providers.
