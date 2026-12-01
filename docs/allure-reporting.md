# Audited test evidence

DGI executes tests, produces audited raw Allure results and JUnit artifacts, and enforces its own CI quality gates. The Quality Engineering Platform (QEP) validates supported evidence and owns unified Allure report generation, history, verification, and static hosting. [QEP repository](https://github.com/Shaobangzhu/quality-engineering-platform).

## Local commands

| Command | Output |
| --- | --- |
| `npm run test:backend:unit` | Backend unit evidence and `reports/backend-unit.xml` |
| `npm run test:backend:integration` | Isolated MongoDB integration evidence and `reports/backend-integration.xml` |
| `npm run test:frontend` | Frontend unit evidence and `reports/frontend.xml` |
| `npm run test:coverage` | Backend `all` and frontend `coverage` evidence, JUnit, and native coverage diagnostics |
| `npm run test:e2e` | Chromium evidence and Playwright JSON, JUnit, HTML, and synthetic failure diagnostics under `reports/e2e/` |
| `npm run allure:verify` | Isolated backend, frontend, and Chromium adapter probes and `artifacts/allure-verification.json`. Install Chromium headless shell first. |
| `npm run allure:test` | Run backend, frontend, and Chromium once and validate the available batches. Writes `artifacts/allure-summary.json` and preserves the first failing test exit. |
| `npm run allure:clean` | Remove DGI Allure raw/audited batches, evidence summary, and probe output. |
| `npm run quality:demo` | Verify the backend pass → deliberate failure → recovery sequence using audited results and JUnit. |

Each test command keeps untrusted reporter files in `artifacts/.allure-raw/<layer>/<execution>/`. The audit projects allowed fields into `artifacts/allure-results/<layer>/<execution>/` and writes `dgi-manifest.json` (schema version 1). It records the test exit, case outcomes, source metadata, attachment audit counts and SHA-256 digests. Unit results omit raw failure details and binary attachments. Audited E2E failure screenshots and traces follow the synthetic-fixture and attachment policy. Keep quarantined files, raw runner logs and native diagnostics local or within the CI diagnostics boundary.

## CI and QEP consumption

The `Allure report` check validates the exact six audited batches from five separately downloaded artifacts. It checks scope, run and commit, inventory and digests, projected records, attachments, counts and passing outcomes. Producer jobs verify their JUnit and retain it with native diagnostics. The consolidated artifact retains the name `consolidated-test-report` and ships audited results and `allure-summary.json` with seven-day retention. Failed jobs can retain their individual diagnostics. The aggregate `Quality gate` requires success from every blocking stage.

QEP’s DGI unit adapter runs `npm run test:backend:unit` or `npm run test:frontend` in an approved isolated checkout. It consumes the corresponding `artifacts/allure-results/{backend,frontend}/unit/` batch and its versioned manifest and cross-checks unit JUnit when present. The CLU consumer gate uses the frontend command with the frontend typecheck and quality build, then compares audited case identities and statuses under its own source and evidence controls. It does not use DGI’s consolidated CI artifact.

## INFRA-04.7 acceptance

On November 30, 2026, the post-merge DGI CI run for PR #25 passed **12 of 12 jobs**, including the **Quality gate**. The `Allure report` job verified **991 audited test executions** and reported `partial=false`. Dedicated unit runs and coverage runs overlap, so individual logical cases can contribute more than one execution. The integration and Chromium E2E batches also contribute to the total. [PR #25](https://github.com/Shaobangzhu/delivery-geo-intelligence/pull/25) · [Hosted CI run](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/runs/46500970416).

The accepted QEP report covers three selected unit suites. It records **511 passing cases** across DGI backend (**171**), DGI frontend (**257**), and CLU (**83**). QEP assembles that report from selected suite runs. The hosted DGI figure counts execution records across the broader DGI CI workflow.

## Legacy publication retirement

PR #25 retired DGI's standalone Allure HTML generation, Wrangler deployment, and Cloudflare Pages publication workflow. On **November 30, 2026**, the owner confirmed that the dedicated external legacy publication resources were retired under INFRA-04.7.6. [Archived deployment record](cloudflare-allure-deployment.md) · [Archived readiness review](cloudflare-allure-readiness.md) · [Archived security review](allure-bundle-security-review.md).

[CI gates and retention](ci.md) · [Quality gate demonstration](quality-gate-demo.md)
