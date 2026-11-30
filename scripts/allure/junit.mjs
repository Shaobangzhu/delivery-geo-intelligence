import { JSDOM } from "jsdom";
import { boundedFile } from "./results.mjs";

export function verifyJUnit(file, requirePassed = false, nativeCaseNames) {
  const bytes = boundedFile(file, 4 * 1024 * 1024);
  if (/<!DOCTYPE|<!ENTITY/i.test(bytes.toString("utf8"))) throw new Error("evidence_junit_doctype_rejected");
  const dom = new JSDOM(bytes.toString("utf8"), { contentType: "text/xml" });
  try {
    const { document } = dom.window;
    const cases = [...document.querySelectorAll("testcase")];
    if (!["testsuites", "testsuite"].includes(document.documentElement.localName) || !cases.length ||
      cases.some((test) => !test.getAttribute("name"))) throw new Error("evidence_junit_cases_missing");
    // Node records parent tests with nested cases as suites. Count only suites
    // that correspond to audited native case names, excluding the XML root.
    if (nativeCaseNames) {
      for (const suite of document.querySelectorAll("testsuite")) {
        if (suite !== document.documentElement && nativeCaseNames.has(suite.getAttribute("name"))) cases.push(suite);
      }
    }
    const failures = cases.filter((test) => test.querySelector(":scope > failure, :scope > error")).length;
    if (requirePassed && (failures || document.querySelector("failure, error") ||
      cases.every((test) => test.querySelector(":scope > skipped")))) throw new Error("evidence_junit_execution_not_passed");
    const skipped = cases.filter((test) => test.querySelector(":scope > skipped")).length;
    return { total: cases.length, failures, skipped };
  } finally {
    dom.window.close();
  }
}
