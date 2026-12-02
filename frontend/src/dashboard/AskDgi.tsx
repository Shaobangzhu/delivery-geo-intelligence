import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Alert, Button } from "@shaobangzhu/clu-ui";
import { generateInsight, InsightRequestError, type InsightResponse, type InsightScenario } from "./aiApi";
import { formatInsightMetric, insightDates, InsightVisual } from "./InsightVisual";
import { pickupAreas, type AreaInteraction, type InsightOverlay, type PickupArea } from "./pickupAreas";

const scenarios = {
  platform_time_allocation: {
    label: "Operations",
    question: "How should I split my delivery time between Uber Eats and DoorDash next week?"
  },
  profitability_diagnosis: {
    label: "Economics",
    question: "Why am I earning more but becoming less profitable?"
  },
  localized_delivery_strategy: {
    label: "Geospatial",
    question: "How can I reduce unnecessary driving without sacrificing delivery earnings?"
  }
} satisfies Record<InsightScenario, { label: string; question: string }>;

type State = { kind: "idle" | "loading" | "cancelled" } | { kind: "failure"; error: InsightRequestError } |
  { kind: "result"; result: InsightResponse };

interface Props {
  mapAvailable?: boolean;
  overlay?: InsightOverlay;
  onOverlayChange?: (selection: { areas: PickupArea[]; focusAreaId?: PickupArea["clusterEvidenceId"];
    recent: InsightResponse["analysisScope"]["recent"] } | null) => void;
  onAreaInteraction?: (areas: PickupArea[], interaction: AreaInteraction) => void;
}

function Scope({ scope }: { scope?: InsightResponse["analysisScope"] }) {
  return <div className="insight-meta">
    <div>AI scope · All categories · 28 completed days · Los Angeles time · Independent of Dashboard filters</div>
    {scope && <div>Recent · {insightDates(scope.recent)}{"previous" in scope && <> · Previous · {insightDates(scope.previous)}</>}</div>}
  </div>;
}

function Result({ result, mapAvailable, overlay, onOverlayChange, onAreaInteraction }: Props & { result: InsightResponse }) {
  const { diagram, recommendation, evidenceReferences, materialLimitations } = result;
  const insufficient = result.dataAvailability === "unavailable" || result.premiseStatus === "insufficient_evidence"
    || (result.questionId === "localized_delivery_strategy" && !diagram.chart.series[0].points.length);
  const source = result.narrativeSource === "ai" ? "AI-generated insight" : "Deterministic data summary";
  const areas = useMemo(() => result.questionId === "localized_delivery_strategy" ? pickupAreas(result) : [], [result]);
  const areaOverlay = overlay?.areas === areas ? overlay : undefined;
  const recommendedArea = areas.find(({ recommended }) => recommended);
  const showAreas = mapAvailable && onOverlayChange && areas.length
    ? (focusAreaId?: PickupArea["clusterEvidenceId"]) => onOverlayChange({ areas, focusAreaId, recent: result.analysisScope.recent })
    : undefined;
  return <div className="insight-result">
    <div className="insight-result-labels"><strong>{source}</strong>{insufficient && <span>Insufficient data</span>}</div>
    {result.narrativeSource === "deterministic" && <p className="insight-meta">AI analysis unavailable. Showing recorded evidence.</p>}
    <p className="insight-narrative">{result.insight.join(" ").replace(/^Data summary\. /, "")}</p>
    <InsightVisual result={result} areas={areas} overlay={areaOverlay} onLocate={showAreas}
      onInteraction={areaOverlay && ((interaction) => onAreaInteraction?.(areas, interaction))} />
    {recommendation && <div className="insight-recommendation">
      <h3>Recommended action</h3><p>{recommendation.text}</p>
      {recommendation.guardrails && <p className="insight-meta">
        Payout floor {formatInsightMetric(recommendation.guardrails.minimumPayoutPerSessionHour, "USD/hour")} ·
        Driving below {formatInsightMetric(recommendation.guardrails.maximumDrivenMilesPerSessionHourExclusive, "miles")} per session hour
      </p>}
    </div>}
    {result.questionId === "localized_delivery_strategy" && diagram.chart.series[0].points.length > 0 && <div className="insight-map-actions">
      {showAreas ? <>
        {(recommendedArea || !areaOverlay) && <Button type="button" variant="secondary" size="small"
          onClick={() => showAreas(recommendedArea?.clusterEvidenceId)}>
          {recommendedArea ? "Focus recommended pickup area" : "Show pickup areas on map"}
        </Button>}
        {areaOverlay && <a href="#dashboard-pickup-overlay">Go to map overlay</a>}
      </> : <p className="insight-meta">Map overlay unavailable. Pickup evidence is shown here.</p>}
    </div>}
    {materialLimitations.length > 0 && <div className="insight-limitations"><h3>Material limitations</h3>
      <ul>{materialLimitations.map((item) => <li key={item}>{item}</li>)}</ul>
    </div>}
    <details>
      <summary>Evidence details</summary>
      <ul>{evidenceReferences.map(({ evidenceId, label, metric }) => <li key={evidenceId}>
        {label}{metric && <> · {formatInsightMetric(metric.value, metric.unit)} · {metric.sampleCount} included, {metric.excludedCount} excluded</>}
      </li>)}</ul>
    </details>
  </div>;
}

export function AskDgi({ mapAvailable, overlay, onOverlayChange, onAreaInteraction }: Props) {
  const [scenario, setScenario] = useState<InsightScenario>("platform_time_allocation");
  const [state, setState] = useState<State>({ kind: "idle" });
  const pending = useRef<AbortController | null>(null);
  const generate = useRef<HTMLButtonElement>(null);
  const latestOverlayChange = useRef(onOverlayChange);
  latestOverlayChange.current = onOverlayChange;
  const questionId = useId();
  const busy = state.kind === "loading";

  useEffect(() => () => {
    const controller = pending.current;
    pending.current = null;
    controller?.abort();
    latestOverlayChange.current?.(null);
  }, []);

  function clear(kind: "idle" | "cancelled" = "idle") {
    const controller = pending.current;
    pending.current = null;
    controller?.abort();
    onOverlayChange?.(null);
    setState({ kind });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    onOverlayChange?.(null);
    const controller = new AbortController();
    pending.current = controller;
    setState({ kind: "loading" });
    try {
      const result = await generateInsight(scenario, controller.signal);
      if (pending.current === controller) setState({ kind: "result", result });
    } catch (error) {
      if (pending.current === controller) setState({ kind: "failure",
        error: error instanceof InsightRequestError ? error : new InsightRequestError() });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  return <section className="dash-card ask-dgi" aria-labelledby="ask-dgi-title">
    <h2 id="ask-dgi-title">Decision Intelligence</h2>
    <form onSubmit={submit}>
      <fieldset>
        <legend>Scenario</legend>
        <div className="insight-scenarios">{Object.entries(scenarios).map(([key, { label }]) =>
          <label key={key}><input type="radio" name={questionId} value={key} checked={scenario === key}
            onChange={() => { clear(busy ? "cancelled" : "idle"); setScenario(key as InsightScenario); }} />{label}</label>)}</div>
      </fieldset>
      <p id={questionId} className="insight-question">{scenarios[scenario].question}</p>
      <Scope scope={state.kind === "result" ? state.result.analysisScope : state.kind === "failure" ? state.error.scope : undefined} />
      <div className="insight-actions">
        <Button ref={generate} type="submit" size="small" aria-disabled={busy} aria-describedby={questionId}>Generate insight</Button>
        {busy && <Button type="button" size="small" variant="secondary" onClick={() => { clear("cancelled"); generate.current?.focus(); }}>Cancel analysis</Button>}
        {state.kind === "result" && <Button type="button" size="small" variant="secondary" onClick={() => { clear(); generate.current?.focus(); }}>Clear insight</Button>}
      </div>
    </form>
    <div role="status" className="insight-status">
      {busy && "Analyzing recorded evidence…"}
      {state.kind === "cancelled" && "Analysis cancelled."}
      {state.kind === "result" && <span className="insight-sr-only">Decision insight loaded.</span>}
    </div>
    <div aria-busy={busy}>
      {state.kind === "failure" && <Alert tone="error" announcement="urgent" className="dashboard-error">
        {state.error.message}{state.error.requestId && <> Request reference {state.error.requestId}.</>}
      </Alert>}
      {state.kind === "result" && <Result key={state.result.requestId} result={state.result} mapAvailable={mapAvailable}
        overlay={overlay} onOverlayChange={onOverlayChange} onAreaInteraction={onAreaInteraction} />}
    </div>
  </section>;
}
