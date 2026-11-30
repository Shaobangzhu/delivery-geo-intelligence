# Audited test evidence

DGI executes tests, produces audited raw Allure results and JUnit, and enforces CI quality gates. The Quality Engineering Platform (QEP) validates supported evidence and owns unified Allure HTML generation, history, and promotion. Access accepted reports through the existing QEP-managed, read-only Nginx deployment using the endpoint supplied by its operator. DGI’s standalone Allure HTML and Cloudflare publication are retired.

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

[CI gates and retention](ci.md) · [Quality gate demonstration](quality-gate-demo.md)
