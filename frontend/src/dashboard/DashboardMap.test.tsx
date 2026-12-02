import { StrictMode } from "react";
import { getBrowserMapStatus, resetBrowserMapStatus } from "../settings/browserStatus";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { DashboardMap } from "./DashboardMap";
import type { ArcgisRuntime } from "./arcgisRuntime";
import type { InsightOverlay, PickupArea } from "./pickupAreas";
import type { DestinationCell, DiversityLocation, PickupLocation } from "./dashboardMapController";

const { loadArcgisMock } = vi.hoisted(() => ({ loadArcgisMock: vi.fn() }));
vi.mock("./arcgisRuntime", () => ({ loadArcgis: loadArcgisMock }));

class FakeMap {
  static instances: FakeMap[] = [];
  layers: unknown[] = [];
  constructor(public options: unknown) { FakeMap.instances.push(this); }
  add(layer: unknown) { this.layers.push(layer); }
}
class FakeMapView {
  static instances: FakeMapView[] = [];
  static whenPromise: Promise<void> | null = null;
  static destinationLayerViewGate: Promise<void> | null = null;
  removeEvent = vi.fn();
  destroy = vi.fn();
  closePopup = vi.fn();
  viewpoint = { name: "normal", clone() { return { ...this }; } };
  goTo = vi.fn(async (_target: unknown, _options: { signal: AbortSignal }) => {
    this.viewpoint = { ...this.viewpoint, name: "focused" };
  });
  graphics = {
    items: [] as FakeGraphic[],
    add: vi.fn((graphic: FakeGraphic) => { this.graphics.items.push(graphic); }),
    addMany: vi.fn((graphics: FakeGraphic[]) => { this.graphics.items.push(...graphics); }),
    removeMany: vi.fn((graphics: FakeGraphic[]) => { this.graphics.items = this.graphics.items.filter((graphic) => !graphics.includes(graphic)); })
  };
  listeners = new Map<string, (event: { x: number; y: number }) => void>();
  on = vi.fn((event: string, listener: (event: { x: number; y: number }) => void) => {
    this.listeners.set(event, listener);
    return { remove: () => { this.listeners.delete(event); this.removeEvent(); } };
  });
  hitTest = vi.fn<(_point: unknown, _options: { include: FakeGraphic[] }) =>
    Promise<{ results: { type: string; graphic: FakeGraphic }[] }>>(async () => ({ results: [] }));
  when = vi.fn(() => FakeMapView.whenPromise ?? Promise.resolve());
  whenLayerView = vi.fn(async (layer: FakeFeatureLayer) => {
    if (layer.options.title === "Generalized observed destination activity") await FakeMapView.destinationLayerViewGate;
    return { updating: false };
  });
  constructor(public options: unknown) { FakeMapView.instances.push(this); }
}
class FakeFeatureLayer {
  static instances: FakeFeatureLayer[] = [];
  static firstEditGate: Promise<void> | null = null;
  renderer: unknown;
  visible: boolean;
  popupEnabled: boolean;
  popupTemplate: unknown;
  edits: Array<{ addFeatures?: FakeGraphic[]; updateFeatures?: FakeGraphic[]; deleteFeatures?: { objectId: number }[] }> = [];
  private nextObjectId = 1;
  private featureIds = new Set<number>();
  when = vi.fn(async () => undefined);
  applyEdits = vi.fn(async (edit: { addFeatures?: FakeGraphic[]; updateFeatures?: FakeGraphic[]; deleteFeatures?: { objectId: number }[] }) => {
    this.edits.push(edit);
    if (this.edits.length === 1 && FakeFeatureLayer.firstEditGate) await FakeFeatureLayer.firstEditGate;
    const deleteFeatureResults = (edit.deleteFeatures ?? []).map(({ objectId }) => {
      const existed = this.featureIds.delete(objectId);
      return existed ? { objectId } : { objectId, error: new Error(`Feature with object id ${objectId} missing`) };
    });
    const addFeatureResults = (edit.addFeatures ?? []).map((graphic) => {
      const requested = Number(graphic.options.attributes.ObjectID);
      const objectId = Math.max(requested, this.nextObjectId);
      this.nextObjectId = objectId + 1;
      this.featureIds.add(objectId);
      graphic.options.attributes.ObjectID = objectId;
      return { objectId };
    });
    const updateFeatureResults = (edit.updateFeatures ?? []).map((graphic) => {
      const objectId = Number(graphic.options.attributes.ObjectID);
      return this.featureIds.has(objectId) ? { objectId } : { objectId, error: new Error(`Feature with object id ${objectId} missing`) };
    });
    return { addFeatureResults, updateFeatureResults, deleteFeatureResults };
  });
  constructor(public options: Record<string, unknown>) {
    FakeFeatureLayer.instances.push(this);
    this.visible = options.visible !== false;
    this.popupEnabled = options.popupEnabled !== false;
    this.popupTemplate = options.popupTemplate;
  }
}
class FakeGraphic {
  constructor(public options: { geometry?: FakePoint; attributes: Record<string, unknown>; symbol?: FakePictureMarkerSymbol; popupTemplate?: unknown }) {}
  get geometry() { return this.options.geometry; }
  set symbol(value: FakePictureMarkerSymbol | undefined) { this.options.symbol = value; }
}
class FakePoint { constructor(public options: { longitude: number; latitude: number; spatialReference?: { wkid: number } }) {} }
class FakeHeatmapRenderer { constructor(public options: Record<string, unknown>) {} }
class FakeUniqueValueRenderer { constructor(public options: Record<string, unknown>) {} }
class FakePictureMarkerSymbol { constructor(public options: Record<string, unknown>) {} }
class FakePopupTemplate { constructor(public options: Record<string, unknown>) {} }

const removeWatch = vi.fn();
const watch = vi.fn(() => ({ remove: removeWatch }));
const config = { apiKey: "" };
const runtime = {
  Map: FakeMap, MapView: FakeMapView, FeatureLayer: FakeFeatureLayer,
  Graphic: FakeGraphic, Point: FakePoint, HeatmapRenderer: FakeHeatmapRenderer,
  UniqueValueRenderer: FakeUniqueValueRenderer, PictureMarkerSymbol: FakePictureMarkerSymbol,
  PopupTemplate: FakePopupTemplate, config, reactiveUtils: { watch }
} as unknown as ArcgisRuntime;

const pickupRows: PickupLocation[] = [
  { id: "merchant-a", name: "Same Brand", category: "restaurant", city: "Test City", deliveries: 5,
    totalEarnings: 20, averageEarnings: 10, sampleCount: 2, location: { type: "Point", coordinates: [0, 0] } },
  { id: "merchant-b", name: "Same Brand", category: "restaurant", city: "Test City", deliveries: 2,
    totalEarnings: null, averageEarnings: null, sampleCount: 0, location: { type: "Point", coordinates: [1, 1] } }
];
const diversityRows: DiversityLocation[] = pickupRows.map(({ id, name, category, city, location }) =>
  ({ id, name, category, city, location, distinctMerchantCount: 1 }));
const destinationCells: DestinationCell[] = [
  { location: { type: "Point", coordinates: [2.2, 3.3] }, count: 4 }
];

beforeEach(() => {
  resetBrowserMapStatus();
  FakeMap.instances = [];
  FakeMapView.instances = [];
  FakeMapView.whenPromise = null;
  FakeMapView.destinationLayerViewGate = null;
  FakeFeatureLayer.instances = [];
  FakeFeatureLayer.firstEditGate = null;
  loadArcgisMock.mockReset();
  loadArcgisMock.mockResolvedValue(runtime);
  watch.mockClear();
  removeWatch.mockClear();
  vi.stubEnv("VITE_ARCGIS_API_KEY", "public-test-key");
  // Never let a developer's local private reference enter tests or failure output.
  vi.stubEnv("VITE_DGI_HOME_LONGITUDE", "");
  vi.stubEnv("VITE_DGI_HOME_LATITUDE", "");
});
afterEach(() => vi.unstubAllEnvs());

it("weights pickup activity and distinct merchant variety differently in one persistent view", async () => {
  const { rerender, unmount } = render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(FakeFeatureLayer.instances[0]?.edits).toHaveLength(1));
  const [merchantLayer, destinationLayer] = FakeFeatureLayer.instances;
  expect(getBrowserMapStatus().event).toBe("map_initialized");
  expect(FakeMap.instances).toHaveLength(1);
  expect(FakeMapView.instances).toHaveLength(1);
  expect(FakeMap.instances[0].layers).toEqual([merchantLayer, destinationLayer]);
  expect(config.apiKey).toBe("public-test-key");
  expect((merchantLayer.renderer as FakeHeatmapRenderer).options.field).toBe("deliveryCount");
  expect(merchantLayer.edits[0].addFeatures?.map((feature) => feature.options.attributes.deliveryCount)).toEqual([5, 2]);
  expect(merchantLayer.edits[0].addFeatures?.map((feature) => feature.options.attributes.merchantWeight)).toEqual([1, 1]);
  expect(merchantLayer.edits[0].addFeatures?.map((feature) => feature.options.attributes.ObjectID)).toEqual([1, 2]);

  rerender(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="merchantDiversity" />);
  expect(merchantLayer.renderer).toBeInstanceOf(FakeUniqueValueRenderer);
  expect((merchantLayer.renderer as FakeUniqueValueRenderer).options.field).toBe("category");
  expect((merchantLayer.renderer as FakeUniqueValueRenderer).options.visualVariables).toBeUndefined();
  expect(merchantLayer.edits).toHaveLength(1);
  expect(FakeMapView.instances).toHaveLength(1);
  expect(watch).toHaveBeenCalledTimes(2);
  unmount();
  expect(FakeMapView.instances[0].destroy).toHaveBeenCalledTimes(1);
  expect(FakeMapView.instances[0].removeEvent).toHaveBeenCalledTimes(1);
  expect(removeWatch).toHaveBeenCalledTimes(2);
});

it("uses equal category icons with the real ArcGIS renderer and preserves canonical metric renderers", async () => {
  const [{ default: UniqueValueRenderer }, { default: PictureMarkerSymbol }] = await Promise.all([
    import("@arcgis/core/renderers/UniqueValueRenderer.js"),
    import("@arcgis/core/symbols/PictureMarkerSymbol.js")
  ]);
  loadArcgisMock.mockResolvedValue({ ...runtime, UniqueValueRenderer, PictureMarkerSymbol } as ArcgisRuntime);
  const props = { pickupRows, diversityRows, destinationCells };
  const { rerender } = render(<DashboardMap {...props} metric="merchantDiversity" />);
  await waitFor(() => expect(FakeFeatureLayer.instances[0]?.edits).toHaveLength(1));
  const [layer, destination] = FakeFeatureLayer.instances;
  const popup = layer.popupTemplate;
  const renderer = layer.renderer;
  expect(renderer).toBeInstanceOf(UniqueValueRenderer);
  if (!(renderer instanceof UniqueValueRenderer)) throw new Error("Expected category renderer");
  expect(renderer.field).toBe("category");
  expect(renderer.visualVariables).toBeNull();
  const infos = renderer.uniqueValueInfos;
  if (!infos) throw new Error("Expected explicit category symbols");
  expect(infos.map((info) => info.value)).toEqual(["restaurant", "grocery", "retail", "other"]);
  const icons = infos.map((info) => {
    expect(info.symbol).toBeInstanceOf(PictureMarkerSymbol);
    const symbol = info.symbol as InstanceType<typeof PictureMarkerSymbol>;
    expect(symbol.width).toBe(18); // ArcGIS converts 24 CSS pixels to 18 points.
    expect(symbol.height).toBe(18);
    expect(symbol.url).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    return decodeURIComponent(symbol.url!.split(",")[1]);
  });
  ["#EF4444", "#16A34A", "#7C3AED", "#64748B"].forEach((color, index) => {
    expect(icons[index]).toContain(`fill="${color}"`);
    expect(icons[index]).toContain('stroke="white"');
    expect(icons[index]).toContain('width="24" height="24"');
  });
  expect(new Set(icons.map((svg) => svg.match(/<path d="([^"]+)"/)?.[1])).size).toBe(4);
  rerender(<DashboardMap {...props} metric="pickupVolume" />);
  expect(layer.renderer).toBeInstanceOf(FakeHeatmapRenderer);
  expect((layer.renderer as FakeHeatmapRenderer).options).toMatchObject({ field: "deliveryCount", maxDensity: 0.02, radius: 28 });
  rerender(<DashboardMap {...props} metric="merchantDiversity" />);
  expect(layer.renderer).toBeInstanceOf(UniqueValueRenderer);
  expect(layer.popupTemplate).toBe(popup);
  expect(layer.popupEnabled).toBe(true);
  rerender(<DashboardMap {...props} metric="destinationHeatmap" />);
  await waitFor(() => expect(destination.visible).toBe(true));
  expect(layer.visible).toBe(false);
  expect(layer.popupEnabled).toBe(false);
  expect(destination.popupEnabled).toBe(false);
  expect(destination.popupTemplate).toBeNull();
  expect((destination.renderer as FakeHeatmapRenderer).options.field).toBe("count");
  rerender(<DashboardMap {...props} metric="pickupVolume" />);
  expect(layer.visible).toBe(true);
  expect(destination.visible).toBe(false);
  expect(layer.renderer).toBeInstanceOf(FakeHeatmapRenderer);
  rerender(<DashboardMap {...props} metric="merchantDiversity" />);
  expect(layer.renderer).toBeInstanceOf(UniqueValueRenderer);
  expect(layer.edits[0].addFeatures?.map((feature) => feature.options.attributes.merchantId)).toEqual(["merchant-a", "merchant-b"]);

  expect(FakeMapView.instances).toHaveLength(1);
  expect(FakeMap.instances[0].layers).toHaveLength(2);
  expect(watch).toHaveBeenCalledTimes(2);
  expect(layer.edits).toHaveLength(1);
});

it("renders destinations only as a noninteractive generalized heatmap and clears them on filter change", async () => {
  const { rerender } = render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={destinationCells} metric="destinationHeatmap" />);
  await waitFor(() => expect(FakeFeatureLayer.instances[1]?.edits).toHaveLength(1));
  const [merchantLayer, destinationLayer] = FakeFeatureLayer.instances;
  const view = FakeMapView.instances[0];
  expect(merchantLayer.visible).toBe(false);
  expect(merchantLayer.popupEnabled).toBe(false);
  expect(destinationLayer.visible).toBe(true);
  expect(destinationLayer.popupEnabled).toBe(false);
  expect(destinationLayer.popupTemplate).toBeNull();
  expect((destinationLayer.renderer as FakeHeatmapRenderer).options.field).toBe("count");
  expect(destinationLayer.edits[0].addFeatures?.[0].options.attributes).toEqual({ ObjectID: 1, count: 4 });
  expect(destinationLayer.options.fields).toEqual([{ name: "ObjectID", type: "oid" }, { name: "count", type: "integer" }]);
  expect(view.closePopup).toHaveBeenCalled();
  expect(JSON.stringify(destinationLayer.options)).not.toMatch(/address|merchantName|deliveryId/i);

  rerender(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="destinationHeatmap" />);
  expect(destinationLayer.visible).toBe(false);
  await waitFor(() => expect(destinationLayer.edits).toHaveLength(2));
  expect(destinationLayer.edits[1].deleteFeatures).toEqual([{ objectId: 1 }]);
  await waitFor(() => expect(destinationLayer.visible).toBe(true));
  rerender(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="pickupVolume" />);
  expect(merchantLayer.visible).toBe(true);
  expect(merchantLayer.popupEnabled).toBe(true);
  expect(destinationLayer.visible).toBe(false);
  expect(FakeMapView.instances).toHaveLength(1);
});

it("keeps pending destination edits hidden when switching back to public metrics", async () => {
  let finishEdits!: () => void;
  FakeFeatureLayer.firstEditGate = new Promise<void>((resolve) => { finishEdits = resolve; });
  const props = { pickupRows, diversityRows, destinationCells };
  const { rerender } = render(<DashboardMap {...props} metric="destinationHeatmap" />);
  await waitFor(() => expect(FakeFeatureLayer.instances[1]?.edits).toHaveLength(1));
  const [merchant, destination] = FakeFeatureLayer.instances;
  expect(destination.visible).toBe(false);
  rerender(<DashboardMap {...props} metric="merchantDiversity" />);
  expect(merchant.renderer).toBeInstanceOf(FakeUniqueValueRenderer);
  expect(merchant.visible).toBe(true);
  finishEdits();
  await waitFor(() => expect(destination.applyEdits).toHaveResolved());
  expect(destination.visible).toBe(false);
  rerender(<DashboardMap {...props} metric="destinationHeatmap" />);
  await waitFor(() => expect(destination.visible).toBe(true));
  expect(destination.popupEnabled).toBe(false);
  expect(merchant.visible).toBe(false);
  rerender(<DashboardMap {...props} metric="pickupVolume" />);
  expect(merchant.visible).toBe(true);
  expect(destination.visible).toBe(false);
  expect(merchant.renderer).toBeInstanceOf(FakeHeatmapRenderer);
  expect(FakeMapView.instances).toHaveLength(1);
  expect(FakeFeatureLayer.instances).toHaveLength(2);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("uses a sparse-data density range accepted by the real ArcGIS heatmap renderer", async () => {
  const { default: HeatmapRenderer } = await import("@arcgis/core/renderers/HeatmapRenderer.js");
  loadArcgisMock.mockResolvedValue({ ...runtime, HeatmapRenderer } as ArcgisRuntime);
  render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={destinationCells} metric="destinationHeatmap" />);

  const layer = () => FakeFeatureLayer.instances[1];
  await waitFor(() => expect(layer()?.visible).toBe(true));
  const renderer = layer().renderer;
  expect(renderer).toBeInstanceOf(HeatmapRenderer);
  if (!(renderer instanceof HeatmapRenderer)) throw new Error("Expected ArcGIS HeatmapRenderer");
  expect(renderer.field).toBe("count");
  expect(renderer.minDensity).toBe(0);
  expect(renderer.maxDensity).toBeLessThan(new HeatmapRenderer().maxDensity);
  expect(layer().popupEnabled).toBe(false);
});

it("uses the SDK-assigned ID when a generalized cell returns after a filter change", async () => {
  const { rerender } = render(<DashboardMap pickupRows={[]} diversityRows={[]}
    destinationCells={destinationCells} metric="destinationHeatmap" />);
  const layer = () => FakeFeatureLayer.instances[1];
  await waitFor(() => expect(layer()?.edits).toHaveLength(1));
  rerender(<DashboardMap pickupRows={[]} diversityRows={[]}
    destinationCells={[]} metric="destinationHeatmap" />);
  await waitFor(() => expect(layer().edits).toHaveLength(2));
  rerender(<DashboardMap pickupRows={[]} diversityRows={[]}
    destinationCells={destinationCells} metric="destinationHeatmap" />);
  await waitFor(() => expect(layer().edits).toHaveLength(3));
  expect(layer().edits[2].addFeatures?.[0].options.attributes.ObjectID).toBe(2);
  rerender(<DashboardMap pickupRows={[]} diversityRows={[]}
    destinationCells={[]} metric="destinationHeatmap" />);
  await waitFor(() => expect(layer().edits).toHaveLength(4));
  expect(layer().edits[3].deleteFeatures).toEqual([{ objectId: 2 }]);
  await waitFor(() => expect(layer().visible).toBe(true));
  expect(screen.queryByText("The destination heatmap could not be updated.")).not.toBeInTheDocument();
});

it("uses the SDK-assigned ID when a public merchant returns after a filter change", async () => {
  const { rerender } = render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="pickupVolume" />);
  const layer = () => FakeFeatureLayer.instances[0];
  await waitFor(() => expect(layer()?.edits).toHaveLength(1));
  rerender(<DashboardMap pickupRows={[pickupRows[0]]} diversityRows={[diversityRows[0]]}
    destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(layer().edits).toHaveLength(2));
  rerender(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(layer().edits).toHaveLength(3));
  expect(layer().edits[2].addFeatures?.[0].options.attributes.ObjectID).toBe(3);
  rerender(<DashboardMap pickupRows={[pickupRows[0]]} diversityRows={[diversityRows[0]]}
    destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(layer().edits).toHaveLength(4));
  expect(layer().edits[3].deleteFeatures).toEqual([{ objectId: 3 }]);
  expect(screen.queryByText("The merchant locations could not be updated.")).not.toBeInTheDocument();
});

it("serializes rapid merchant filter edits and applies only the latest data", async () => {
  let finishFirst!: () => void;
  FakeFeatureLayer.firstEditGate = new Promise<void>((resolve) => { finishFirst = resolve; });
  const { rerender } = render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(FakeFeatureLayer.instances[0]?.edits).toHaveLength(1));
  const layer = FakeFeatureLayer.instances[0];
  rerender(<DashboardMap pickupRows={[pickupRows[0]]} diversityRows={[diversityRows[0]]}
    destinationCells={[]} metric="pickupVolume" />);
  rerender(<DashboardMap pickupRows={[{ ...pickupRows[1], deliveries: 4 }]} diversityRows={[diversityRows[1]]}
    destinationCells={[]} metric="pickupVolume" />);
  finishFirst();
  await waitFor(() => expect(layer.edits).toHaveLength(2));
  expect(layer.edits[1].deleteFeatures).toEqual([{ objectId: 1 }]);
  expect(layer.edits[1].updateFeatures?.[0].options.attributes.deliveryCount).toBe(4);
  expect(FakeMapView.instances).toHaveLength(1);
});

it("updates an existing merchant's public point after an address correction without rebuilding the map", async () => {
  const { rerender } = render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(FakeFeatureLayer.instances[0]?.edits).toHaveLength(1));
  const corrected = { ...pickupRows[0], location: { type: "Point" as const, coordinates: [4, 5] as [number, number] } };
  rerender(<DashboardMap pickupRows={[corrected, pickupRows[1]]} diversityRows={[{ ...diversityRows[0], location: corrected.location }, diversityRows[1]]}
    destinationCells={[]} metric="pickupVolume" />);
  const layer = FakeFeatureLayer.instances[0];
  await waitFor(() => expect(layer.edits).toHaveLength(2));
  expect(layer.edits[1].updateFeatures?.[0].options.geometry?.options).toMatchObject({ longitude: 4, latitude: 5 });
  expect(FakeMapView.instances).toHaveLength(1);
});

it("updates merchant data while the hidden destination layer view is still initializing", async () => {
  FakeMapView.destinationLayerViewGate = new Promise<void>(() => undefined);
  const { unmount } = render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(FakeFeatureLayer.instances[0]?.edits).toHaveLength(1));
  expect(watch).toHaveBeenCalledTimes(1);
  unmount();
  expect(FakeMapView.instances[0].destroy).toHaveBeenCalledTimes(1);
});

it("avoids construction after early unmount and skips late watchers after view destruction", async () => {
  let resolveImport!: (value: ArcgisRuntime) => void;
  loadArcgisMock.mockReturnValue(new Promise<ArcgisRuntime>((done) => { resolveImport = done; }));
  const early = render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="pickupVolume" />);
  early.unmount();
  resolveImport(runtime);
  await Promise.resolve();
  expect(FakeMapView.instances).toHaveLength(0);

  let resolveReady!: () => void;
  FakeMapView.whenPromise = new Promise<void>((resolve) => { resolveReady = resolve; });
  loadArcgisMock.mockResolvedValue(runtime);
  const late = render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows}
    destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(FakeMapView.instances).toHaveLength(1));
  late.unmount();
  resolveReady();
  await Promise.resolve();
  await Promise.resolve();
  expect(FakeMapView.instances[0].destroy).toHaveBeenCalledTimes(1);
  expect(FakeFeatureLayer.instances[0].edits).toHaveLength(0);
  expect(watch).not.toHaveBeenCalled();
});

it("creates one WGS84 Home overlay with a fixed house symbol, independent of all mode/data updates", async () => {
  vi.stubEnv("VITE_DGI_HOME_LONGITUDE", "-117.5");
  vi.stubEnv("VITE_DGI_HOME_LATITUDE", "34.0");
  const props = { pickupRows, diversityRows, destinationCells };
  const { rerender, unmount } = render(<DashboardMap {...props} metric="pickupVolume" />);
  await waitFor(() => expect(FakeFeatureLayer.instances[0]?.edits).toHaveLength(1));
  const view = FakeMapView.instances[0], [merchantLayer, destinationLayer] = FakeFeatureLayer.instances;
  const graphic = view.graphics.items[0];
  expect(view.graphics.add).toHaveBeenCalledTimes(1);
  expect(graphic.options.geometry?.options).toEqual({ longitude: -117.5, latitude: 34, spatialReference: { wkid: 4326 } });
  expect(graphic.options.symbol).toBeInstanceOf(FakePictureMarkerSymbol);
  expect(graphic.options.symbol?.options).toMatchObject({ width: "30px", height: "30px" });
  const url = String(graphic.options.symbol?.options.url);
  expect(decodeURIComponent(url)).toContain('fill="white"');
  expect(url).toMatch(/^data:image\/svg\+xml/);
  expect(graphic.options.attributes).toEqual({ name: "Home" });
  expect(graphic.options.popupTemplate).toBeNull();
  expect(screen.getByText("🏠 Home")).toBeInTheDocument();
  expect(merchantLayer.edits[0].addFeatures).toHaveLength(2);
  await waitFor(() => expect(destinationLayer.edits).toHaveLength(1));
  expect(destinationLayer.edits[0].addFeatures).toHaveLength(1);
  for (const metric of ["merchantDiversity", "destinationHeatmap", "pickupVolume"] as const) {
    rerender(<DashboardMap {...props} metric={metric} />);
    expect(view.graphics.items).toEqual([graphic]);
  }
  // All time/category selections reach the map as filtered rows, not new views.
  for (const rows of [[], [pickupRows[1]], pickupRows]) {
    const before = merchantLayer.edits.length;
    rerender(<DashboardMap pickupRows={rows} diversityRows={diversityRows.filter((row) => rows.some((pickup) => pickup.id === row.id))}
      destinationCells={[]} metric="destinationHeatmap" />);
    await waitFor(() => expect(merchantLayer.edits.length).toBeGreaterThan(before));
    expect(view.graphics.items).toEqual([graphic]);
  }
  expect(view.graphics.add).toHaveBeenCalledTimes(1);
  expect(FakeMapView.instances).toHaveLength(1);
  expect(FakeMap.instances[0].layers).toEqual([merchantLayer, destinationLayer]);
  expect(FakeFeatureLayer.instances).toHaveLength(2);
  for (const layer of FakeFeatureLayer.instances) {
    expect(layer.edits.flatMap((edit) => [...(edit.addFeatures ?? []), ...(edit.updateFeatures ?? [])]).some((feature) => feature === graphic)).toBe(false);
  }
  unmount();
  expect(view.destroy).toHaveBeenCalledTimes(1);
  expect(view.removeEvent).toHaveBeenCalledTimes(1);
  expect(removeWatch).toHaveBeenCalledTimes(2);
});

it.each([
  ["", ""], ["-117.5", ""], ["", "34"], [" ", "34"], ["bad", "34"],
  ["Infinity", "34"], ["-181", "34"], ["181", "34"], ["-117.5", "91"], ["-117.5", "-91"], ["NaN", "34"]
])("safely omits Home with invalid or incomplete configuration (%s, %s)", async (longitude, latitude) => {
  vi.stubEnv("VITE_DGI_HOME_LONGITUDE", longitude);
  vi.stubEnv("VITE_DGI_HOME_LATITUDE", latitude);
  render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows} destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(FakeFeatureLayer.instances[0]?.edits).toHaveLength(1));
  expect(FakeMapView.instances[0].graphics.add).not.toHaveBeenCalled();
  expect(screen.queryByText("🏠 Home")).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(FakeFeatureLayer.instances).toHaveLength(2);
});

// These tests exercise failure boundaries with synthetic promises, never live SDK requests.
it("shows the load-chain message for SDK import rejection and recovers on remount", async () => {
  const original = new TypeError("Synthetic SDK import rejected", { cause: new Error("Synthetic dependency unavailable") });
  loadArcgisMock.mockRejectedValueOnce(original);
  const props = { pickupRows: [], diversityRows: [], destinationCells: [], metric: "pickupVolume" as const };
  const failed = render(<DashboardMap {...props} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("The map could not be loaded.");
  expect(FakeMapView.instances).toHaveLength(0);
  failed.unmount();
  render(<DashboardMap {...props} />);
  await waitFor(() => expect(getBrowserMapStatus().event).toBe("map_initialized"));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(FakeMapView.instances).toHaveLength(1);
});

it("also routes a synchronous MapView constructor exception through the load-chain message", async () => {
  loadArcgisMock.mockResolvedValue({ ...runtime, MapView: class {
    constructor() { throw new Error("Synthetic MapView construction rejected"); }
  } } as unknown as ArcgisRuntime);
  render(<DashboardMap pickupRows={[]} diversityRows={[]} destinationCells={[]} metric="pickupVolume" />);
  expect(await screen.findByRole("alert")).toHaveTextContent("The map could not be loaded.");
  expect(FakeMap.instances).toHaveLength(1);
  expect(FakeMapView.instances).toHaveLength(0);
});

it("distinguishes an asynchronous view readiness rejection from the load-chain message", async () => {
  let rejectReady!: (reason: Error) => void;
  FakeMapView.whenPromise = new Promise<void>((_resolve, reject) => { rejectReady = reject; });
  render(<DashboardMap pickupRows={[]} diversityRows={[]} destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(FakeMapView.instances).toHaveLength(1));
  rejectReady(new Error("Synthetic view readiness rejected"));
  expect(await screen.findByRole("alert")).toHaveTextContent("The map could not be initialized.");
  expect(getBrowserMapStatus().event).toBe("map_initialization_failure");
});

it("keeps pending view readiness pending until it resolves, without a failure observation", async () => {
  let resolveReady!: () => void;
  FakeMapView.whenPromise = new Promise<void>((resolve) => { resolveReady = resolve; });
  render(<DashboardMap pickupRows={[]} diversityRows={[]} destinationCells={[]} metric="pickupVolume" />);
  await waitFor(() => expect(FakeMapView.instances).toHaveLength(1));
  expect(getBrowserMapStatus().event).toBeNull();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  resolveReady();
  await waitFor(() => expect(getBrowserMapStatus().event).toBe("map_initialized"));
});

it("ignores a cancelled StrictMode import rejection while the active mount initializes", async () => {
  let rejectCancelled!: (reason: Error) => void;
  loadArcgisMock.mockReturnValueOnce(new Promise<ArcgisRuntime>((_resolve, reject) => { rejectCancelled = reject; }));
  const { unmount } = render(<StrictMode><DashboardMap pickupRows={[]} diversityRows={[]}
    destinationCells={[]} metric="pickupVolume" /></StrictMode>);
  await waitFor(() => expect(getBrowserMapStatus().event).toBe("map_initialized"));
  rejectCancelled(new Error("Synthetic cancelled import rejected"));
  await waitFor(() => expect(loadArcgisMock).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(getBrowserMapStatus().event).toBe("map_initialized");
  expect(FakeMapView.instances).toHaveLength(1);
  unmount();
  expect(FakeMapView.instances[0].destroy).toHaveBeenCalledTimes(1);
});


it("waits for a delayed SDK import before creating the first active view", async () => {
  let resolveImport!: (value: ArcgisRuntime) => void;
  loadArcgisMock.mockReturnValueOnce(new Promise<ArcgisRuntime>((resolve) => { resolveImport = resolve; }));
  render(<DashboardMap pickupRows={pickupRows} diversityRows={diversityRows} destinationCells={[]} metric="pickupVolume" />);
  expect(FakeMapView.instances).toHaveLength(0);
  expect(getBrowserMapStatus().event).toBeNull();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  resolveImport(runtime);
  await waitFor(() => expect(getBrowserMapStatus().event).toBe("map_initialized"));
  expect(FakeMapView.instances).toHaveLength(1);
  await waitFor(() => expect(FakeFeatureLayer.instances[0]?.edits).toHaveLength(1));
});

const firstArea: PickupArea = {
  cellId: "grid:0:0", clusterEvidenceId: "07ef87c3-71fa-46bd-b213-774c678b672f:e1",
  metricEvidenceId: "07ef87c3-71fa-46bd-b213-774c678b672f:e2", number: 1, label: "Pickup area 1",
  payoutPerMile: 8.25, includedCount: 6, excludedCount: 2, color: "#1955a5", recommended: true,
  merchants: [
    { merchantId: "111111111111111111111111", location: { type: "Point", coordinates: [0.01, 0.01] } },
    { merchantId: "222222222222222222222222", location: { type: "Point", coordinates: [0.012, 0.012] } }
  ]
};
const secondArea: PickupArea = {
  ...firstArea, cellId: "grid:2:0", clusterEvidenceId: "07ef87c3-71fa-46bd-b213-774c678b672f:e3",
  metricEvidenceId: "07ef87c3-71fa-46bd-b213-774c678b672f:e4", number: 2, label: "Pickup area 2",
  payoutPerMile: 6, includedCount: 4, excludedCount: 0, color: "#006965", recommended: false,
  merchants: [{ merchantId: "333333333333333333333333", location: { type: "Point", coordinates: [0.05, 0.01] } }]
};
const areas = [firstArea, secondArea];
const overlay: InsightOverlay = { areas, selectedAreaId: firstArea.clusterEvidenceId, focusRequest: { areaId: firstArea.clusterEvidenceId } };
const baseProps = { pickupRows, diversityRows, destinationCells, metric: "merchantDiversity" } as const;

it("labels pickup markers, focuses several areas and restores the original map while keeping its home graphic and layers", async () => {
  vi.stubEnv("VITE_DGI_HOME_LONGITUDE", "10");
  vi.stubEnv("VITE_DGI_HOME_LATITUDE", "10");
  const { rerender } = render(<DashboardMap {...baseProps} insightOverlay={overlay} />);
  await waitFor(() => expect(FakeMapView.instances[0]?.goTo).toHaveBeenCalledTimes(1));
  const view = FakeMapView.instances[0];
  const [home, pickup, overlayGraphic, secondBadge] = view.graphics.items;
  expect(overlayGraphic.options.attributes).toEqual({ cellId: "grid:0:0", clusterEvidenceId: firstArea.clusterEvidenceId, areaNumber: 1, isBadge: true });
  expect(pickup.options.attributes).toMatchObject({ clusterEvidenceId: firstArea.clusterEvidenceId, areaNumber: 1, isBadge: false });
  expect(secondBadge.options.attributes).toMatchObject({ clusterEvidenceId: secondArea.clusterEvidenceId, areaNumber: 2, isBadge: true });
  expect(decodeURIComponent(String(overlayGraphic.options.symbol?.options.url))).toMatch(/#1955a5.*>1<\/text>/);
  expect(decodeURIComponent(String(pickup.options.symbol?.options.url))).toContain("#1955a5");
  expect(decodeURIComponent(String(secondBadge.options.symbol?.options.url))).toMatch(/#006965.*>2<\/text>/);
  expect(overlayGraphic.options.geometry?.options).toMatchObject({ longitude: 0.01, latitude: 0.01 });
  expect(view.goTo.mock.calls[0][0]).toEqual({ target: [overlayGraphic.options.geometry, pickup.options.geometry], zoom: 14 });
  expect(view.goTo.mock.calls[0][1]).toMatchObject({ animate: false });
  expect(view.goTo.mock.calls[0][1].signal.aborted).toBe(false);
  expect(view.viewpoint.name).toBe("focused");
  expect(screen.getByRole("status", { name: "Pickup area details" })).toHaveTextContent(/Pickup area 1.*\$8.25 \/ mile.*6 included · 2 excluded/);
  rerender(<DashboardMap {...baseProps} insightOverlay={{ areas, selectedAreaId: secondArea.clusterEvidenceId,
    focusRequest: { areaId: secondArea.clusterEvidenceId } }} />);
  expect(view.goTo).toHaveBeenCalledTimes(2);
  expect(view.graphics.addMany).toHaveBeenCalledTimes(1);
  expect(view.viewpoint.name).toBe("focused");
  expect(screen.getByRole("status", { name: "Pickup area details" })).toHaveTextContent("Pickup area 2");
  expect(screen.getByRole("status", { name: "Pickup area details" })).not.toHaveTextContent("Recommended");
  rerender(<DashboardMap {...baseProps} insightOverlay={null} />);
  await waitFor(() => expect(view.viewpoint.name).toBe("normal"));
  expect(view.graphics.items).toEqual([home]);
  expect(screen.queryByRole("status", { name: "Pickup area details" })).toBeNull();
  expect([...view.listeners.keys()]).toEqual(["layerview-create-error"]);
  expect(FakeMapView.instances).toHaveLength(1);
  expect(FakeFeatureLayer.instances[0].visible).toBe(true);
});

it("hit-tests only AI graphics, coalesces hover, and preserves selection when preview ends", async () => {
  const onAreaInteraction = vi.fn();
  const props = { ...baseProps, onAreaInteraction };
  const selected = { areas, selectedAreaId: firstArea.clusterEvidenceId };
  const { rerender, unmount } = render(<DashboardMap {...props} insightOverlay={selected} />);
  await waitFor(() => expect(FakeMapView.instances[0]?.graphics.items).toHaveLength(3));
  const view = FakeMapView.instances[0];
  const unrelated = new FakeGraphic({ attributes: { name: "Home", clusterEvidenceId: secondArea.clusterEvidenceId } });
  const second = view.graphics.items[2];
  const move = view.listeners.get("pointer-move")!;
  view.hitTest.mockResolvedValue({ results: [{ type: "graphic", graphic: unrelated }, { type: "graphic", graphic: second }] });
  move({ x: 1, y: 1 });
  move({ x: 2, y: 1 });
  await waitFor(() => expect(onAreaInteraction).toHaveBeenCalledWith(areas, { type: "mapHover", areaId: secondArea.clusterEvidenceId }));
  expect(view.hitTest).toHaveBeenCalledExactlyOnceWith({ x: 2, y: 1 }, { include: view.graphics.items });
  rerender(<DashboardMap {...props} insightOverlay={{ ...selected, mapHover: secondArea.clusterEvidenceId }} />);
  expect(second.options.symbol?.options.width).toBe("40px");
  expect(screen.getByRole("status", { name: "Pickup area details" })).toHaveTextContent(/Pickup area 2.*4 included · 0 excluded/);
  view.listeners.get("pointer-leave")!({ x: 3, y: 1 });
  expect(onAreaInteraction).toHaveBeenLastCalledWith(areas, { type: "mapHover" });
  rerender(<DashboardMap {...props} insightOverlay={selected} />);
  expect(second.options.symbol?.options.width).toBe("32px");
  expect(screen.getByRole("status", { name: "Pickup area details" })).toHaveTextContent("Pickup area 1");
  await act(async () => view.listeners.get("click")!({ x: 2, y: 1 }));
  expect(onAreaInteraction).toHaveBeenLastCalledWith(areas, { type: "mapSelect", areaId: secondArea.clusterEvidenceId });
  view.hitTest.mockResolvedValue({ results: [{ type: "graphic", graphic: unrelated }] });
  onAreaInteraction.mockClear();
  await act(async () => view.listeners.get("click")!({ x: 0, y: 0 }));
  expect(onAreaInteraction).not.toHaveBeenCalled();
  expect(view.goTo).not.toHaveBeenCalled();
  expect(view.graphics.addMany).toHaveBeenCalledTimes(1);
  unmount();
  expect(view.listeners.size).toBe(0);
  expect(view.graphics.items).toHaveLength(0);
});

it("aborts insight navigation and ignores late overlay hits after replacement and teardown", async () => {
  const onAreaInteraction = vi.fn();
  const props = { ...baseProps, onAreaInteraction };
  const { rerender, unmount } = render(<DashboardMap {...props} insightOverlay={{ areas }} />);
  await waitFor(() => expect(FakeMapView.instances[0]?.graphics.items).toHaveLength(3));
  const view = FakeMapView.instances[0];
  const firstBadge = view.graphics.items[1];
  let resolveHit!: (hit: { results: { type: string; graphic: FakeGraphic }[] }) => void;
  view.hitTest.mockReturnValueOnce(new Promise((resolve) => { resolveHit = resolve; }));
  view.listeners.get("click")!({ x: 3, y: 4 });
  const replacement = structuredClone(overlay);
  let resolveNavigation!: () => void;
  view.goTo.mockImplementationOnce(async (_target, { signal }) => {
    await new Promise<void>((resolve) => { resolveNavigation = resolve; });
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    view.viewpoint = { ...view.viewpoint, name: "stale" };
  });
  rerender(<DashboardMap {...props} insightOverlay={replacement} />);
  await waitFor(() => expect(view.goTo).toHaveBeenCalledTimes(1));
  await act(async () => resolveHit({ results: [{ type: "graphic", graphic: firstBadge }] }));
  expect(onAreaInteraction).not.toHaveBeenCalled();
  const nextGraphic = view.graphics.items[1];
  view.hitTest.mockReturnValueOnce(new Promise((resolve) => { resolveHit = resolve; }));
  view.listeners.get("pointer-move")!({ x: 3, y: 4 });
  await waitFor(() => expect(view.hitTest).toHaveBeenCalledTimes(2));
  unmount();
  expect(view.goTo.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => {
    resolveHit({ results: [{ type: "graphic", graphic: nextGraphic }] });
    resolveNavigation();
  });
  expect(onAreaInteraction).not.toHaveBeenCalled();
  expect(view.graphics.items).toHaveLength(0);
  expect(view.viewpoint.name).toBe("normal");
});

it("does not mount an overlay queued before ready after it has been cleared", async () => {
  let ready!: () => void;
  FakeMapView.whenPromise = new Promise<void>((resolve) => { ready = resolve; });
  const { rerender } = render(<DashboardMap {...baseProps} insightOverlay={structuredClone(overlay)} />);
  await waitFor(() => expect(FakeMapView.instances).toHaveLength(1));
  rerender(<DashboardMap {...baseProps} insightOverlay={null} />);
  ready();
  await waitFor(() => expect(FakeFeatureLayer.instances[0].applyEdits).toHaveBeenCalled());
  expect(FakeMapView.instances[0].graphics.addMany).not.toHaveBeenCalled();
  expect(FakeMapView.instances[0].goTo).not.toHaveBeenCalled();
});
