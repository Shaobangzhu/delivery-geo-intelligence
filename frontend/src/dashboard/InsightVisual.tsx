import { Table } from "@shaobangzhu/clu-ui";
import type { InsightInterval, InsightResponse } from "./aiApi";
import { previewAreaId, type AreaInteraction, type InsightOverlay, type PickupArea } from "./pickupAreas";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const dates = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const weekdays = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const platformNames = { uber_eats: "Uber Eats", doordash: "DoorDash" };
type Series = InsightResponse["diagram"]["chart"]["series"][number];

export function formatInsightMetric(value: number | null, unit: Series["points"][number]["unit"]) {
  if (value === null) return "Unavailable";
  const amount = unit.startsWith("USD") ? currency.format(value) : number.format(value);
  if (unit === "USD") return amount;
  if (unit.startsWith("USD/")) return `${amount} / ${unit.slice(4)}`;
  return `${amount} ${unit}`;
}

export function insightDates(interval: InsightInterval) {
  return `${dates.format(Date.parse(interval.startDate))} – ${dates.format(Date.parse(interval.endDateExclusive) - 86_400_000)}`;
}

function OperationalVisual({ result }: { result: Extract<InsightResponse, { questionId: "platform_time_allocation" }> }) {
  const schedule = result.recommendation?.schedule;
  if (schedule) return <Table density="compact" className="insight-matrix">
    <caption>Proposed weekday platform experiment · Los Angeles time</caption>
    <Table.Header><Table.Row>
      <Table.HeadCell>Day</Table.HeadCell>
      <Table.HeadCell>Lunch <span>{schedule[0].startLocal}–{schedule[0].endLocal}</span></Table.HeadCell>
      <Table.HeadCell>Dinner <span>{schedule[1].startLocal}–{schedule[1].endLocal}</span></Table.HeadCell>
    </Table.Row></Table.Header>
    <Table.Body>{schedule.filter((slot) => slot.window === "lunch").map((slot, index) =>
      <Table.Row key={slot.date}><th scope="row">{weekdays.format(Date.parse(slot.date))}</th>
        <Table.Cell>{platformNames[slot.primaryPlatform]}</Table.Cell>
        <Table.Cell>{platformNames[schedule[index * 2 + 1].primaryPlatform]}</Table.Cell>
      </Table.Row>)}</Table.Body>
  </Table>;

  const series = result.diagram.chart.series.find(({ key, points }) => key === "recorded_offers" &&
    points.some(({ value }) => value !== null))
    ?? result.diagram.chart.series.find(({ key }) => key === "completed_deliveries");
  if (!series?.points.some(({ value }) => value !== null)) return <p>No eligible weekday lunch or dinner session observations are available.</p>;
  return <Table density="compact" className="insight-matrix">
    <caption>{series.key === "recorded_offers" ? "Recorded offers" : "Recorded completed deliveries"} by weekday window</caption>
    <Table.Header><Table.Row><Table.HeadCell>Window</Table.HeadCell>
      <Table.HeadCell>Uber Eats</Table.HeadCell><Table.HeadCell>DoorDash</Table.HeadCell>
    </Table.Row></Table.Header>
    <Table.Body>{["Lunch", "Dinner"].map((label, index) => <Table.Row key={label}>
      <th scope="row">{label}</th>
      {series.points.slice(index * 2, index * 2 + 2).map(({ evidenceId, value }) =>
        <Table.Cell key={evidenceId}>{value === null ? "Unavailable" : number.format(value)}</Table.Cell>)}
    </Table.Row>)}</Table.Body>
  </Table>;
}

const economicLabels = {
  economic_profit_per_hour: "Modeled economic profit per session hour",
  payout_per_session_hour: "Payout per hour for complete-payout sessions",
  complete_session_payout: "Complete-session payout",
  recorded_pickup_payout: "Known pickup payout",
  driven_miles: "Recorded session miles"
} as const;

function EconomicVisual({ result }: { result: Extract<InsightResponse, { questionId: "profitability_diagnosis" }> }) {
  const profitComparable = result.premiseStatus === "verified_profit_decline" || result.premiseStatus === "premise_not_supported";
  const fallback = ["payout_per_session_hour", "complete_session_payout", "recorded_pickup_payout", "driven_miles"] as const;
  const series = result.diagram.chart.series;
  const find = (key: Series["key"]) => series.find((row) => row.key === key);
  const key = profitComparable ? "economic_profit_per_hour" : fallback.find((key) => find(key)?.points.every(({ value }) => value !== null));
  const points = key ? find(key)?.points : undefined;
  if (!key || !points || points.some(({ value }) => value === null)) return <p>Insufficient coverage for a two-period comparison.</p>;

  const [previous, recent] = points;
  const max = Math.max(Math.abs(previous.value!), Math.abs(recent.value!));
  return <figure className="insight-figure">
    <figcaption>{economicLabels[key]}</figcaption>
    {!profitComparable && <p className="insight-meta">Profit comparison requires complete session coverage and vehicle costs in both periods.</p>}
    <ul className="insight-periods">{points.map(({ evidenceId, value, unit }, index) => {
      const amount = value!;
      return <li key={evidenceId}>
        <span><strong>{index === 0 ? "Previous" : "Recent"}</strong> · {insightDates(index === 0 ? result.analysisScope.previous : result.analysisScope.recent)}</span>
        <strong className="insight-period-value">{formatInsightMetric(value, unit)}</strong>
        <div className="insight-bar" aria-hidden="true"><span data-negative={amount < 0} style={{ width: `${max ? Math.abs(amount) / max * 50 : 0}%` }} /></div>
      </li>;
    })}</ul>
  </figure>;
}

interface AreaControls {
  areas?: PickupArea[];
  overlay?: InsightOverlay;
  onLocate?: (areaId: PickupArea["clusterEvidenceId"]) => void;
  onInteraction?: (interaction: AreaInteraction) => void;
}

function GeographicVisual({ result, areas, overlay, onLocate, onInteraction }: AreaControls & {
  result: Extract<InsightResponse, { questionId: "localized_delivery_strategy" }>;
}) {
  const points = result.diagram.chart.series[0]?.points ?? [];
  if (!points.length) return <p>No pickup areas meet the minimum comparable observations.</p>;
  const labels = new Map(result.evidenceReferences.map(({ evidenceId, label }) => [evidenceId, label]));
  return <figure className="insight-figure"><figcaption>Eligible pickup areas</figcaption>
    <p className="insight-meta">Payout per recorded delivery mile</p>
    <ul className="insight-areas">{areas?.length ? areas.map((area) => {
      const { clusterEvidenceId: areaId, number, label, color, payoutPerMile, recommended } = area;
      const selected = overlay?.selectedAreaId === areaId;
      const highlighted = previewAreaId(overlay) === areaId;
      const content = <>
        <span className="insight-area-badge" style={{ backgroundColor: color }} aria-hidden="true">{number}</span>
        <span>{label}{recommended && <small>Recommended</small>}{selected && <small>Selected</small>}</span>
        <strong>{formatInsightMetric(payoutPerMile, "USD/mile")}</strong>
      </>;
      return <li key={areaId}>{onLocate ? <button type="button" className="insight-area-row"
        aria-label={`${label}, ${currency.format(payoutPerMile)} per recorded delivery mile${recommended ? ", recommended" : ""}. Locate on map`}
        aria-pressed={selected} data-highlighted={highlighted}
        onClick={() => onLocate(areaId)}
        onPointerEnter={() => onInteraction?.({ type: "listHover", areaId })}
        onPointerLeave={() => onInteraction?.({ type: "listHover" })}
        onFocus={() => onInteraction?.({ type: "listFocus", areaId })}
        onBlur={() => onInteraction?.({ type: "listFocus" })}>
        {content}<span className="insight-area-locate" aria-hidden="true">Locate</span>
      </button> : <div className="insight-area-row">{content}</div>}</li>;
    }) : points.map(({ evidenceId, value, unit }) =>
      <li key={evidenceId} className="insight-unlinked-area">
        <span>{labels.get(evidenceId)?.replace(/ payout per recorded delivery mile$/, "") ?? "Pickup area"}</span>
        <strong>{formatInsightMetric(value, unit)}</strong>
      </li>)}</ul>
  </figure>;
}

export function InsightVisual({ result, ...controls }: AreaControls & { result: InsightResponse }) {
  if (result.questionId === "platform_time_allocation") return <OperationalVisual result={result} />;
  if (result.questionId === "profitability_diagnosis") return <EconomicVisual result={result} />;
  return <GeographicVisual result={result} {...controls} />;
}
