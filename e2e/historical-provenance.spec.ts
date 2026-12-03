import { backend, expect, test } from "./fixtures";

test("History and Dashboard distinguish reconstructed Sessions and keep modeled payment estimates read-only", async ({ page, request }) => {
  expect((await request.post(`${backend}/__e2e/historical-provenance`)).ok()).toBeTruthy();
  expect((await request.post("/api/delivery-sessions", { data: {
    startedAt: "2026-03-07T16:30:00Z", endedAt: "2026-03-07T17:30:00Z"
  } })).ok()).toBeTruthy();

  await page.goto("/history");
  const sessions = page.getByRole("region", { name: "Delivery Sessions", exact: true });
  await expect(sessions.getByRole("columnheader", { name: "Source", exact: true })).toBeVisible();
  await expect(sessions.getByRole("cell", { name: "Recorded", exact: true })).toBeVisible();
  const source = sessions.getByRole("combobox", { name: "Session Source" });
  await source.selectOption("reconstructed");
  await expect(sessions.getByRole("cell", { name: "Recorded", exact: true })).toHaveCount(0);
  const reconstructed = sessions.getByRole("row").filter({ has: page.getByRole("cell", { name: "Reconstructed", exact: true }) });
  await expect(reconstructed).toContainText("(Estimated)");
  await expect(reconstructed).toContainText("Estimated · 7–9 mi");
  await reconstructed.getByRole("button", { name: /Edit session/ }).click();
  const sessionEditor = page.getByRole("dialog", { name: "Edit Session" });
  await sessionEditor.getByLabel("Total Driven Miles", { exact: true }).fill("9.5");
  await sessionEditor.getByRole("button", { name: "Save Session", exact: true }).click();
  await expect(sessionEditor).toHaveCount(0);
  await expect(reconstructed).toContainText("Edited · Unverified");

  await page.getByRole("button", { name: "Edit Prop 22 payment 2026-03-08" }).click();
  const payment = page.getByRole("dialog", { name: "Edit Prop 22 Payment" });
  const estimate = payment.getByRole("region", { name: "Historical Settlement Estimate" });
  await expect(estimate).toContainText("Partial period estimate");
  await expect(estimate).toContainText("30 mins");
  await expect(estimate).toContainText("$22.00");
  await payment.getByText("Settlement Details (Optional)").click();
  await expect(payment.getByLabel("Platform Reported Guaranteed Amount")).toHaveValue("");
  await expect(payment.getByLabel("Amount Received *")).toHaveValue("5");
  await payment.getByRole("button", { name: "Save Payment" }).click();
  await expect(payment).toHaveCount(0);

  await page.goto("/dashboard");
  const efficiency = page.getByRole("region", { name: "Efficiency Analytics" });
  const mode = efficiency.getByRole("checkbox", { name: "Include reconstructed sessions" });
  await expect(mode).not.toBeChecked();
  await expect(efficiency.getByText("Recorded sessions 1 · Reconstructed sessions 0")).toBeVisible();
  await expect(page.getByTestId("summary-earnings")).toHaveText("$25.00");
  await mode.focus();
  await mode.press("Space");
  await expect(efficiency.getByText("Recorded sessions 1 · Reconstructed sessions 1")).toBeVisible();
  await expect(efficiency.getByText("Session Elapsed Time (includes estimates)")).toBeVisible();
  await expect(page.getByTestId("summary-earnings")).toHaveText("$25.00");
});
