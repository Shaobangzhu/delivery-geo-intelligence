import { Pagination } from "../components/Pagination";
import { Alert, Card, Table } from "@shaobangzhu/clu-ui";
import { PAGE_SIZE, pageRange } from "../components/pageRange";
import { useEffect, useMemo, useState } from "react";
import { loadDashboard, loadDestinationHeatmap, type Category, type DashboardData, type DestinationHeatmapData, type MerchantRanking, type Metric, type Period } from "../dashboard/api";
import { DashboardMap } from "../dashboard/DashboardMap";
import { EfficiencySection } from "../dashboard/EfficiencySection";
import { AskDgi } from "../dashboard/AskDgi";
import { insightDates } from "../dashboard/InsightVisual";
import type { AreaInteraction, InsightOverlay, PickupArea } from "../dashboard/pickupAreas";
import { dashboardYears, useLosAngelesDate } from "../dashboard/timeFilters";
import "../dashboard/dashboard.css";

const periods: { value: Period; label: string }[] = [
  { value: "week", label: "Week" }, { value: "month", label: "Month" }
];
const metrics: { value: Metric; label: string }[] = [
  { value: "pickupVolume", label: "Pickup Volume" },
  { value: "merchantDiversity", label: "Merchant Diversity" },
  { value: "destinationHeatmap", label: "Destination Heatmap" }
];
const categories: { value: Category; label: string }[] = [
  { value: "all", label: "All" }, { value: "restaurant", label: "Restaurant" },
  { value: "grocery", label: "Grocery" }, { value: "retail", label: "Retail" }, { value: "other", label: "Other" }
];
const colors: Record<Exclude<Category, "all">, string> = {
  restaurant: "#fa6a43", grocery: "#18a76c", retail: "#704ce0", other: "#6b86a5"
};

function money(value: number | null): string {
  return value === null ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
}

function dateLabel(date: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

function MerchantCard({ label, row, kind }: { label: string; row: MerchantRanking | null; kind: "orders" | "total" | "average" }) {
  const value = kind === "orders" ? `${row?.deliveries ?? 0} deliveries`
    : kind === "total" ? money(row?.totalEarnings ?? null) : money(row?.averageEarnings ?? null);
  return <Card className="merchant-card">
    <span className="stat-label">{label}</span><strong>{row?.name ?? "No data"}</strong>
    <span>{row ? value : "—"}</span>
    {kind !== "orders" && <small>{row ? `${row.sampleCount} known payout${row.sampleCount === 1 ? "" : "s"}` : "0 known payouts"}</small>}
  </Card>;
}

function Distribution({ data }: { data: DashboardData }) {
  const total = data.summary.totalDeliveries;
  let cumulative = 0;
  const gradient = data.categoryDistribution.map((item) => {
    const start = cumulative;
    cumulative += total ? item.deliveries / total * 100 : 0;
    return `${colors[item.category]} ${start}% ${cumulative}%`;
  }).join(", ");
  return <section className="dash-card distribution-card" aria-labelledby="distribution-title">
    <h2 id="distribution-title">Merchant Category Distribution</h2>
    <div className="distribution-body">
      <div className="donut" style={{ background: total ? `conic-gradient(${gradient})` : "#e5edf8" }} aria-label={`${total} filtered deliveries`}>
        <div><strong>{total}</strong><span>Deliveries</span></div>
      </div>
      <ul className="distribution-legend">{data.categoryDistribution.map((item) => <li key={item.category}>
        <span className="legend-name"><i style={{ background: colors[item.category] }} />{item.category}</span><strong>{item.deliveries}</strong>
      </li>)}</ul>
    </div>
  </section>;
}

function Timeline({ data }: { data: DashboardData }) {
  const max = Math.max(1, ...data.pickupTimeline.map((item) => item.deliveries));
  return <section className="dash-card timeline-card" aria-labelledby="timeline-title">
    <h2 id="timeline-title">Observed Pickups Over Time{data.filters.period === "year" ? ` · ${data.filters.range.startDate.slice(0, 4)}` : ""}</h2>
    <div className="timeline-chart" role="img" aria-label={`Pickup counts from ${data.filters.range.startDate} through ${data.filters.range.endDate}`}>
      {data.pickupTimeline.map((item, index) => <div className="timeline-bar-group" key={item.date} title={`${item.date}: ${item.deliveries} pickups`}>
        <span className="bar-value">{item.deliveries || ""}</span>
        <div className="bar-track"><div className="bar-fill" style={{ height: `${item.deliveries / max * 100}%` }} /></div>
        <span className="bar-label">{data.filters.period === "all" ? item.date : data.filters.period === "year" ? item.date.slice(5) : data.filters.period === "week" ? new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(new Date(`${item.date}T00:00:00Z`)) : index % 5 === 0 ? item.date.slice(-2) : ""}</span>
      </div>)}
    </div>
  </section>;
}

type DashboardOverlay = { insight: InsightOverlay; dates: string };

function MapPanel({ data, metric, category, destination, destinationLoading, destinationError, overlay, onAvailabilityChange, onAreaInteraction }: {
  data: DashboardData; metric: Metric; category: Category; destination: DestinationHeatmapData | null;
  destinationLoading: boolean; destinationError: string; overlay: DashboardOverlay | null;
  onAvailabilityChange: (available: boolean) => void;
  onAreaInteraction: (areas: PickupArea[], interaction: AreaInteraction) => void;
}) {
  const selectedCount = metric === "merchantDiversity" ? data.map.merchantDiversity.length : data.map.pickupVolume.length;
  return <section className="dash-card map-panel" aria-label={`${metrics.find((item) => item.value === metric)?.label} map area`}>
    <DashboardMap pickupRows={data.map.pickupVolume} diversityRows={data.map.merchantDiversity}
      destinationCells={destination?.cells ?? []} metric={metric}
      insightOverlay={overlay?.insight} onAvailabilityChange={onAvailabilityChange} onAreaInteraction={onAreaInteraction} />
    {overlay && <p id="dashboard-pickup-overlay" tabIndex={-1} className="map-insight-caption" role="status">
      AI pickup overlay · All categories · {overlay.dates}. Numbered markers identify eligible areas at public pickup locations.
      Dashboard map data follows the filters above.
    </p>}
    {metric === "destinationHeatmap" && destinationLoading && <span className="map-data-status" role="status">Loading destination heatmap…</span>}
    {metric === "destinationHeatmap" && destinationError && <span className="map-data-error" role="alert">{destinationError}</span>}
    <div className="map-caption">
      <span>{metric === "destinationHeatmap" ? "Destination heatmap only — individual destination points are not shown." : metric === "merchantDiversity" ? "Each point represents one observed physical merchant location; color and icon indicate merchant category." : "Heat intensity represents observed pickup activity."}</span>
      {metric !== "destinationHeatmap" && <small>{selectedCount} filtered merchant locations available</small>}
    </div>
    {metric === "destinationHeatmap" && <p className="map-category-note">{categoryNote(category)}</p>}
  </section>;
}

function categoryNote(category: Category): string {
  return category === "all" ? "Observed destination activity from all delivery categories." : `Observed destination activity associated with ${category} deliveries.`;
}

export function Dashboard() {
  const [filters, setFilters] = useState<{ period: Period; category: Category; yearChoice: "current" | number }>({ period: "week", category: "all", yearChoice: "current" });
  const { period, category, yearChoice } = filters;
  const today = useLosAngelesDate();
  const years = dashboardYears(today);
  const selectedYear = yearChoice === "current" ? years[0] : yearChoice;
  const year = period === "year" ? selectedYear : undefined;
  const requestKey = `${period}/${category}/${year ?? ""}/${today}`;
  const [merchantPage, setMerchantPage] = useState(1);
  const setPeriod = (period: Period) => { if (period !== filters.period) setMerchantPage(1); setFilters((previous) => ({ ...previous, period })); };
  const setCategory = (category: Category) => { if (category !== filters.category) setMerchantPage(1); setFilters((previous) => ({ ...previous, category })); };
  useEffect(() => { setMerchantPage(1); }, [year]);
  const [metric, setMetric] = useState<Metric>("pickupVolume");
  const [result, setResult] = useState<{ key: string; data: DashboardData } | null>(null);
  const data = result?.data ?? null;
  const merchantRange = pageRange(merchantPage, data?.topMerchants.length ?? 0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [destination, setDestination] = useState<{ key: string; data: DestinationHeatmapData } | null>(null);
  const [destinationLoading, setDestinationLoading] = useState(false);
  const [destinationError, setDestinationError] = useState("");
  const [mapAvailable, setMapAvailable] = useState(false);
  const updating = loading || (result !== null && result.key !== requestKey);
  const canOverlay = mapAvailable && Boolean(data) && !updating && !destinationLoading;
  const mapContext = useMemo(() => ({ requestKey, metric, result, destination, canOverlay }), [requestKey, metric, result, destination, canOverlay]);
  const [mapSelection, setMapSelection] = useState<{ context: typeof mapContext; overlay: DashboardOverlay } | null>(null);
  const activeOverlay = canOverlay && mapSelection?.context === mapContext ? mapSelection.overlay : null;

  function onAreaInteraction(areas: PickupArea[], interaction: AreaInteraction) {
    setMapSelection((current) => {
      if (!canOverlay || current?.context !== mapContext || current.overlay.insight.areas !== areas) return current;
      const insight = current.overlay.insight;
      if (interaction.type === "mapSelect") {
        return { ...current, overlay: { ...current.overlay, insight: {
          areas, selectedAreaId: interaction.areaId
        } } };
      }
      if (insight[interaction.type] === interaction.areaId) return current;
      return { ...current, overlay: { ...current.overlay, insight: { ...insight, [interaction.type]: interaction.areaId } } };
    });
  }

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError("");
    loadDashboard(period, category, controller.signal, year).then((result) => {
      if (active) { setResult({ key: requestKey, data: result }); setLoading(false); }
    })
      .catch((cause: unknown) => {
        if (!active || (cause instanceof DOMException && cause.name === "AbortError")) return;
        setResult(null);
        setError("Dashboard analytics are unavailable. Try again.");
        setLoading(false);
      });
    return () => { active = false; controller.abort(); };
  }, [period, category, year, requestKey]);

  useEffect(() => {
    setDestination(null);
    setDestinationError("");
    if (metric !== "destinationHeatmap") {
      setDestinationLoading(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setDestinationLoading(true);
    loadDestinationHeatmap(period, category, controller.signal, year).then((result) => {
      if (active) {
        setDestination({ key: requestKey, data: result });
        setDestinationLoading(false);
      }
    }).catch((cause: unknown) => {
      if (!active || (cause instanceof DOMException && cause.name === "AbortError")) return;
      setDestination(null);
      setDestinationError("Destination heatmap is unavailable. Try again.");
      setDestinationLoading(false);
    });
    return () => { active = false; controller.abort(); };
  }, [metric, period, category, year, requestKey]);

  return <section className="dashboard-page" data-clu-theme="light" aria-labelledby="dashboard-title">
    <div className="dashboard-heading"><div><div className="section-kicker">Dashboard</div><h1 id="dashboard-title">Observed Delivery Activity</h1></div>
      <div className="dashboard-range" aria-live="polite"><span aria-hidden="true">▦</span> {updating ? "Updating date range…" : data ? `${dateLabel(data.filters.range.startDate)} – ${dateLabel(data.filters.range.endDate)}` : error ? "Date range unavailable" : "Loading date range…"}</div>
    </div>
    <AskDgi mapAvailable={canOverlay} overlay={activeOverlay?.insight} onAreaInteraction={onAreaInteraction}
      onOverlayChange={(selection) => setMapSelection(() => {
        if (!selection || !canOverlay) return null;
        const { areas, focusAreaId, recent } = selection;
        return { context: mapContext, overlay: { dates: insightDates(recent), insight: {
          areas, selectedAreaId: focusAreaId, focusRequest: focusAreaId ? { areaId: focusAreaId } : undefined
        } } };
      })} />
    <div className="dashboard-filters">
      <div className="dashboard-filter"><span>Time Period</span><div className="segmented time-period" role="group" aria-label="Time period">{periods.map((item) => <button key={item.value} type="button" aria-pressed={period === item.value} onClick={() => setPeriod(item.value)}>{item.label}</button>)}<select className="dashboard-year" aria-label="Dashboard calendar year" data-active={period === "year"} value={period === "year" ? String(yearChoice) : ""}
        onChange={(event) => { setMerchantPage(1); setFilters((previous) => ({ ...previous, period: "year", yearChoice: event.target.value === "current" ? "current" : Number(event.target.value) })); }}>
        {period !== "year" && <option value="" disabled>Year · {selectedYear}</option>}
        {years.map((value, index) => <option key={value} value={index === 0 ? "current" : String(value)}>{index === 0 ? `Year · Current (${value})` : `Year · ${value}`}</option>)}
      </select><button type="button" aria-pressed={period === "all"} title="Detailed DGI history from January 1, 2026" onClick={() => setPeriod("all")}>All</button></div></div>
      <div className="dashboard-filter"><span>Metric / View</span><div className="segmented" role="group" aria-label="Map metric">{metrics.map((item) => <button key={item.value} type="button" aria-pressed={metric === item.value} onClick={() => setMetric(item.value)}>{item.label}</button>)}</div></div>
      <div className="dashboard-filter"><span>Category</span><div className="segmented" role="group" aria-label="Category">{categories.map((item) => <button key={item.value} type="button" aria-pressed={category === item.value} onClick={() => setCategory(item.value)}>{item.label}</button>)}</div></div>
    </div>
    {error && <Alert tone="error" announcement="urgent" className="dashboard-error">{error}</Alert>}
    {updating && <p className="dashboard-loading" role="status">Loading dashboard analytics…</p>}
    {data && <div className={`dashboard-grid${updating ? " is-updating" : ""}`} aria-busy={updating} inert={updating} aria-hidden={updating}>
      <MapPanel data={data} metric={metric} category={category}
        destination={destination?.key === requestKey ? destination.data : null}
        destinationLoading={destinationLoading} destinationError={destinationError}
        overlay={activeOverlay} onAvailabilityChange={setMapAvailable} onAreaInteraction={onAreaInteraction} />
      <div className="dashboard-details">
        <div className="summary-grid">
          <Card className="stat-card"><span className="stat-label">Total Deliveries</span><strong data-testid="summary-deliveries">{data.summary.totalDeliveries}</strong></Card>
          <Card className="stat-card"><span className="stat-label">Unique Merchants</span><strong>{data.summary.uniqueMerchants}</strong></Card>
          <Card className="stat-card"><span className="stat-label">Observed Destination Areas</span><strong>{data.summary.observedDestinationAreas}</strong></Card>
          <Card className="stat-card"><span className="stat-label">Total Earnings</span><strong data-testid="summary-earnings">{money(data.summary.totalEarnings.value)}</strong><small>{category === "all" ? `Delivery ${money(data.summary.totalEarnings.deliveryEarnings)} + Prop 22 ${money(data.summary.totalEarnings.prop22Earnings)}` : "Delivery payouts only; Prop 22 not allocated"}</small><small>{data.summary.totalEarnings.deliveryPayoutSampleCount} known delivery payouts{category === "all" ? ` · ${data.summary.totalEarnings.prop22PaymentCount} Prop 22 payment${data.summary.totalEarnings.prop22PaymentCount === 1 ? "" : "s"}` : ""}</small></Card>
        </div>
        <div className="merchant-grid">
          <MerchantCard label="Top Merchant by Orders" row={data.summary.topMerchantByOrders} kind="orders" />
          <MerchantCard label="Top Merchant by Total Earnings" row={data.summary.topMerchantByTotalEarnings} kind="total" />
          <MerchantCard label="Top Merchant by Average Earnings" row={data.summary.topMerchantByAverageEarnings} kind="average" />
        </div>
        <div className="charts-grid"><Distribution data={data} /><Timeline data={data} /></div>
        <section className="dash-card ranking-card" aria-labelledby="ranking-title"><h2 id="ranking-title">Top Merchants by Deliveries</h2>
          <div className="ranking-scroll"><Table density="compact" aria-labelledby="ranking-title"><Table.Header><Table.Row><Table.HeadCell>#</Table.HeadCell><Table.HeadCell>Merchant</Table.HeadCell><Table.HeadCell>Category</Table.HeadCell><Table.HeadCell>Deliveries</Table.HeadCell><Table.HeadCell>Total Earnings</Table.HeadCell><Table.HeadCell>Avg Earnings</Table.HeadCell></Table.Row></Table.Header>
          <Table.Body>{data.topMerchants.length ? data.topMerchants.slice(merchantRange.offset, merchantRange.offset + PAGE_SIZE).map((row, index) => <Table.Row key={row.id}><Table.Cell>{merchantRange.offset + index + 1}</Table.Cell><Table.Cell><strong>{row.name}</strong><small>{row.city}</small></Table.Cell><Table.Cell>{row.category}</Table.Cell><Table.Cell>{row.deliveries}</Table.Cell><Table.Cell>{money(row.totalEarnings)} <small>{row.sampleCount} known</small></Table.Cell><Table.Cell>{money(row.averageEarnings)} <small>{row.sampleCount} known</small></Table.Cell></Table.Row>) : <Table.Row><Table.Cell colSpan={6} className="empty-ranking">No deliveries in this period.</Table.Cell></Table.Row>}</Table.Body></Table></div>
          <Pagination page={merchantRange.page} total={data.topMerchants.length} noun="merchants" label="Top merchant pages" disabled={updating} onPageChange={setMerchantPage} />
        </section>
      </div>
    </div>}
    <div className="dashboard-methodology"><strong>Methodology</strong><span>Based on personally observed delivery activity in the displayed Los Angeles time range. Time All covers detailed DGI history from January 1, 2026; official annual reports are separate. All-category total earnings include known delivery payouts and Prop 22 payments received in this range. Category and merchant earnings use delivery payouts only; averages use their known payout sample. Destination locations are generalized, and results do not represent overall demand.</span></div>
    <EfficiencySection period={period} category={category} year={year} referenceDate={today} />
  </section>;
}
