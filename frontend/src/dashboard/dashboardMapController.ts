import { ignoreArcgisTrace, traceArcgisPromise, type ArcgisTrace } from "./arcgisDiagnostics";
import type { DashboardData, DestinationHeatmapData, Metric } from "./api";
import type { ArcgisRuntime } from "./arcgisRuntime";
import { previewAreaId, type AreaInteraction, type InsightOverlay, type PickupArea } from "./pickupAreas";
import { HOME_REFERENCE_SVG, type HomeReference } from "./homeReference";

export type PickupLocation = DashboardData["map"]["pickupVolume"][number];
export type DiversityLocation = DashboardData["map"]["merchantDiversity"][number];
export type DestinationCell = DestinationHeatmapData["cells"][number];

type Graphic = InstanceType<ArcgisRuntime["Graphic"]>;
type AreaId = PickupArea["clusterEvidenceId"];
type ScreenPoint = { x: number; y: number };
type MarkerState = "normal" | "preview" | "selected";

export class DashboardMapController {
  private readonly view: InstanceType<ArcgisRuntime["MapView"]>;
  private readonly merchantLayer: InstanceType<ArcgisRuntime["FeatureLayer"]>;
  private readonly destinationLayer: InstanceType<ArcgisRuntime["FeatureLayer"]>;
  private readonly handles: { remove(): void }[] = [];
  private readonly ready: Promise<void>;
  private merchantEdits: Promise<void> = Promise.resolve();
  private destinationEdits: Promise<void> = Promise.resolve();
  private displayedMerchants = new Map<string, number>();
  private displayedCells = new Map<string, number>();
  private nextMerchantObjectId = 1;
  private nextCellObjectId = 1;
  private pickupRows: PickupLocation[] = [];
  private destinationCells: DestinationCell[] = [];
  private merchantSignature = "[],[]";
  private destinationSignature = "[]";
  private metric: Metric = "pickupVolume";
  private merchantUpdating = false;
  private destinationUpdating = false;
  private destinationPending = false;
  private merchantRevision = 0;
  private destinationRevision = 0;
  private overlay: InsightOverlay | null = null;
  private readonly overlayGraphics = new Map<Graphic, AreaId>();
  private hitTargets: Graphic[] = [];
  private readonly areaGraphics = new Map<AreaId, {
    graphics: Graphic[];
    symbols: Record<MarkerState, { badge: Graphic["symbol"]; pickup: Graphic["symbol"] }>;
    state: MarkerState;
  }>();
  private overlayHandles: { remove(): void }[] = [];
  private overlayRevision = 0;
  private clickRevision = 0;
  private hoverRevision = 0;
  private hoverFrame: number | null = null;
  private hoverPending: object | null = null;
  private hoverPoint: ScreenPoint | null = null;
  private navigation: AbortController | null = null;
  private normalViewpoint: InstanceType<ArcgisRuntime["MapView"]>["viewpoint"] | null = null;
  private destroyed = false;

  constructor(
    container: HTMLDivElement,
    private readonly arcgis: ArcgisRuntime,
    private readonly onError: (message: string) => void,
    private readonly onUpdating: (value: boolean) => void,
    home: HomeReference | null = null,
    onInitialized: () => void = () => {},
    private readonly trace: ArcgisTrace = ignoreArcgisTrace,
    private readonly onAreaInteraction: (areas: PickupArea[], interaction: AreaInteraction) => void = () => {}
  ) {
    trace("map:construct");
    const map = new arcgis.Map({ basemap: "arcgis/light-gray/base" });
    trace("merchant-layer:construct");
    this.merchantLayer = new arcgis.FeatureLayer({
      title: "Observed merchant pickups",
      source: [], geometryType: "point", spatialReference: { wkid: 4326 },
      objectIdField: "ObjectID", outFields: ["*"],
      fields: [
        { name: "ObjectID", type: "oid" }, { name: "merchantId", type: "string" },
        { name: "merchantName", type: "string" }, { name: "category", type: "string" },
        { name: "deliveryCount", type: "integer" }, { name: "merchantWeight", type: "integer" },
        { name: "totalKnownEarnings", type: "double" }, { name: "averageEarnings", type: "double" },
        { name: "sampleCount", type: "integer" }
      ],
      popupTemplate: new arcgis.PopupTemplate({
        title: "{merchantName}",
        content: [{ type: "fields", fieldInfos: [
          { fieldName: "category", label: "Category" },
          { fieldName: "deliveryCount", label: "Observed deliveries" },
          { fieldName: "totalKnownEarnings", label: "Total known earnings (USD)", format: { places: 2, digitSeparator: true } },
          { fieldName: "averageEarnings", label: "Average earnings (USD)", format: { places: 2, digitSeparator: true } },
          { fieldName: "sampleCount", label: "Average sample count" }
        ] }]
      })
    });
    trace("destination-layer:construct");
    this.destinationLayer = new arcgis.FeatureLayer({
      title: "Generalized observed destination activity",
      source: [], geometryType: "point", spatialReference: { wkid: 4326 },
      objectIdField: "ObjectID", outFields: ["ObjectID", "count"],
      fields: [{ name: "ObjectID", type: "oid" }, { name: "count", type: "integer" }],
      popupEnabled: false, popupTemplate: null, visible: false, listMode: "hide"
    });
    map.add(this.merchantLayer);
    map.add(this.destinationLayer);
    trace("mapview:construct");
    this.view = new arcgis.MapView({ container, map, center: [-117.58, 33.97], zoom: 11 });
    trace("mapview:constructed");
    // One local reference per view, outside data-driven FeatureLayers and renderers.
    if (home) {
      this.view.graphics.add(new arcgis.Graphic({
        geometry: new arcgis.Point({ longitude: home.longitude, latitude: home.latitude, spatialReference: { wkid: 4326 } }),
        symbol: new arcgis.PictureMarkerSymbol({
          url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(HOME_REFERENCE_SVG)}`, width: "30px", height: "30px"
        }),
        attributes: { name: "Home" }, popupTemplate: null
      }));
    }
    this.handles.push(this.view.on("layerview-create-error", () => {
      if (!this.destroyed) this.onError("A map layer could not be displayed.");
    }));
    this.ready = Promise.all([traceArcgisPromise(trace, "view", this.view.when()), traceArcgisPromise(trace, "merchant-layer", this.merchantLayer.when()), traceArcgisPromise(trace, "destination-layer", this.destinationLayer.when())]).then(() => {
      if (this.destroyed) return;
      onInitialized();
      void traceArcgisPromise(trace, "merchant-layerview", this.view.whenLayerView(this.merchantLayer)).then((layerView) => {
        if (this.destroyed) return;
        this.handles.push(this.arcgis.reactiveUtils.watch(() => layerView.updating, (value) => {
          this.merchantUpdating = value;
          this.emitUpdating();
        }, { initial: true }));
      }).catch(() => { if (!this.destroyed) this.onError("The merchant map layer could not be displayed."); });
      void traceArcgisPromise(trace, "destination-layerview", this.view.whenLayerView(this.destinationLayer)).then((layerView) => {
        if (this.destroyed) return;
        this.handles.push(this.arcgis.reactiveUtils.watch(() => layerView.updating, (value) => {
          this.destinationUpdating = value;
          this.emitUpdating();
        }, { initial: true }));
      }).catch(() => { if (!this.destroyed) this.onError("The destination heatmap layer could not be displayed."); });
    });
    void this.ready.catch(() => {
      if (!this.destroyed) this.onError("The map could not be initialized.");
    });
    this.setMetric("pickupVolume");
  }

  private emitUpdating() {
    if (!this.destroyed) this.onUpdating(this.metric === "destinationHeatmap" ? this.destinationUpdating : this.merchantUpdating);
  }

  private heatmap(field: string, largestWeight: number) {
    return new this.arcgis.HeatmapRenderer({
      // A lower base density than the SDK's 0.04 default keeps sparse observations visible.
      field, radius: 28, minDensity: 0, maxDensity: 0.004 * largestWeight,
      colorStops: [
        { ratio: 0, color: "rgba(42, 113, 245, 0)" },
        { ratio: 0.2, color: "rgba(72, 159, 255, 0.65)" },
        { ratio: 0.45, color: "rgba(79, 221, 176, 0.82)" },
        { ratio: 0.7, color: "rgba(255, 211, 65, 0.9)" },
        { ratio: 1, color: "rgba(239, 68, 68, 0.95)" }
      ]
    });
  }

  private merchantRenderer() {
    if (this.metric === "merchantDiversity") {
      const categories = [
        { value: "restaurant", label: "Restaurant", color: "#EF4444", glyph: "M7 6v5m3-5v5m-6-5v5q0 3 3 3v6m9-14v14m0-14q-4 3-4 8h4" },
        { value: "grocery", label: "Grocery", color: "#16A34A", glyph: "M4 10h16l-2 9H6zM8 10l3-5m5 5-3-5M9 13v3m6-3v3" },
        { value: "retail", label: "Retail", color: "#7C3AED", glyph: "M6 9h12l1 11H5zM9 9V7a3 3 0 0 1 6 0v2" },
        { value: "other", label: "Other", color: "#64748B", glyph: "M6 20V5h12v15M4 20h16M9 8h1m4 0h1m-6 4h1m4 0h1m-4 8v-4h2v4" }
      ];
      const uniqueValueInfos = categories.map(({ value, label, color, glyph }) => {
        // Explicit SVG dimensions support Firefox; icons are self-contained and equal in size.
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="${color}" stroke="white" stroke-width="1.5"/><path d="${glyph}" fill="none" stroke="white" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        return { value, label, symbol: new this.arcgis.PictureMarkerSymbol({
          url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, width: "24px", height: "24px"
        }) };
      });
      return new this.arcgis.UniqueValueRenderer({
        field: "category", uniqueValueInfos,
        defaultSymbol: uniqueValueInfos[3].symbol, defaultLabel: "Other"
      });
    }
    // Pickup activity is quantitative intensity; diversity uses equal category symbols.
    return this.heatmap("deliveryCount", Math.max(1, ...this.pickupRows.map((row) => row.deliveries)));
  }

  setMetric(metric: Metric): void {
    if (this.destroyed) return;
    this.metric = metric;
    this.view.closePopup();
    const destinationMode = metric === "destinationHeatmap";
    this.merchantLayer.visible = !destinationMode;
    this.merchantLayer.popupEnabled = !destinationMode;
    this.destinationLayer.visible = destinationMode && !this.destinationPending;
    this.destinationLayer.popupEnabled = false;
    this.merchantLayer.renderer = this.merchantRenderer();
    this.destinationLayer.renderer = this.heatmap("count", Math.max(1, ...this.destinationCells.map((cell) => cell.count)));
    this.emitUpdating();
  }

  setMerchantFeatures(pickupRows: PickupLocation[], diversityRows: DiversityLocation[]): void {
    if (this.destroyed) return;
    const signature = `${JSON.stringify(pickupRows)},${JSON.stringify(diversityRows)}`;
    if (signature === this.merchantSignature) return;
    this.merchantSignature = signature;
    this.pickupRows = pickupRows;
    this.merchantLayer.renderer = this.merchantRenderer();
    const weights = new Map(diversityRows.map((row) => [row.id, row.distinctMerchantCount]));
    const revision = ++this.merchantRevision;
    this.merchantEdits = this.merchantEdits.catch(() => undefined).then(async () => {
      await this.ready;
      if (this.destroyed || revision !== this.merchantRevision) return;
      const next = new Map<string, number>();
      const addFeatures: InstanceType<ArcgisRuntime["Graphic"]>[] = [];
      const addedIds: string[] = [];
      const updateFeatures: InstanceType<ArcgisRuntime["Graphic"]>[] = [];
      for (const row of pickupRows) {
        const existingObjectId = this.displayedMerchants.get(row.id);
        const objectId = existingObjectId ?? this.nextMerchantObjectId++;
        next.set(row.id, objectId);
        const graphic = new this.arcgis.Graphic({
          geometry: new this.arcgis.Point({
            longitude: row.location.coordinates[0], latitude: row.location.coordinates[1], spatialReference: { wkid: 4326 }
          }),
          attributes: {
            ObjectID: objectId, merchantId: row.id, merchantName: row.name,
            category: row.category, deliveryCount: row.deliveries,
            merchantWeight: weights.get(row.id) ?? 0,
            totalKnownEarnings: row.totalEarnings, averageEarnings: row.averageEarnings,
            sampleCount: row.sampleCount
          }
        });
        if (existingObjectId !== undefined) updateFeatures.push(graphic);
        else { addFeatures.push(graphic); addedIds.push(row.id); }
      }
      const deleteFeatures = [...this.displayedMerchants].filter(([id]) => !next.has(id)).map(([, objectId]) => ({ objectId }));
      const result = await this.merchantLayer.applyEdits({
        ...(deleteFeatures.length ? { deleteFeatures } : {}),
        ...(addFeatures.length ? { addFeatures } : {}),
        ...(updateFeatures.length ? { updateFeatures } : {})
      });
      if (this.destroyed) return;
      if ([...result.addFeatureResults, ...result.updateFeatureResults, ...result.deleteFeatureResults].some((item) => item.error)) {
        throw new Error("Merchant feature edit failed");
      }
      for (const [index, id] of addedIds.entries()) {
        const objectId = result.addFeatureResults[index]?.objectId;
        if (typeof objectId !== "number") throw new Error("Merchant feature ID missing");
        next.set(id, objectId);
        this.nextMerchantObjectId = Math.max(this.nextMerchantObjectId, objectId + 1);
      }
      this.displayedMerchants = next;
    }).catch(() => {
      if (!this.destroyed) {
        this.merchantSignature = "";
        this.onError("The merchant locations could not be updated.");
      }
    });
  }

  setDestinationCells(cells: DestinationCell[]): void {
    if (this.destroyed) return;
    const signature = JSON.stringify(cells);
    if (signature === this.destinationSignature) return;
    this.destinationSignature = signature;
    this.destinationCells = cells;
    this.destinationPending = true;
    this.destinationLayer.visible = false;
    this.destinationLayer.renderer = this.heatmap("count", Math.max(1, ...cells.map((cell) => cell.count)));
    const revision = ++this.destinationRevision;
    this.destinationEdits = this.destinationEdits.catch(() => undefined).then(async () => {
      await this.ready;
      if (this.destroyed || revision !== this.destinationRevision) return;
      const next = new Map<string, number>();
      const addFeatures: InstanceType<ArcgisRuntime["Graphic"]>[] = [];
      const addedKeys: string[] = [];
      const updateFeatures: InstanceType<ArcgisRuntime["Graphic"]>[] = [];
      for (const cell of cells) {
        const key = cell.location.coordinates.join(",");
        const existingObjectId = this.displayedCells.get(key);
        const objectId = existingObjectId ?? this.nextCellObjectId++;
        next.set(key, objectId);
        const graphic = new this.arcgis.Graphic({
          ...(existingObjectId !== undefined ? {} : { geometry: new this.arcgis.Point({
            longitude: cell.location.coordinates[0], latitude: cell.location.coordinates[1], spatialReference: { wkid: 4326 }
          }) }),
          attributes: { ObjectID: objectId, count: cell.count }
        });
        if (existingObjectId !== undefined) updateFeatures.push(graphic);
        else { addFeatures.push(graphic); addedKeys.push(key); }
      }
      const deleteFeatures = [...this.displayedCells].filter(([key]) => !next.has(key)).map(([, objectId]) => ({ objectId }));
      const result = await this.destinationLayer.applyEdits({
        ...(deleteFeatures.length ? { deleteFeatures } : {}),
        ...(addFeatures.length ? { addFeatures } : {}),
        ...(updateFeatures.length ? { updateFeatures } : {})
      });
      if (this.destroyed) return;
      if ([...result.addFeatureResults, ...result.updateFeatureResults, ...result.deleteFeatureResults].some((item) => item.error)) {
        throw new Error("Destination feature edit failed");
      }
      for (const [index, key] of addedKeys.entries()) {
        const objectId = result.addFeatureResults[index]?.objectId;
        if (typeof objectId !== "number") throw new Error("Destination feature ID missing");
        next.set(key, objectId);
        this.nextCellObjectId = Math.max(this.nextCellObjectId, objectId + 1);
      }
      this.displayedCells = next;
      if (revision === this.destinationRevision) {
        this.destinationPending = false;
        this.destinationLayer.visible = this.metric === "destinationHeatmap";
      }
    }).catch(() => {
      if (!this.destroyed) {
        this.destinationSignature = "";
        this.destinationPending = false;
        this.onError("The destination heatmap could not be updated.");
      }
    });
  }

  setInsightOverlay(overlay: InsightOverlay | null): void {
    if (this.destroyed || this.overlay === overlay) return;
    const previous = this.overlay;
    this.overlay = overlay;
    if (overlay && overlay.areas === previous?.areas) {
      this.refreshMarkers(overlay);
      if (overlay.focusRequest !== previous.focusRequest) {
        this.clickRevision++;
        this.resetHover();
        this.focusArea(overlay.focusRequest);
      }
      return;
    }

    this.clearOverlay();
    if (!overlay) return;
    const { areas } = overlay;
    const revision = this.overlayRevision;
    void this.ready.then(() => {
      if (this.destroyed || this.overlayRevision !== revision || !this.overlay) return;
      for (const area of areas) this.addArea(area);
      const groups = [...this.areaGraphics.values()];
      // Keep every numbered badge above the supplemental pickup markers.
      this.hitTargets = [...groups.flatMap(({ graphics }) => graphics.slice(1)), ...groups.map(({ graphics }) => graphics[0])];
      this.view.graphics.addMany(this.hitTargets);
      this.refreshMarkers(this.overlay);
      this.overlayHandles = [
        this.view.on("pointer-move", (event) => {
          this.hoverPoint = { x: event.x, y: event.y };
          this.hoverRevision++;
          this.scheduleHover();
        }),
        this.view.on("pointer-leave", () => {
          this.resetHover();
          this.onAreaInteraction(areas, { type: "mapHover" });
        }),
        this.view.on("click", async (event) => {
          const click = ++this.clickRevision;
          const areaId = await this.hitArea(event);
          if (areaId && revision === this.overlayRevision && click === this.clickRevision) {
            this.resetHover();
            this.onAreaInteraction(areas, { type: "mapSelect", areaId });
          }
        })
      ];
      this.focusArea(this.overlay.focusRequest);
    }).catch(() => {
      if (this.destroyed || this.overlayRevision !== revision) return;
      this.setInsightOverlay(null);
      this.onError("The AI pickup overlay could not be displayed.");
    });
  }

  private addArea(area: PickupArea) {
    const { clusterEvidenceId, number, color, cellId, merchants, recommended } = area;
    const symbol = (isBadge: boolean, state: MarkerState) => {
      const outline = state === "selected" ? "#152339" : "white";
      const weight = state === "normal" ? 1.5 : 3;
      const shape = isBadge
        ? `<circle cx="16" cy="16" r="13" fill="${color}" stroke="${outline}" stroke-width="${weight}"/><text x="16" y="20" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="bold" fill="white">${number}</text>`
        : `<path d="M16 7l9 9-9 9-9-9z" fill="${color}" stroke="${outline}" stroke-width="${weight}"/>`;
      const recommendation = isBadge && recommended
        ? '<circle cx="25" cy="7" r="4" fill="#ffd779" stroke="#152339" stroke-width="1.5"/>' : "";
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${shape}${recommendation}</svg>`;
      const size = isBadge ? (state === "normal" ? 32 : 40) : (state === "normal" ? 25 : 32);
      return new this.arcgis.PictureMarkerSymbol({
        url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, width: `${size}px`, height: `${size}px`
      });
    };
    const symbols = {
      normal: { badge: symbol(true, "normal"), pickup: symbol(false, "normal") },
      preview: { badge: symbol(true, "preview"), pickup: symbol(false, "preview") },
      selected: { badge: symbol(true, "selected"), pickup: symbol(false, "selected") }
    };
    const graphics = merchants.map(({ location }, index) => {
      const [longitude, latitude] = location.coordinates;
      // Put the badge at an actual public pickup reference.
      const isBadge = index === 0;
      return new this.arcgis.Graphic({
        geometry: new this.arcgis.Point({ longitude, latitude, spatialReference: { wkid: 4326 } }),
        symbol: isBadge ? symbols.normal.badge : symbols.normal.pickup,
        attributes: { areaNumber: number, clusterEvidenceId, cellId, isBadge }, popupTemplate: null
      });
    });
    for (const graphic of graphics) this.overlayGraphics.set(graphic, clusterEvidenceId);
    this.areaGraphics.set(clusterEvidenceId, { graphics, symbols, state: "normal" });
  }

  private refreshMarkers(overlay: InsightOverlay) {
    const preview = previewAreaId(overlay);
    for (const [areaId, area] of this.areaGraphics) {
      const state = areaId === overlay.selectedAreaId ? "selected" : areaId === preview ? "preview" : "normal";
      if (state === area.state) continue;
      area.state = state;
      area.graphics.forEach((graphic, index) => { graphic.symbol = index === 0 ? area.symbols[state].badge : area.symbols[state].pickup; });
    }
  }

  private async hitArea(point: ScreenPoint) {
    try {
      const { results } = await this.view.hitTest(point, { include: this.hitTargets });
      for (const hit of results) {
        if (hit.type !== "graphic") continue;
        const areaId = this.overlayGraphics.get(hit.graphic);
        if (areaId) return areaId;
      }
    } catch { /* Hit testing can be interrupted when the view or layer view changes. */ }
  }

  private scheduleHover() {
    if (this.hoverFrame !== null || this.hoverPending || !this.hoverPoint) return;
    this.hoverFrame = requestAnimationFrame(async () => {
      this.hoverFrame = null;
      const point = this.hoverPoint;
      const areas = this.overlay?.areas;
      if (!point || !areas) return;
      this.hoverPoint = null;
      const pending = {};
      this.hoverPending = pending;
      const revision = this.hoverRevision;
      const areaId = await this.hitArea(point);
      if (this.hoverPending !== pending) return;
      this.hoverPending = null;
      if (revision === this.hoverRevision) this.onAreaInteraction(areas, { type: "mapHover", areaId });
      this.scheduleHover();
    });
  }

  private resetHover() {
    this.hoverRevision++;
    this.hoverPoint = null;
    if (this.hoverFrame !== null) cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = null;
  }

  private focusArea(request: InsightOverlay["focusRequest"]) {
    this.navigation?.abort();
    this.navigation = null;
    const area = request && this.areaGraphics.get(request.areaId);
    if (!area) return;
    const controller = new AbortController();
    this.navigation = controller;
    this.normalViewpoint ??= this.view.viewpoint.clone();
    this.view.closePopup();
    const target = area.graphics.map(({ geometry }) => geometry!);
    void this.view.goTo({ target, zoom: 14 }, { animate: false, signal: controller.signal }).catch((error: unknown) => {
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) return;
      this.setInsightOverlay(null);
      this.onError("The AI pickup overlay could not be displayed.");
    }).finally(() => {
      if (this.navigation === controller) this.navigation = null;
    });
  }

  private clearOverlay() {
    this.overlayRevision++;
    this.resetHover();
    this.hoverPending = null;
    this.navigation?.abort();
    this.navigation = null;
    for (const handle of this.overlayHandles) handle.remove();
    this.overlayHandles = [];
    if (this.hitTargets.length) this.view.graphics.removeMany(this.hitTargets);
    this.hitTargets = [];
    this.overlayGraphics.clear();
    this.areaGraphics.clear();
    if (this.normalViewpoint && !this.destroyed) this.view.viewpoint = this.normalViewpoint;
    this.normalViewpoint = null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.trace("controller:destroy");
    this.destroyed = true;
    this.overlay = null;
    this.clearOverlay();
    this.merchantRevision += 1;
    this.destinationRevision += 1;
    this.handles.forEach((handle) => handle.remove());
    this.handles.length = 0;
    this.view.destroy();
  }
}
