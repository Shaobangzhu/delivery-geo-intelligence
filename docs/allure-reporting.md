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

## QEP v1 extended evidence: December 1, 2026

The accepted QEP v1 report combines three locally executed unit suites with four suites imported from owner-retained GitHub CI evidence. The [QEP acceptance record](https://github.com/Shaobangzhu/quality-engineering-platform/blob/main/docs/acceptance-extended-ci.md) records the source revisions, run and job identities, artifact digests, normalized results and independent report verification.

| Repository | Suite | Passed | Evidence path |
| --- | --- | ---: | --- |
| DGI | `dgi-backend-unit` | 171 | QEP local unit execution |
| DGI | `dgi-frontend-unit` | 257 | QEP local unit execution |
| DGI | `dgi-integration` | 55 | Imported DGI CI evidence |
| DGI | `dgi-e2e` | 25 | Imported DGI CI evidence |
| CLU | `clu-unit` | 83 | QEP local unit execution |
| CLU | `clu-stories` | 166 | Imported CLU CI evidence |
| CLU | `clu-visual` | 6 | Imported CLU CI evidence |
| **Total** | **Seven selected suites** | **763** | **508 DGI + 255 CLU** |

The acceptance records zero failed, broken, skipped or unknown cases. DGI source revision is [`6abac9135a7a164039b42bab501a048b10ec0a82`](https://github.com/Shaobangzhu/delivery-geo-intelligence/commit/6abac9135a7a164039b42bab501a048b10ec0a82); CLU source revision is [`8bda12f627e6234ed122fef29b48bd5ee2e2706d`](https://github.com/Shaobangzhu/react-clu-component-lib/commit/8bda12f627e6234ed122fef29b48bd5ee2e2706d). DGI's imported integration and E2E results come from [CI run 46585637594, attempt 1](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/runs/46585637594); CLU's extended results come from [CI run 45527591508, attempt 1](https://github.com/Shaobangzhu/react-clu-component-lib/actions/runs/45527591508).

[![Owner-supplied QEP Allure report showing 763 passing results across seven suites](https://raw.githubusercontent.com/Shaobangzhu/quality-engineering-platform/main/docs/assets/qep-allure-v1-2026-12-01.webp)](https://github.com/Shaobangzhu/quality-engineering-platform)

The owner-supplied screenshot shows **December 1, 2026 at 11:55:54 AM, GMT−08:00**, Allure **3.33.0**, and all seven suite counts. It is a fixed acceptance snapshot of a locally served report, not a public live report or a fresh run for this documentation update. The full evidence record identifies report `a8946c9f1d1252c5f6b9eb37357916a7c99731f24298e392bfbd8f62ae2ce398`. QEP verifies imported evidence offline; this does not mean QEP locally executes integration, E2E, Storybook or visual suites. Coverage runs and the independent candidate-consumer comparison are outside this seven-suite total.

## INFRA-04.7 acceptance

On November 30, 2026, the post-merge DGI CI run for PR #25 passed **12 of 12 jobs**, including the **Quality gate**. The `Allure report` job verified **991 audited test executions** and reported `partial=false`. Dedicated unit runs and coverage runs overlap, so individual logical cases can contribute more than one execution. The integration and Chromium E2E batches also contribute to the total. [PR #25](https://github.com/Shaobangzhu/delivery-geo-intelligence/pull/25) · [Hosted CI run](https://github.com/Shaobangzhu/delivery-geo-intelligence/actions/runs/46500970416).

The November 30 acceptance snapshot covered three selected unit suites. It recorded **511 passing cases** across DGI backend (**171**), DGI frontend (**257**), and CLU (**83**). QEP assembled that report from selected suite runs. The hosted DGI figure counts execution records across the broader DGI CI workflow.

## Legacy publication retirement

PR #25 retired DGI's standalone Allure HTML generation, Wrangler deployment, and Cloudflare Pages publication workflow. On **November 30, 2026**, the owner confirmed that the dedicated external legacy publication resources were retired under INFRA-04.7.6. [Archived deployment record](cloudflare-allure-deployment.md) · [Archived readiness review](cloudflare-allure-readiness.md) · [Archived security review](allure-bundle-security-review.md).

[CI gates and retention](ci.md) · [Quality gate demonstration](quality-gate-demo.md)
