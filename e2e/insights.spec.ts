import type { Page } from "@playwright/test";
import { backend, test, expect } from "./fixtures";

const panel = (page: Page) => page.getByRole("region", { name: "Decision Intelligence" });
const generate = (page: Page) => panel(page).getByRole("button", { name: "Generate insight" });
type MapEvent = { name: string; areaNumber?: number | null };
const mapEvents = (page: Page, name: string) =>
  page.evaluate((name) => (window as unknown as { __mapEvents: MapEvent[] }).__mapEvents.filter((event) => event.name === name), name);

for (const width of [360, 1280]) {
  test(`Decision scenarios use the real insights route and link numbered pickup areas at ${width}px`, async ({ page, request }) => {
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

    expect((await request.post(`${backend}/__e2e/insights/pickup-areas`)).ok()).toBeTruthy();
    await insight.getByRole("radio", { name: "Geospatial" }).check();
    await expect(generate(page)).toHaveAccessibleDescription("How can I reduce unnecessary driving without sacrificing delivery earnings?");
    await page.getByRole("button", { name: "Grocery", exact: true }).click();
    await expect(page.getByTestId("summary-deliveries")).toHaveText("0");
    expect(requests).toHaveLength(2);
    await generate(page).click();
    const area = (number: number) => insight.getByRole("button", { name: new RegExp(`^Pickup area ${number},`) });
    const marker = (number: number) => page.getByRole("img", { name: `Synthetic map pickup area ${number}` });
    const markers = page.getByRole("img", { name: /Synthetic map pickup area/ });
    const detail = page.getByRole("status", { name: "Pickup area details" });
    const caption = page.getByText(/AI pickup overlay · All categories · Feb 8, 2026 – Mar 7, 2026/);
    const focusedNumbers = async () => (await mapEvents(page, "insight_focused")).map(({ areaNumber }) => areaNumber);
    const restoredNumbers = async () => (await mapEvents(page, "viewpoint_restored")).map(({ areaNumber }) => areaNumber);
    for (const [index, rate] of ["$12.50", "$9.00", "$7.25", "$5.50"].entries()) {
      await expect(area(index + 1).getByText(String(index + 1), { exact: true })).toBeVisible();
      await expect(area(index + 1)).toHaveAccessibleName(
        `Pickup area ${index + 1}, ${rate} per recorded delivery mile${index === 0 ? ", recommended" : ""}. Locate on map`
      );
    }
    const focus = insight.getByRole("button", { name: "Focus recommended pickup area" });
    await expect(focus).toBeVisible();
    await area(2).hover();
    await expect(markers).toHaveCount(0);
    expect(await focusedNumbers()).toEqual([]);
    await insight.getByRole("button", { name: "Clear insight" }).focus();
    await page.keyboard.press("Tab");
    await expect(area(1)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(area(2)).toBeFocused();
    await expect(area(2)).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Space");
    await expect.poll(focusedNumbers).toEqual([2]);
    await expect(area(2)).toHaveAttribute("aria-pressed", "true");
    await expect(markers).toHaveCount(4);
    for (const number of [1, 2, 3, 4]) await expect(marker(number)).toBeVisible();
    await expect(marker(2)).toHaveCSS("width", "40px");
    await expect(detail).toContainText("Pickup area 2");
    await expect(detail).toContainText("$9.00 / mile");
    await expect(detail).toContainText("3 included · 1 excluded");
    await expect(detail).not.toContainText("Recommended");
    await area(1).hover();
    await expect(marker(1)).toHaveCSS("width", "40px");
    await expect(detail).toContainText("Pickup area 1");
    expect(await focusedNumbers()).toEqual([2]);
    await marker(3).click();
    await expect(area(2)).toHaveAttribute("aria-pressed", "false");
    await expect(area(3)).toHaveAttribute("aria-pressed", "true");
    await expect(detail).toContainText("$7.25 / mile");
    await marker(4).hover();
    await expect(area(4)).toHaveAttribute("data-highlighted", "true");
    await expect(detail).toContainText("$5.50 / mile");
    await expect(area(3)).toHaveAttribute("aria-pressed", "true");
    await page.getByLabel("Observed merchant activity map").dispatchEvent("pointerleave");
    await expect(detail).toContainText("Pickup area 3");
    expect(await focusedNumbers()).toEqual([2]);
    await area(1).focus();
    await expect(marker(1)).toHaveCSS("width", "40px");
    expect(await focusedNumbers()).toEqual([2]);
    await page.keyboard.press("Enter");
    await expect.poll(focusedNumbers).toEqual([2, 1]);
    expect(await restoredNumbers()).toEqual([]);
    await expect(caption).toBeVisible();
    await expect(page.getByRole("button", { name: "Grocery", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("summary-deliveries")).toHaveText("0");
    await page.getByRole("button", { name: "Restaurant", exact: true }).click();
    await expect.poll(restoredNumbers).toEqual([null]);
    await expect(caption).toHaveCount(0);
    await expect(markers).toHaveCount(0);
    await expect(detail).toHaveCount(0);
    await expect(area(1)).toHaveAttribute("aria-pressed", "false");
    await expect(focus).toBeVisible();
    await focus.click();
    await expect.poll(focusedNumbers).toEqual([2, 1, 1]);
    await page.getByRole("button", { name: "Merchant Diversity" }).click();
    await expect.poll(restoredNumbers).toEqual([null, null]);
    await expect(markers).toHaveCount(0);
    await expect(detail).toHaveCount(0);
    await area(4).press("Enter");
    await expect.poll(focusedNumbers).toEqual([2, 1, 1, 4]);
    await insight.getByRole("button", { name: "Clear insight" }).click();
    await expect(generate(page)).toBeFocused();
    await expect.poll(restoredNumbers).toEqual([null, null, null]);
    await expect(markers).toHaveCount(0);
    await expect(detail).toHaveCount(0);
    await expect(caption).toHaveCount(0);
    expect(await mapEvents(page, "view_created")).toHaveLength(1);
    expect(requests).toEqual([{ questionId: "platform_time_allocation" }, { questionId: "profitability_diagnosis" }, { questionId: "localized_delivery_strategy" }]);
    await generate(page).click();
    await expect(area(2)).toBeVisible();
    await expect(area(2)).toHaveAttribute("aria-pressed", "false");
    await area(2).press("Enter");
    await expect(markers).toHaveCount(4);
    await generate(page).click();
    await expect.poll(restoredNumbers).toEqual([null, null, null, null]);
    await expect(markers).toHaveCount(0);
    await expect(detail).toHaveCount(0);
    await expect(area(2)).toHaveAttribute("aria-pressed", "false");
    await area(3).press("Enter");
    await expect(markers).toHaveCount(4);
    await insight.getByRole("radio", { name: "Operations" }).check();
    await expect.poll(restoredNumbers).toEqual([null, null, null, null, null]);
    await expect(markers).toHaveCount(0);
    await expect(detail).toHaveCount(0);
    expect(requests).toHaveLength(5);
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
