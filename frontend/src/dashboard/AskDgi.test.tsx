import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AskDgi } from "./AskDgi";
import type { InsightResponse, InsightScenario } from "./aiApi";
import { insightResponseSchema } from "../../../backend/src/ai/decision/insightResponse";
import { pickupAreas } from "./pickupAreas";

const requestId = "07ef87c3-71fa-46bd-b213-774c678b672f";
const ops = "platform_time_allocation", econ = "profitability_diagnosis", geo = "localized_delivery_strategy";
const recent = { startDate: "2026-02-08", endDateExclusive: "2026-03-08", start: "2026-02-08T08:00:00Z", endExclusive: "2026-03-08T08:00:00Z" };
const previous = { startDate: "2026-01-11", endDateExclusive: recent.startDate, start: "2026-01-11T08:00:00Z", endExclusive: recent.start };
const targetWeek = { startDate: "2026-03-09", endDateExclusive: "2026-03-14", start: "2026-03-09T07:00:00Z", endExclusive: "2026-03-14T07:00:00Z" };
const base = { timeZone: "America/Los_Angeles", category: "all", recent } as const;
type Series = InsightResponse["diagram"]["chart"]["series"][number];
type Unit = Series["points"][number]["unit"];

function fixture(questionId: InsightScenario, options: { ai?: boolean; profits?: number[]; payouts?: (number | null)[]; rates?: number[] } = {}) {
  const { ai = true, profits, payouts = [5, 7], rates = [4.5] } = options;
  const eligibleArea = rates.length > 0;
  const references: InsightResponse["evidenceReferences"] = [{ evidenceId: `${requestId}:e1`, label: "Baseline evidence and coverage" }];
  const evidenceId = references[0].evidenceId;
  const series = (key: Series["key"], unit: Unit, values: (number | null)[], label: string = key): Series => ({
    key, points: values.map((value, index) => {
      const point = { evidenceId: `${requestId}:e${references.length + 1}` as const, value, unit };
      references.push({ evidenceId: point.evidenceId, label: `${label} ${index + 1}`, metric: {
        ...point, sampleCount: value === null ? 0 : 3, excludedCount: value === null ? 3 : 0,
        availability: value === null ? "unavailable" : "available"
      } });
      return point;
    })
  });
  const clusterEvidenceId = `${requestId}:e99` as const;
  const chart = questionId === ops ? [
    series("recorded_offers", "offers", [0, 8, null, null]),
    series("completed_deliveries", "deliveries", [1, 2, null, null]),
    series("recorded_payout", "USD", [9, 12, null, null])
  ] : questionId === econ ? [
    series("recorded_payout", "USD", profits ? [10, 20] : [null, null]),
    series("economic_profit", "USD", profits ?? [null, null]),
    series("economic_profit_per_hour", "USD/hour", profits ?? [null, null]),
    series("complete_session_payout", "USD", payouts),
    series("recorded_pickup_payout", "USD", payouts),
    series("payout_per_session_hour", "USD/hour", payouts),
    series("driven_miles", "miles", [null, null])
  ] : [series("payout_per_recorded_mile", "USD/mile", rates, "Pickup area")];
  const clusters = Array.from({ length: Math.max(rates.length, 1) }, (_, index) => ({
    cellId: `grid:${index}:0`, evidenceId: `${requestId}:e${99 + index}` as const, omittedMerchantCount: 0,
    merchants: [{ merchantId: String(index + 1).padStart(24, "0"),
      location: { type: "Point", coordinates: [(index + 0.5) / 50, 0.01] } }]
  }));
  if (questionId === geo) references.push({ evidenceId: clusterEvidenceId, label: "Pickup area 1" });
  const recommendation = questionId === ops ? {
    parameters: { type: "record_platform_exposure", window: null }
  } : questionId === econ ? {
    parameters: { type: "audit_session_coverage" }
  } : eligibleArea ? {
    parameters: { type: "localized_pilot", clusterEvidenceId, strategy: "eastvale_local_only", window: "lunch" },
    guardrails: { minimumPayoutPerSessionHour: 17.5, maximumDrivenMilesPerSessionHourExclusive: 24 }
  } : { parameters: { type: "collect_local_session_data" } };
  return {
    version: "dgi.insights.v1", evidenceVersion: "dgi.decision.v1", questionId, requestId,
    analysisScope: questionId === ops ? { ...base, targetWeek } : questionId === econ ? { ...base, previous } : base,
    dataAvailability: "partial", premiseStatus: questionId === econ ? profits ? "verified_profit_decline"
      : payouts.includes(null) ? "insufficient_evidence" : "observed_changes_only" : null,
    narrativeSource: ai ? "ai" : "deterministic", insight: ai ? ["Recorded evidence.", "Selection from evidence."] : ["Data summary. Recorded evidence."],
    claim: ai ? { type: "coverage_only", uncertainty: "limited_coverage", evidenceIds: [evidenceId] } : null,
    recommendation: ai ? { ...recommendation, evidenceIds: questionId === geo && eligibleArea ? [clusterEvidenceId, chart[0].points[0].evidenceId] : [evidenceId],
      text: "Collect matched observations." } : null,
    diagram: { chart: { series: chart }, pickupMap: questionId === geo ? { version: "dgi.decision.v1", clusters,
      rankedAreas: chart[0].points.map(({ evidenceId }, index) => ({
        clusterEvidenceId: clusters[index].evidenceId, metricEvidenceId: evidenceId, number: index + 1
      })) } : null },
    evidenceReferences: references, materialLimitations: ["Observational data only."],
    diagnostics: ai ? { outcome: "success", toolCallCount: 0, providerCallCount: 1 } :
      { outcome: "provider_failure", providerCallCount: 1, toolCallCount: 0, failureStage: "provider_call", providerFailureCategory: "network" }
  };
}

const json = (value: unknown, status = 200) => ({ ok: status < 400, status, json: async () => value });
const generate = () => screen.getByRole("button", { name: "Generate insight" });
afterEach(() => vi.unstubAllGlobals());

it("offers exactly the approved questions and submits only the selected scenario ID on Generate insight", async () => {
  const approved = [
    { label: "Operations", questionId: ops, question: "How should I split my delivery time between Uber Eats and DoorDash next week?" },
    { label: "Economics", questionId: econ, question: "Why am I earning more but becoming less profitable?" },
    { label: "Geospatial", questionId: geo, question: "How can I reduce unnecessary driving without sacrificing delivery earnings?" }
  ] as const;
  const fetch = vi.fn();
  for (const { questionId } of approved) fetch.mockResolvedValueOnce(json(fixture(questionId)));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<AskDgi />);
  expect(screen.getAllByRole("radio")).toHaveLength(3);
  expect(screen.getByRole("radio", { name: "Operations" })).toBeChecked();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();

  for (const [index, { label, questionId, question }] of approved.entries()) {
    const choice = screen.getByRole("radio", { name: label });
    await user.click(choice);
    expect(choice).toBeChecked();
    expect(choice).toHaveAttribute("value", questionId);
    expect(screen.getByText(question, { exact: true })).toBeVisible();
    expect(generate()).toHaveAccessibleDescription(question);
    expect(fetch).toHaveBeenCalledTimes(index);

    await user.click(generate());
    expect(fetch).toHaveBeenCalledTimes(index + 1);
    expect(fetch).toHaveBeenNthCalledWith(index + 1, "/api/ai/insights", expect.objectContaining({
      method: "POST", body: JSON.stringify({ questionId })
    }));
    expect(await screen.findByText("AI-generated insight")).toBeVisible();
  }
});

it("displays operational evidence, scope and collapsed details", async () => {
  const fetch = vi.fn().mockResolvedValue(json(fixture(ops)));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  const view = render(<AskDgi />);
  view.rerender(<AskDgi mapAvailable />);
  expect(fetch).not.toHaveBeenCalled();
  await user.click(generate());
  expect(await screen.findByText("AI-generated insight")).toBeVisible();
  const table = screen.getByRole("table", { name: /Recorded offers/ });
  expect(within(table).getByText("0")).toBeVisible();
  expect(within(table).getAllByText("Unavailable")).toHaveLength(2);
  expect(screen.getByText(/Recent · Feb 8, 2026 – Mar 7, 2026/)).toBeVisible();
  expect(screen.getByText("Collect matched observations.")).toBeVisible();
  expect(screen.getByText("Observational data only.")).toBeVisible();
  expect(screen.getByText("Evidence details").closest("details")).not.toHaveAttribute("open");
  await user.click(screen.getByText("Evidence details"));
  expect(screen.getByText("Baseline evidence and coverage")).toBeVisible();
});

it.each([[10, -5], [0, 7], [0, 0]])("renders signed profit values and zero baselines %s to %s", async (before, after) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(fixture(econ, { profits: [before, after] }))));
  const user = userEvent.setup();
  render(<AskDgi />);
  await user.click(screen.getByRole("radio", { name: "Economics" }));
  await user.click(generate());
  const caption = await screen.findByText("Modeled economic profit per session hour", { exact: true });
  const values = [...caption.closest("figure")!.querySelectorAll(".insight-period-value")].map((node) => node.textContent);
  expect(values).toEqual([before, after].map((value) => `${value < 0 ? "-" : ""}$${Math.abs(value).toFixed(2)} / hour`));
});

it("labels deterministic payout fallback and rejects unsupported economic comparisons", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json(fixture(econ, { ai: false })))
    .mockResolvedValueOnce(json(fixture(econ, { ai: false, payouts: [null, 0] })));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<AskDgi />);
  await user.click(screen.getByRole("radio", { name: "Economics" }));
  await user.click(generate());
  expect(await screen.findByText("Deterministic data summary")).toBeVisible();
  expect(screen.getByText("Payout per hour for complete-payout sessions")).toBeVisible();
  expect(screen.queryByText("AI-generated insight")).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Recommended action" })).not.toBeInTheDocument();
  await user.click(generate());
  expect(await screen.findByText("Insufficient data")).toBeVisible();
  expect(screen.getByText("Insufficient coverage for a two-period comparison.")).toBeVisible();
});

it("uses trusted geospatial references only on explicit activation and clears on scenario change and unmount", async () => {
  const payload = fixture(geo);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(payload)));
  const onOverlayChange = vi.fn();
  const user = userEvent.setup();
  const view = render(<AskDgi mapAvailable onOverlayChange={onOverlayChange} />);
  await user.click(screen.getByRole("radio", { name: "Geospatial" }));
  await user.click(generate());
  expect(await screen.findByText("$4.50 / mile")).toBeVisible();
  expect(screen.getByText(/Driving below 24 miles per session hour/)).toBeVisible();
  expect(onOverlayChange.mock.calls.every(([selection]) => selection === null)).toBe(true);
  await user.click(screen.getByRole("button", { name: "Focus recommended pickup area" }));
  expect(onOverlayChange).toHaveBeenLastCalledWith({ areas: [expect.objectContaining({ cellId: "grid:0:0", recommended: true })],
    focusAreaId: payload.diagram.pickupMap!.clusters[0].evidenceId, recent });
  await user.click(screen.getByRole("radio", { name: "Operations" }));
  expect(onOverlayChange).toHaveBeenLastCalledWith(null);
  expect(screen.queryByText("$4.50 / mile")).not.toBeInTheDocument();
  onOverlayChange.mockClear();
  view.unmount();
  expect(onOverlayChange).toHaveBeenCalledExactlyOnceWith(null);
});

it("distinguishes insufficient geographic evidence while preserving a data collection step", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(fixture(geo, { rates: [] }))));
  const user = userEvent.setup();
  render(<AskDgi />);
  await user.click(screen.getByRole("radio", { name: "Geospatial" }));
  await user.click(generate());
  expect(await screen.findByText("Insufficient data")).toBeVisible();
  expect(screen.getByText("No pickup areas meet the minimum comparable observations.")).toBeVisible();
  expect(screen.getByText("Collect matched observations.")).toBeVisible();
});

it("keeps numbered colors and recommendation on the correct clusters when the ranked, chart and map arrays are reordered", () => {
  for (const count of [0, 1, 4, 12]) {
    const result = fixture(geo, { rates: Array(count).fill(4.5) });
    result.diagram.chart.series[0].points.reverse();
    result.diagram.pickupMap!.clusters.reverse();
    result.diagram.pickupMap!.rankedAreas.reverse();
    const parsed = insightResponseSchema.parse(result);
    if (parsed.questionId !== geo) throw new Error("Expected a geospatial fixture");
    const areas = pickupAreas(parsed);
    expect(areas).toHaveLength(count);
    expect(new Set(areas.map(({ color }) => color)).size).toBe(count);
    for (const [index, area] of areas.entries()) {
      expect(area).toMatchObject({ number: index + 1, label: `Pickup area ${index + 1}`, cellId: `grid:${index}:0`,
        payoutPerMile: 4.5, includedCount: 3, excludedCount: 0, recommended: index === 0 });
      expect(area.metricEvidenceId).not.toBe(area.clusterEvidenceId);
      expect(area.merchants[0].location.coordinates[0]).toBe((index + 0.5) / 50);
    }
  }
});

it("previews area rows without navigation and links keyboard activation and map selection without requesting another insight", async () => {
  const fetch = vi.fn().mockResolvedValue(json(fixture(geo, { rates: [6, 5, 5, 3] })));
  vi.stubGlobal("fetch", fetch);
  const onOverlayChange = vi.fn();
  const onAreaInteraction = vi.fn();
  const props = { mapAvailable: true, onOverlayChange, onAreaInteraction };
  const { rerender } = render(<AskDgi {...props} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("radio", { name: "Geospatial" }));
  await user.click(generate());
  const first = await screen.findByRole("button", { name: "Pickup area 1, $6.00 per recorded delivery mile, recommended. Locate on map" });
  const second = screen.getByRole("button", { name: "Pickup area 2, $5.00 per recorded delivery mile. Locate on map" });
  expect(screen.getAllByRole("button", { name: /Locate on map/ })).toHaveLength(4);
  expect(within(first).getByText("1")).toHaveStyle({ backgroundColor: "#1955a5" });
  expect(within(second).getByText("2")).toHaveStyle({ backgroundColor: "#006965" });
  onOverlayChange.mockClear();
  await user.hover(second);
  expect(onAreaInteraction).not.toHaveBeenCalled();
  expect(onOverlayChange).not.toHaveBeenCalled();
  await user.tab();
  await user.tab();
  expect(first).toHaveFocus();
  await user.keyboard("[Space]");
  const { areas, focusAreaId } = onOverlayChange.mock.lastCall![0];
  expect(focusAreaId).toBe(areas[0].clusterEvidenceId);
  rerender(<AskDgi {...props} overlay={{ areas, selectedAreaId: focusAreaId }} />);
  expect(first).toHaveAttribute("aria-pressed", "true");
  await user.tab();
  expect(second).toHaveFocus();
  expect(onAreaInteraction).toHaveBeenLastCalledWith(areas, { type: "listFocus", areaId: areas[1].clusterEvidenceId });
  await user.unhover(second);
  await user.hover(second);
  expect(onAreaInteraction).toHaveBeenLastCalledWith(areas, { type: "listHover", areaId: areas[1].clusterEvidenceId });
  expect(onOverlayChange).toHaveBeenCalledTimes(1);
  await user.keyboard("{Enter}");
  expect(onOverlayChange).toHaveBeenLastCalledWith(expect.objectContaining({ focusAreaId: areas[1].clusterEvidenceId }));
  rerender(<AskDgi {...props} overlay={{ areas, selectedAreaId: areas[2].clusterEvidenceId, mapHover: areas[3].clusterEvidenceId }} />);
  const third = screen.getByRole("button", { name: /^Pickup area 3/ });
  expect(first).toHaveAttribute("aria-pressed", "false");
  expect(third).toHaveAttribute("aria-pressed", "true");
  expect(within(third).queryByText("Recommended")).toBeNull();
  expect(screen.getByRole("button", { name: /^Pickup area 4/ })).toHaveAttribute("data-highlighted", "true");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("shows readable pickup evidence when the map fails or its links are missing or ambiguous", async () => {
  const legacy = fixture(geo);
  const { rankedAreas: _ranked, ...pickupMap } = legacy.diagram.pickupMap!;
  const ambiguous = fixture(geo, { rates: [4.5, 3.25] });
  const { rankedAreas } = ambiguous.diagram.pickupMap!;
  rankedAreas[1].clusterEvidenceId = rankedAreas[0].clusterEvidenceId;
  const fetch = vi.fn().mockResolvedValueOnce(json(fixture(geo))).mockResolvedValueOnce(json({
    ...legacy, diagram: { ...legacy.diagram, pickupMap }
  })).mockResolvedValueOnce(json(ambiguous));
  vi.stubGlobal("fetch", fetch);
  const onOverlayChange = vi.fn();
  const user = userEvent.setup();
  const { rerender } = render(<AskDgi mapAvailable={false} onOverlayChange={onOverlayChange} />);
  await user.click(screen.getByRole("radio", { name: "Geospatial" }));
  await user.click(generate());
  expect(await screen.findByText("Map overlay unavailable. Pickup evidence is shown here.")).toBeVisible();
  expect(screen.getByText("$4.50 / mile")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Locate on map/ })).toBeNull();
  rerender(<AskDgi mapAvailable onOverlayChange={onOverlayChange} />);
  await user.click(generate());
  expect(await screen.findByText("$4.50 / mile")).toBeVisible();
  expect(screen.getByText("Map overlay unavailable. Pickup evidence is shown here.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Locate on map/ })).toBeNull();
  await user.click(generate());
  expect(await screen.findByText("$3.25 / mile")).toBeVisible();
  expect(screen.getByText("Map overlay unavailable. Pickup evidence is shown here.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Locate on map/ })).toBeNull();
  expect(onOverlayChange.mock.calls.every(([selection]) => selection === null)).toBe(true);
});

it.each([
  null, fixture(econ), { ...fixture(ops), diagnostics: { outcome: "provider_failure", providerCallCount: 1, toolCallCount: 0 } },
  { ...fixture(ops), analysisScope: { ...base, targetWeek: recent } }, { ...fixture(ops), diagram: fixture(geo).diagram },
  { ...fixture(ops), diagram: { pickupMap: null, chart: { series: [] } } }
])("rejects malformed, mismatched or ungrounded responses %#", async (payload) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(payload)));
  render(<AskDgi />);
  await userEvent.click(generate());
  expect(await screen.findByRole("alert")).toHaveTextContent("Decision insight is unavailable");
  expect(screen.queryByText("AI-generated insight")).not.toBeInTheDocument();
});

it("reports evidence capture failure with the returned scope and only a safe reference", async () => {
  const payload = { ...fixture(ops, { ai: false }), dataAvailability: "unavailable",
    diagram: { pickupMap: null, chart: { series: [] } }, evidenceReferences: [],
    diagnostics: { outcome: "evidence_timeout", providerCallCount: 0, toolCallCount: 0 } };
  const fetch = vi.fn().mockResolvedValueOnce(json(payload, 503)).mockResolvedValueOnce(json({ error: "PRIVATE_DETAIL" }, 503));
  vi.stubGlobal("fetch", fetch);
  render(<AskDgi />);
  await userEvent.click(generate());
  expect(await screen.findByRole("alert")).toHaveTextContent(requestId);
  expect(screen.getByText(/Recent · Feb 8, 2026 – Mar 7, 2026/)).toBeVisible();
  await userEvent.click(generate());
  expect(await screen.findByRole("alert")).not.toHaveTextContent("PRIVATE_DETAIL");
  expect(screen.getByRole("alert")).not.toHaveTextContent("Request reference");
});

it("announces loading and cancellation, prevents duplicates, ignores stale completions and aborts on unmount", async () => {
  const resolvers: ((response: unknown) => void)[] = [];
  const fetch = vi.fn((_url: string, _init: RequestInit) => new Promise((resolve) => resolvers.push(resolve)));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  const view = render(<AskDgi />);
  await user.click(generate());
  fireEvent.submit(generate().closest("form")!);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status")).toHaveTextContent("Analyzing recorded evidence");
  expect(generate()).toHaveAttribute("aria-disabled", "true");
  await user.click(screen.getByRole("button", { name: "Cancel analysis" }));
  expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(generate()).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent("Analysis cancelled");
  await user.click(generate());
  await user.click(screen.getByRole("radio", { name: "Economics" }));
  expect(fetch.mock.calls[1][1].signal?.aborted).toBe(true);
  await user.click(generate());
  await act(async () => resolvers[2](json(fixture(econ))));
  expect(screen.getByText("Payout per hour for complete-payout sessions")).toBeVisible();
  await act(async () => { resolvers[0](json(fixture(ops))); resolvers[1](json(null)); });
  expect(screen.getByText("Payout per hour for complete-payout sessions")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await user.click(generate());
  view.unmount();
  expect(fetch.mock.calls[3][1].signal?.aborted).toBe(true);
});
