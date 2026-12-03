import { Button, Input, Select, Textarea } from "@shaobangzhu/clu-ui";
import { PlatformOptions, platformLabel, type DeliveryPlatform } from "./platform";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { DialogFrame } from "./DialogFrame";
import { formatDuration } from "./duration";
import { getPayment, listHistoricalSettlementScenarios, savePayment, paymentError,
  type EarningsAdjustment, type HistoricalSettlementScenario, type ScenarioEstimate, type SettlementDetails, type Reconciliation } from "./earningsApi";

export function PaymentModal({ payment, onClose, onSaved }: {
  payment: EarningsAdjustment | null; onClose: () => void; onSaved: () => void;
}) {
  const id = useId();
  const [platform, setPlatform] = useState<DeliveryPlatform | "">(payment?.platform ?? "");
  const [platformReviewed, setPlatformReviewed] = useState(false);
  const platformChanged = !!payment && platform !== (payment.platform ?? "");
  const [date, setDate] = useState(payment?.paymentDate ?? "");
  const [amount, setAmount] = useState(payment ? String(payment.amount) : "");
  const [start, setStart] = useState(payment?.coverageStartDate ?? "");
  const [end, setEnd] = useState(payment?.coverageEndDate ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");
  const [coverageConfirmed, setCoverageConfirmed] = useState(!!payment?.platform && payment.sessionCoverageConfirmed === true);
  const details = payment?.settlementDetails;
  const [hours, setHours] = useState(details?.engagedSeconds === undefined ? "" : String(Math.floor(details.engagedSeconds / 3600)));
  const [minutes, setMinutes] = useState(details?.engagedSeconds === undefined ? "" : String(Math.floor(details.engagedSeconds % 3600 / 60)));
  const [seconds, setSeconds] = useState(details?.engagedSeconds === undefined ? "" : String(details.engagedSeconds % 60));
  const [miles, setMiles] = useState(details?.engagedMiles === undefined ? "" : String(details.engagedMiles));
  const [eligible, setEligible] = useState(details?.eligibleEarningsExcludingTips === undefined ? "" : String(details.eligibleEarningsExcludingTips));
  const [guarantee, setGuarantee] = useState(details?.reportedGuaranteedAmount === undefined ? "" : String(details.reportedGuaranteedAmount));
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(null);
  const [reconciliationError, setReconciliationError] = useState("");
  const [reconciliationChanged, setReconciliationChanged] = useState(false);
  const [scenarios, setScenarios] = useState<HistoricalSettlementScenario[]>([]);
  const [scenarioError, setScenarioError] = useState(false);
  const paymentId = payment?.id;
  useEffect(() => {
    if (!paymentId) return;
    const controller = new AbortController(); let active = true;
    getPayment(paymentId, controller.signal).then((result) => {
      if (active) setReconciliation(result.reconciliation);
    }).catch(() => { if (active) setReconciliationError("Could not load saved reconciliation. Reopen to retry."); });
    listHistoricalSettlementScenarios(paymentId, controller.signal).then((rows) => {
      if (active) setScenarios(rows);
    }).catch(() => { if (active) setScenarioError(true); });
    return () => { active = false; controller.abort(); };
  }, [paymentId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    setError("");
    const value = Number(amount);
    if (!date || !amount.trim() || !Number.isFinite(value) || value <= 0 || Math.abs(value * 100 - Math.round(value * 100)) > 1e-7) {
      setError("Enter a payment date and a positive amount with up to two decimal places."); return;
    }
    if (!payment && !platform) { setError("Select a platform before saving."); return; }
    if (Boolean(start) !== Boolean(end) || (start && start > end)) {
      setError("Supply both coverage dates with start on or before end."); return;
    }
    const components = [hours, minutes, seconds];
    const numeric = components.map((part) => part.trim() ? Number(part) : 0);
    const hasTime = components.some((part) => part.trim());
    const engagedSeconds = numeric[0] * 3600 + numeric[1] * 60 + numeric[2];
    if (hasTime && (numeric.some((part) => !Number.isSafeInteger(part) || part < 0) || numeric[1] > 59 || numeric[2] > 59 || !Number.isSafeInteger(engagedSeconds))) {
      setError("Engaged time requires nonnegative whole hours and minutes/seconds from 0 to 59."); return;
    }
    const optionalValues = [miles, eligible, guarantee];
    if (optionalValues.some((part, index) => part.trim() && (!Number.isFinite(Number(part)) || Number(part) < 0 ||
      (index > 0 && (!Number.isSafeInteger(Math.round(Number(part) * 100)) || Math.abs(Number(part) * 100 - Math.round(Number(part) * 100)) > 1e-7))))) {
      setError("Enter nonnegative settlement values; currency allows up to two decimal places."); return;
    }
    const entered: SettlementDetails = {
      ...(hasTime ? { engagedSeconds } : {}),
      ...(miles.trim() ? { engagedMiles: Number(miles) } : {}),
      ...(eligible.trim() ? { eligibleEarningsExcludingTips: Number(eligible) } : {}),
      ...(guarantee.trim() ? { reportedGuaranteedAmount: Number(guarantee) } : {})
    };
    // Send only changed nested fields on edit, so untouched observations are preserved.
    const settlementPatch: { [K in keyof SettlementDetails]?: number | null } = {};
    for (const key of ["engagedSeconds", "engagedMiles", "eligibleEarningsExcludingTips", "reportedGuaranteedAmount"] as const) {
      if (entered[key] !== details?.[key]) settlementPatch[key] = entered[key] ?? null;
    }
    const settlementPayload = payment
      ? Object.keys(settlementPatch).length ? { settlementDetails: Object.keys(entered).length ? settlementPatch : null } : {}
      : Object.keys(entered).length ? { settlementDetails: entered } : {};
    pending.current = true; setBusy(true);
    try {
      await savePayment({ ...(platform ? { platform } : {}), type: "prop22_guarantee", paymentDate: date, amount: value,
        ...(start ? { coverageStartDate: start, coverageEndDate: end } : payment ? { coverageStartDate: null, coverageEndDate: null } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : payment ? { notes: null } : {}),
        ...settlementPayload,
        ...(platformChanged ? { sessionCoverageConfirmed: false } : platform && coverageConfirmed !== (payment?.sessionCoverageConfirmed === true) ? { sessionCoverageConfirmed: coverageConfirmed } : {})
      }, payment?.id);
      onSaved();
    } catch { setError(paymentError()); }
    finally { pending.current = false; setBusy(false); }
  }
  return <DialogFrame title={payment ? "Edit Prop 22 Payment" : "Add Prop 22 Payment"} onClose={onClose} busy={busy} className="delivery-dialog">
    <p className="dialog-intro">Record the adjustment received. Coverage dates are optional and do not allocate earnings.</p>
    <form onSubmit={submit} noValidate aria-busy={busy} onChange={() => setReconciliationChanged(true)}>
      <div className="form-grid">
        <div className="form-field"><label htmlFor={`${id}-platform`}>Payment Platform{!payment && " *"}</label>
          <Select id={`${id}-platform`} value={platform} disabled={busy} required={!payment} onChange={(event) => { setPlatform(event.target.value as DeliveryPlatform | ""); setCoverageConfirmed(false); setPlatformReviewed(true); }}>
            <PlatformOptions legacy={!!payment && !payment.platform} />
          </Select>
        </div>
        <div className="form-field"><label htmlFor={`${id}-date`}>Payment Date *</label><Input id={`${id}-date`} type="date" required value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} data-autofocus /></div>
        <div className="form-field"><label htmlFor={`${id}-amount`}>Amount Received *</label><Input id={`${id}-amount`} type="number" min="0.01" step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy} /></div>
        <div className="form-field"><label htmlFor={`${id}-start`}>Coverage Start Date</label><Input id={`${id}-start`} type="date" value={start} onChange={(e) => setStart(e.target.value)} disabled={busy} /></div>
        <div className="form-field"><label htmlFor={`${id}-end`}>Coverage End Date</label><Input id={`${id}-end`} type="date" value={end} onChange={(e) => setEnd(e.target.value)} disabled={busy} /></div>
        <div className="form-field form-wide"><label htmlFor={`${id}-notes`}>Optional Notes</label><Textarea id={`${id}-notes`} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={busy} /></div>
      </div>
      <div className="form-field coverage-confirmation">
        <label><input type="checkbox" checked={coverageConfirmed} onChange={(e) => setCoverageConfirmed(e.target.checked)} disabled={busy || !platform || platformChanged} /> I have recorded all {platform ? platformLabel(platform) : "platform"} deliveries and sessions for this settlement period.</label>
        <p className="duration-help">This manual confirmation enables full-period efficiency when coverage dates and consistency checks pass. It does not change received income or prove that no activity is missing.</p>
      </div>
      {!platform && <p className="duration-help">Platform attribution is missing. Previous confirmation does not verify platform-specific coverage.</p>}
      {payment && platformReviewed && <p role="status" className="duration-help">Review coverage again after changing platform. Existing statement values are preserved and require review. Save the platform correction, then reopen to confirm coverage.</p>}
      <details className="settlement-details">
        <summary>Settlement Details (Optional)</summary>
        <p className="duration-help">Enter official platform statement observations, not totals inferred from deliveries. Leave unknown values blank.</p>
        <div className="form-grid">
          <fieldset className="duration-group form-wide" disabled={busy}>
            <legend>Engaged Time</legend>
            <div className="duration-inputs">
              <div className="form-field"><label htmlFor={`${id}-hours`}>Hours</label><Input id={`${id}-hours`} type="number" min="0" step="1" value={hours} onChange={(e) => setHours(e.target.value)} /></div>
              <div className="form-field"><label htmlFor={`${id}-minutes`}>Minutes</label><Input id={`${id}-minutes`} type="number" min="0" max="59" step="1" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></div>
              <div className="form-field"><label htmlFor={`${id}-seconds`}>Seconds</label><Input id={`${id}-seconds`} type="number" min="0" max="59" step="1" value={seconds} onChange={(e) => setSeconds(e.target.value)} /></div>
            </div>
          </fieldset>
          <div className="form-field"><label htmlFor={`${id}-miles`}>Engaged Miles</label><Input id={`${id}-miles`} type="number" min="0" step="any" value={miles} onChange={(e) => setMiles(e.target.value)} disabled={busy} /></div>
          <div className="form-field"><label htmlFor={`${id}-eligible`}>Eligible Earnings (Excluding Tips)</label><Input id={`${id}-eligible`} type="number" min="0" step="0.01" value={eligible} onChange={(e) => setEligible(e.target.value)} disabled={busy} /></div>
          <div className="form-field form-wide"><label htmlFor={`${id}-guarantee`}>{platform ? platformLabel(platform) : "Platform"} Reported Guaranteed Amount</label><Input id={`${id}-guarantee`} type="number" min="0" step="0.01" value={guarantee} onChange={(e) => setGuarantee(e.target.value)} disabled={busy} /></div>
        </div>
        <section className="settlement-reconciliation" aria-label="Saved settlement reconciliation" aria-live="polite">
          {reconciliationChanged ? <p>Save changes, then reopen to view updated reconciliation.</p>
            : reconciliationError ? <p>{reconciliationError}</p>
            : payment && !reconciliation ? <p>Loading saved reconciliation…</p>
            : <>
              <p>Status: <strong>{reconciliation?.status === "matched" ? "Matched" : reconciliation?.status === "mismatch" ? "Needs review" : "Insufficient data"}</strong></p>
              {reconciliation?.expectedAdjustment !== null && reconciliation?.expectedAdjustment !== undefined && <dl>
                <div><dt>Received Adjustment</dt><dd>{money(reconciliation.receivedAdjustment)}</dd></div>
                <div><dt>Expected Adjustment</dt><dd>{money(reconciliation.expectedAdjustment)}</dd></div>
                <div><dt>Difference</dt><dd>{money(reconciliation.difference!)}</dd></div>
              </dl>}
            </>}
          <p className="duration-help">Diagnostic comparison only; offsets or corrections may require statement review. Received income is never replaced.</p>
        </section>
      </details>
      {scenarios.length > 0 && <section className="settlement-details historical-settlement" aria-labelledby={`${id}-historical`}>
        <h3 id={`${id}-historical`}>Historical Settlement Estimate</h3>
        {scenarios.length > 1 && <p>Each scenario represents an alternative coverage assumption.</p>}
        {scenarios.map((scenario) => <HistoricalEstimate key={`${scenario.runId}/${scenario.scenarioId}`} scenario={scenario} />)}
      </section>}
      {scenarioError && <p role="status" className="duration-help">Historical settlement estimates could not be loaded.</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions"><Button type="button" variant="secondary" size="small" onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" size="small" type="submit" disabled={busy}>{busy ? "Saving…" : "Save Payment"}</Button></div>
    </form>
  </DialogFrame>;
}

function HistoricalEstimate({ scenario }: { scenario: HistoricalSettlementScenario }) {
  const fields = scenario.fields;
  return <div className="settlement-reconciliation">
    <p><strong>Hypothetical coverage</strong> {scenario.coverageStartDate} to {scenario.coverageEndDateExclusive} (end date excluded)</p>
    <p><strong>{scenario.coverageScope === "partial_period" ? "Partial period estimate. Some activity is outside modeled coverage." : "Conditional full-period estimate."}</strong></p>
    <p>{scenario.coverageAssumptions}</p>
    <dl>
      <Estimate label="Estimated engaged time" estimate={fields.estimatedEngagedSeconds} format={(value) => formatDuration(value) || "0 sec"} />
      <Estimate label="Estimated engaged miles" estimate={fields.estimatedEngagedMiles} format={(value) => `${value.toLocaleString("en-US")} mi`} />
      <Estimate label="Estimated eligible earnings (excluding tips)" estimate={fields.estimatedEligibleEarningsExcludingTips} format={money} />
      <Estimate label="Modeled guarantee benchmark" estimate={fields.modeledGuaranteeBenchmark} format={money} />
      {fields.reconciliationImpliedGuarantee && <Estimate label="Reconciliation-implied guarantee estimate" estimate={fields.reconciliationImpliedGuarantee} format={money} />}
    </dl>
    <p>Estimate confidence is {scenario.confidence}.</p>
    <p>{scenario.limitations}</p>
  </div>;
}

function Estimate({ label, estimate, format }: { label: string; estimate?: ScenarioEstimate; format: (value: number) => string }) {
  return <div><dt>{label}</dt><dd>{estimate ? format(estimate.value) : "Unknown"}
    {estimate?.bounds && <small className="provenance-note">Range {format(estimate.bounds.low)} to {format(estimate.bounds.high)}</small>}</dd></div>;
}

function money(value: number) { return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value); }
