# Reproducible quality gate regression demonstration

The demo runs the same backend unit command as CI in a disposable source copy. It exercises the baseline, a deliberate regression in provider health evidence, and the restored source. It uses injected providers and unit-test database guards.

```sh
nvm use
npm ci
npm run quality:demo
```

Only in the temporary copy, the regression replaces `evidence: errorCategory ? "failure" : "success"` with `evidence: "success"` in `backend/src/observability/routes.ts`. A failed database health probe would then incorrectly supply successful availability evidence. Two existing assertions detect the fault.

- `Mongo transient connectivity errors, recovery, and failing sinks remain isolated`
- `unavailable database status is an explicit observation in a valid status contract`

The demo checks the actual command exit sequence of 0 → 1 → 0, revalidates each audited batch and checks that the same case identities execute in each phase. The regression must fail the two named tests, and JUnit must agree with the phase outcome. Success means all expected transitions were observed. The temporary copy excludes application environment files and uses only the installed dependency trees.

Each run creates a new `reports/quality-gate-demo/run-*/` directory and prints the completed `summary.json` path. Each phase retains `results/` and its `dgi-manifest.json`, `junit-local-only.xml`, and `execution-local-only.log`. Keep the native diagnostics local. The audit withholds raw assertion payloads from the Allure evidence. Only the temporary source copy is removed at the end.

In CI, the nonzero unit-test command fails its matrix check. The final `Quality gate` requires checks, integration, coverage, security, E2E, and evidence verification to succeed. GitHub merge enforcement depends on the repository’s required-check configuration. [CI gate](ci.md) · [Audit and evidence paths](allure-reporting.md)
