# Delivery Geo Intelligence

**A full-stack application that turns recorded delivery work into geographic and financial insight.**

Designed and built by **Chaoran Lu**: product workflows, React interface, Express APIs, MongoDB data model, ArcGIS integration, optional AI analysis, and automated verification.

[**UI foundation · CLU**](https://github.com/Shaobangzhu/react-clu-component-lib) · **Full-stack application · DGI** · [**Quality platform · QEP**](https://github.com/Shaobangzhu/quality-engineering-platform)

[![CI](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/workflows/ci.yml)

## See the product

![DGI Dashboard with delivery activity, merchant rankings, earnings, charts and a map panel](docs/images/dashboard-synthetic.png)

**Dashboard** — Explore recorded pickups, destinations, earnings and operating efficiency.

| History | Merchants |
| --- | --- |
| [![Delivery History with delivery records and Prop 22 payments](docs/images/history-synthetic.png)](docs/images/history-synthetic.png) | [![Merchant management with public pickup locations](docs/images/merchants-synthetic.png)](docs/images/merchants-synthetic.png) |
| Record deliveries, work sessions and settlement receipts. | Manage the public pickup locations behind the analysis. |

*Interface previews with demo data · November 1, 2026. [Capture details](docs/e2e-testing.md#readme-showcase-screenshots) · [Data & Settings preview](docs/images/settings-synthetic.png).*

## Decision Intelligence

Three questions turn recorded work into a decision about next week’s platform hours, a change in profit, or a local driving experiment. TypeScript computes the metrics and checks eligibility. The model selects a claim and next step supported by those observations.

[Try the synthetic demo](docs/ai-v1-demo.md) · [Inspect the evaluation gates](docs/ai-evaluation.md) · [See how QEP collects test evidence](docs/allure-reporting.md)

## Explore the engineering

| Start here | Follow the implementation |
| --- | --- |
| [Run locally](docs/project-guide.md#quick-start) | [Architecture and API](docs/architecture.md) · [Data model](docs/data-model.md) |
| [UI library integration](docs/clu-integration.md) | [Analytics](docs/analytics-model.md) · [GIS and privacy](docs/privacy-model.md) |
| [Test evidence](docs/allure-reporting.md) | [CI](docs/ci.md) · [Chromium E2E](docs/e2e-testing.md) · [AI evaluation](docs/ai-evaluation.md) |

[**All documentation →**](docs/README.md)
