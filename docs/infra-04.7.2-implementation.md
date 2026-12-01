# INFRA-04.7.2 implementation record

> Historical implementation checkpoint. Later CI acceptance and owner-confirmed external retirement are recorded in the [INFRA-04.7 acceptance evidence](allure-reporting.md#infra-047-acceptance) and [retirement record](allure-reporting.md#legacy-publication-retirement).

DGI retains test execution, audited raw Allure results, version 1 manifests, JUnit, and independent CI quality gates. QEP owns unified Allure HTML, history, and promotion. The existing Nginx deployment serves accepted QEP reports.

| Classification | Scope |
| --- | --- |
| Remove | The independent report-release workflow, standalone Allure CLI configuration and commands, DGI history restoration and retention, static site and publication bundle processing, Wrangler configuration, and tests exclusive to the retired path. |
| Refactor | The CI `reporting` job and consolidated artifact, local `allure:test` and `allure:clean`, adapter verification probes, and the quality gate demo. |
| Preserve | Native reporters and diagnostics, isolated MongoDB test guards, quality and coverage policy, audited batch paths and schema, source metadata, privacy checks, and artifact integrity checks. |
| Historical | Original release, readiness, and bundle reviews and measured quality records. Local historical output and the former deployment cache remain ignored. |

The CI graph and check names are unchanged. The `Allure report` check now requires six valid, passing batches downloaded separately from five evidence artifacts. JUnit is cross-checked by the producing jobs. The final Quality gate requires checks, integration, coverage, security, E2E, and evidence reporting to succeed. Each producer retains its diagnostics after failure. Consolidation runs after its prerequisites succeed.

The existing QEP DGI adapters consume unit-suite evidence directly from isolated source checkouts. Local testing matched all 257 audited frontend case identities and statuses from the approved DGI baseline and the retained INFRA-04.6 comparison. A committed, reviewed DGI candidate and the owner-run QEP evaluation remain prerequisites for INFRA-04.7.3. Hosted CI review and final acceptance remain with the owner.

[Evidence contracts and commands](allure-reporting.md) · [CI](ci.md) · [Quality demo](quality-gate-demo.md)
