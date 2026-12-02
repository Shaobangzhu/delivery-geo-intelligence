# Delivery Geo Intelligence

**A full-stack application that turns recorded delivery work into geographic and financial insight.**

Designed and built by **Chaoran Lu**: product workflows, React interface, Express APIs, MongoDB data model, ArcGIS integration, optional AI analysis, and automated verification.

[**UI foundation · CLU**](https://github.com/Shaobangzhu/react-clu-component-lib) · **Full-stack application · DGI** · [**Quality platform · QEP**](https://github.com/Shaobangzhu/quality-engineering-platform)

[![CI](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/workflows/ci.yml)

## See the product

![DGI Dashboard with delivery activity, merchant rankings, earnings, charts and a map panel](docs/images/dashboard-synthetic.png)

**Dashboard** — Explore recorded pickups, destinations, earnings and operating efficiency; ask the optional AI analyst to explain supported aggregates.

| History | Merchants |
| --- | --- |
| [![Delivery History with delivery records and Prop 22 payments](docs/images/history-synthetic.png)](docs/images/history-synthetic.png) | [![Merchant management with public pickup locations](docs/images/merchants-synthetic.png)](docs/images/merchants-synthetic.png) |
| Record deliveries, work sessions and settlement receipts. | Manage the public pickup locations behind the analysis. |

*Interface previews with demo data · November 1, 2026. [Capture details](docs/e2e-testing.md#readme-showcase-screenshots) · [Data & Settings preview](docs/images/settings-synthetic.png).*

## From interface to insight

```mermaid
flowchart TD
  UI["React 19 + TypeScript · CLU components"] --> API["Express + Zod API"]
  UI --> Maps["ArcGIS browser maps"]
  API --> DB[("MongoDB")]
  API --> Geo["ArcGIS geocoding"]
  API --> Analytics["Deterministic analytics"]
  DB --> Analytics
  Analytics --> AI["Optional read-only AI analyst"]
  AI <--> OpenAI["OpenAI Responses API"]
```

**End-to-end ownership:** reusable UI integration, validated CRUD, geographic data handling, accounting-aware analytics, provider health, and evidence-grounded AI. The application runs locally; analytics describe recorded activity, with [scope and privacy boundaries](docs/project-guide.md#scope-and-limits).

## One connected engineering portfolio

```mermaid
flowchart LR
  CLU["CLU · reusable React library"] -->|"published npm package"| DGI["DGI · full-stack application"]
  CLU -->|"unit + Storybook + visual evidence"| QEP["QEP · verification and reporting"]
  DGI -->|"unit + integration + E2E evidence"| QEP
  QEP --> Report["Unified Allure 3 report"]
  QEP -.->|"candidate consumer checks"| DGI
  classDef library fill:#e4f2ee,stroke:#367467,color:#153b33
  classDef product fill:#eaf0fb,stroke:#4b72a8,color:#193353
  classDef quality fill:#f0eafa,stroke:#8060b0,color:#43285e
  class CLU library
  class DGI product
  class QEP,Report quality
```

DGI consumes **`@shaobangzhu/clu-ui@0.1.0-rc.2`** in all four routes. QEP brings library and application evidence together while each source repository retains its own CI gates.

**Accepted snapshot · December 1, 2026:** **763 passed across seven suites**, including **508 DGI results**. It combines QEP unit runs with imported CI evidence. [View the report screenshot](https://github.com/Shaobangzhu/quality-engineering-platform#version-1-demonstrated) · [Counts and provenance](docs/allure-reporting.md#qep-v1-extended-evidence-december-1-2026).

## Explore the engineering

| Start here | Follow the implementation |
| --- | --- |
| [Run locally](docs/project-guide.md#quick-start) | [Architecture and API](docs/architecture.md) · [Data model](docs/data-model.md) |
| [UI library integration](docs/clu-integration.md) | [Analytics](docs/analytics-model.md) · [GIS and privacy](docs/privacy-model.md) |
| [Test evidence](docs/allure-reporting.md) | [CI](docs/ci.md) · [Chromium E2E](docs/e2e-testing.md) · [AI evaluation](docs/ai-evaluation.md) |

[**All documentation →**](docs/README.md)
