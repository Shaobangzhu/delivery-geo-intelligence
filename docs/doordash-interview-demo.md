# Code Quality interview walkthrough (6–7 minutes)

Use the [architecture and measured evidence](quality-architecture.md), [gate demo](quality-gate-demo.md) and the audited demo outputs. Present DGI as a single-repository engineering portfolio, not work performed for DoorDash or a production-scale service. Prepare artifacts before the interview so package downloads do not consume the walkthrough.

## 0:00–1:00 — Problem and architecture

“DGI has a React client, Express APIs, MongoDB, ArcGIS and an optional OpenAI analyst. A green page or a configured API key does not tell us whether a dependency has worked. I added bounded, sanitized observations and separated business results, provider evidence and software test health.”

Show the application/telemetry diagram. Point out that Settings reads actual backend observations and a separate browser lifecycle store; visiting it does not call a paid provider. Explain one process, 24-hour memory retention and reset on restart before discussing what the dashboard can prove.

## 1:00–2:00 — Trustworthy signal definitions

Use two concrete examples:

- A valid geocoding response with no matching location is an unsuccessful geocode but evidence that the provider responded. Mongo duplicate-key/validation errors must not become database outages.
- One analyst request can invoke a model twice. Request count, model-call count and usage samples have different denominators. Missing tokens remain null; zero samples never imply 100% success.

Show the deterministic 1..20 latency test: nearest-rank p95 is 19. Explain capacity loss, small samples and why an observed operational state is not an uptime SLO.

## 2:00–3:30 — Demonstrate an actual regression

Open the three phase summaries and audited result batches. Show the baseline, the erroneous “all pings establish successful evidence” assignment in the documented temporary diff, then the two failed tests and restored pass. Show the counts from the current run and the expected exits **0 → 1 → 0**.

Show `reports/quality-gate-demo/run-*/summary.json` for real machine measurements and the failed-result source locations. Explain that Allure receives actual native test events; expected/actual values are deliberately withheld from the audited evidence. The demo creates no failed commit and never touches personal MongoDB data.

## 3:30–4:30 — Explain CI enforcement precisely

Show `.github/workflows/ci.yml`: locked Node/npm installation, independent static/test/security gates, isolated Mongo service, Chromium smoke after prerequisites, and the aggregate all-success condition. Individual jobs retain diagnostics after failures. Consolidation requires successful producers. Coverage floors reflect measured baseline values, not a generic 80% rule.

Show the November 30, 2026 post-merge run for PR #25, where all 12 jobs passed, including **Quality gate**. Then show the historical failed CI. GitHub merge enforcement depends on the repository's branch protection configuration. [Successful post-merge run](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/runs/46500970416) · [Historical CI failure](ci.md#ci-service-recovery-2026-10-23).

## 4:30–5:30 — Reporting, privacy and trends

Explain Node 22's reporter-only Allure integration and the Vitest and Playwright adapters. DGI retains audited raw Allure results and JUnit artifacts. The post-merge run recorded 991 audited executions with `partial=false`. Unit and coverage batches overlap, so some logical cases contribute multiple executions. Startup failures can leave missing per-test results, so the batch exit and CI status remain authoritative.

QEP owns unified Allure report generation, history, verification, and static hosting. Its accepted INFRA-04.7 report covers selected unit suites with 511 passing cases across DGI backend (171), DGI frontend (257), and CLU (83). The hosted DGI run also includes integration, coverage, and Chromium smoke evidence. [Reporting and acceptance scope](allure-reporting.md#infra-047-acceptance).

History can help identify tests that alternate failures/passes and duration changes. There is not yet enough historical evidence for a flakiness percentage. Propose tracking attempt-level first-pass results, retry outcomes, sample counts and environment changes over repeated runs. A passing retry already fails the CI smoke gate; it is diagnostic evidence, not a way to hide instability.

## 5:30–6:30 — Limits and scaling discussion

E2E exercises React, Express, and MongoDB with an ArcGIS SDK contract adapter and injected providers. Live credentials, mapping tiles, WebGL behavior, and real model accuracy are outside that test scope.

For multiple repositories, propose versioned reusable workflows, shared result schemas and privacy policy, ownership of failures, bounded artifact/history storage and per-repository baselines. Discuss rollout with teams: start with observable non-regression signals, define remediation owners, measure queue/wait time and first-pass rates, then ratchet gates with evidence. This is a future design, not implemented adoption or measured developer productivity improvement.

## Implemented versus verified

| Claim | Evidence level |
| --- | --- |
| Sanitized process-local provider telemetry and Settings resilience | Implemented and deterministic regression tested; paid providers injected. |
| Application/database integration and four-route smoke | Real local HTTP/native MongoDB/Chromium with synthetic fixtures; browser SDK mocked. |
| Blocking CI commands and aggregate failure propagation | Implemented; local tests plus recorded hosted pass/failure runs. External merge rules remain unverified. |
| Allure adapters and evidence privacy | Isolated pass, fail, and skip probes exercise the Node.js, Vitest, and Playwright adapters. |
| Accepted reports | QEP generates, verifies, and hosts unified Allure reports and manages their history. |
| Flakiness improvement, delivery speedup, cross-team adoption | Not measured or implemented; no such claim is made. |

## Three evidence-based English resume bullets

- Built layered quality gates for a React/TypeScript and Express application. The November 30, 2026 post-merge CI run passed all 12 jobs and recorded 991 audited executions across overlapping test batches.
- Hardened provider telemetry with deterministic failure injection and privacy regression checks that preserve unknown usage and availability states. Enforced separate backend and frontend coverage floors in CI.
- Integrated Node.js, Vitest and Playwright outcomes into audited Allure evidence. Demonstrated a MongoDB health-evidence regression producing two failed tests and a nonzero quality-check exit before restoring a passing unit run.

Do not replace these with invented percentages for reduced regressions, faster CI, adoption, uptime or cost savings. Re-measure counts and coverage if the repository changes before using the bullets.
