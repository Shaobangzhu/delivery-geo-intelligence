import type { Page } from "@playwright/test";
import { backend, test, expect } from "./fixtures";

const panel = (page: Page) => page.getByRole("region", { name: "Decision Intelligence" });
const generate = (page: Page) => panel(page).getByRole("button", { name: "Generate insight" });
const mapEvents = (page: Page) => page.evaluate(() => (window as unknown as { __mapEvents: { name: string }[] }).__mapEvents.map(({ name }) => name));

for (const width of [360, 1280]) {
  test(`Decision scenarios use the real insights route and preserve map scope at ${width}px`, async ({ page, request }) => {
    expect((await request.post(`${backend}/__e2e/insights/scripted`)).ok()).toBeTruthy();
    await page.setViewportSize({ width, height: 844 });
    const requests: unknown[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/ai/insights")) requests.push(request.postDataJSON());
    });
    await page.goto("/dashboard");
    const insight = panel(page);
    await expect(insight.getByRole("radio")).toHaveCount(3);
    await expect(insight.getByRole("radio", { name: "Operations", exact: true })).toBeChecked();
    await expect(generate(page)).toHaveAccessibleDescription("How should I split my delivery time between Uber Eats and DoorDash next week?");
    await expect(page.getByTestId("summary-deliveries")).toBeVisible();
    expect(requests).toHaveLength(0);
    await generate(page).press("Enter");
    await expect(insight.getByText("AI-generated insight")).toBeVisible();
    await expect(insight.getByText("Recent · Feb 8, 2026 – Mar 7, 2026")).toBeVisible();
    const schedule = insight.getByRole("table", { name: /Proposed weekday platform experiment/ });
    await expect(schedule.getByRole("row")).toHaveCount(6);
    await expect(schedule.getByRole("row", { name: "Mon, Mar 9 Uber Eats DoorDash" })).toBeVisible();
    await expect(schedule.getByRole("row", { name: "Fri, Mar 13 Uber Eats DoorDash" })).toBeVisible();
    await expect(insight.locator("details")).toHaveJSProperty("open", false);
    await insight.getByText("Evidence details").press("Enter");
    await expect(insight.locator("details")).toHaveJSProperty("open", true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await insight.getByRole("radio", { name: "Economics" }).check();
    await expect(generate(page)).toHaveAccessibleDescription("Why am I earning more but becoming less profitable?");
    await expect(schedule).toHaveCount(0);
    expect(requests).toHaveLength(1);
    await generate(page).click();
    await expect(insight.getByText("Modeled economic profit per session hour", { exact: true })).toBeVisible();
    await expect(insight.getByText("$15.00 / hour", { exact: true })).toBeVisible();
    await expect(insight.getByText("-$10.00 / hour", { exact: true })).toBeVisible();
    await expect(insight.getByText(/Previous · Jan 11, 2026 – Feb 7, 2026/).first()).toBeVisible();

    await insight.getByRole("radio", { name: "Geospatial" }).check();
    await expect(generate(page)).toHaveAccessibleDescription("How can I reduce unnecessary driving without sacrificing delivery earnings?");
    await page.getByRole("button", { name: "Grocery", exact: true }).click();
    await expect(page.getByTestId("summary-deliveries")).toHaveText("0");
    expect(requests).toHaveLength(2);
    await generate(page).click();
    await expect(insight.getByText("$12.50 / mile", { exact: true })).toBeVisible();
    const focus = insight.getByRole("button", { name: "Focus recommended pickup area" });
    await expect(focus).toBeVisible();
    expect(await mapEvents(page)).not.toContain("insight_focused");
    await focus.press("Enter");
    await expect.poll(() => mapEvents(page)).toContain("insight_focused");
    await expect(page.getByText(/AI pickup overlay · All categories · Feb 8, 2026 – Mar 7, 2026/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Grocery", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("summary-deliveries")).toHaveText("0");
    await page.getByRole("button", { name: "Restaurant", exact: true }).click();
    await expect.poll(() => mapEvents(page)).toContain("viewpoint_restored");
    await expect(page.getByText(/AI pickup overlay ·/)).toHaveCount(0);
    await expect(focus).toBeVisible();
    await focus.click();
    await expect.poll(async () => (await mapEvents(page)).filter((name) => name === "insight_focused")).toHaveLength(2);
    await insight.getByRole("button", { name: "Clear insight" }).click();
    await expect(generate(page)).toBeFocused();
    await expect.poll(async () => (await mapEvents(page)).filter((name) => name === "viewpoint_restored")).toHaveLength(2);
    expect((await mapEvents(page)).filter((name) => name === "view_created")).toHaveLength(1);
    expect(requests).toEqual([{ questionId: "platform_time_allocation" }, { questionId: "profitability_diagnosis" }, { questionId: "localized_delivery_strategy" }]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("Provider failure shows payout coverage without relabeling it as profit", async ({ page, request }) => {
  expect((await request.post(`${backend}/__e2e/insights/provider-failure`)).ok()).toBeTruthy();
  await page.goto("/dashboard");
  const insight = panel(page);
  await insight.getByRole("radio", { name: "Economics" }).check();
  await generate(page).click();
  await expect(insight.getByText("Deterministic data summary")).toBeVisible();
  await expect(insight.getByText("AI analysis unavailable. Showing recorded evidence.")).toBeVisible();
  await expect(insight.getByText("Payout per hour for complete-payout sessions", { exact: true })).toBeVisible();
  await expect(insight.getByText("Modeled economic profit per session hour", { exact: true })).toHaveCount(0);
  await expect(insight.getByRole("heading", { name: "Recommended action" })).toHaveCount(0);
});

test("Pickup evidence remains visible when the ArcGIS view fails", async ({ page, request }) => {
  expect((await request.post(`${backend}/__e2e/insights/scripted`)).ok()).toBeTruthy();
  await page.addInitScript(() => sessionStorage.setItem("dgi:e2e:map-failure", "initialization"));
  await page.goto("/dashboard");
  const insight = panel(page);
  await insight.getByRole("radio", { name: "Geospatial" }).check();
  await generate(page).click();
  await expect(insight.getByText("Map overlay unavailable. Pickup evidence is shown here.")).toBeVisible();
  await expect(insight.getByText("$12.50 / mile", { exact: true })).toBeVisible();
  await expect(insight.getByRole("heading", { name: "Recommended action" })).toBeVisible();
});
