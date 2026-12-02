// SDK contract adapter ONLY for the dedicated E2E build. The production component,
// controller, feature edits, filter updates and session observations run unchanged.
// No WebGL, basemap tiles, geocoding quality or live ArcGIS connectivity is tested.
const event = (name, details = {}) => window.dispatchEvent(new CustomEvent("dgi:e2e:map", { detail: { name, ...details } }));
class Value {
  constructor(options) { Object.assign(this, options); }
}
class Graphic extends Value {
  #symbol;
  constructor(options) { super(); Object.assign(this, options); }
  get symbol() { return this.#symbol; }
  set symbol(value) {
    this.#symbol = value;
    if (this.marker) this.draw();
  }
  draw() {
    this.marker.src = this.symbol.url;
    this.marker.style.width = this.symbol.width;
    this.marker.style.height = this.symbol.height;
  }
}
class Layer extends Value {
  features = new Map();
  async when() { return this; }
  async applyEdits({ addFeatures = [], updateFeatures = [], deleteFeatures = [] }) {
    for (const feature of [...addFeatures, ...updateFeatures]) {
      if (!Number.isInteger(feature.attributes.ObjectID)) throw new Error("Invalid synthetic feature ID");
      this.features.set(feature.attributes.ObjectID, feature);
    }
    for (const item of deleteFeatures) this.features.delete(item.objectId);
    event("features_updated", { layer: this.title, count: this.features.size, visible: this.visible });
    return {
      addFeatureResults: addFeatures.map((item) => ({ objectId: item.attributes.ObjectID })),
      updateFeatureResults: updateFeatures.map((item) => ({ objectId: item.attributes.ObjectID })),
      deleteFeatureResults: deleteFeatures.map((item) => ({ objectId: item.objectId }))
    };
  }
}
class View extends Value {
  #markers = new Map();
  #viewpoint = { areaNumber: null, clone() { return { ...this }; } };
  graphics = {
    add() { throw new Error("Private home coordinates must not enter the E2E build"); },
    addMany: (graphics) => {
      for (const graphic of graphics) {
        const { areaNumber, isBadge } = graphic.attributes;
        const marker = document.createElement("img");
        marker.alt = isBadge ? `Synthetic map pickup area ${areaNumber}` : "";
        Object.assign(marker.style, { position: "absolute", left: `${12 + ((areaNumber - 1) % 6) * 42}px`,
          top: `${12 + Math.floor((areaNumber - 1) / 6) * 42 + (isBadge ? 0 : 40)}px` });
        graphic.marker = marker;
        graphic.draw();
        this.#markers.set(marker, graphic);
        this.container.append(marker);
      }
      event("insight_highlighted", { numbers: graphics.filter(({ attributes }) => attributes.isBadge).map(({ attributes }) => attributes.areaNumber) });
    },
    removeMany: (graphics) => {
      for (const { marker } of graphics) {
        this.#markers.delete(marker);
        marker.remove();
      }
      event("insight_removed", { count: graphics.length });
    }
  };
  get viewpoint() { return this.#viewpoint; }
  set viewpoint(value) { this.#viewpoint = value; event("viewpoint_restored", { areaNumber: value.areaNumber }); }
  constructor(options) { super(options); event("view_created"); }
  async when() {
    if (sessionStorage.getItem("dgi:e2e:map-failure") === "initialization") throw new Error("Synthetic map initialization failure");
    event("view_ready");
    return this;
  }
  async whenLayerView() { return { updating: false }; }
  on(name, callback) {
    const domEvent = name === "pointer-move" ? "pointermove" : name === "pointer-leave" ? "pointerleave" : name;
    const listener = ({ clientX, clientY }) => {
      const rect = this.container.getBoundingClientRect();
      callback({ x: clientX - rect.left, y: clientY - rect.top });
    };
    this.container.addEventListener(domEvent, listener);
    return { remove: () => this.container.removeEventListener(domEvent, listener) };
  }
  async hitTest({ x, y }, { include }) {
    const { left, top } = this.container.getBoundingClientRect();
    const graphic = this.#markers.get(document.elementFromPoint(left + x, top + y));
    return { results: include.includes(graphic) ? [{ type: "graphic", graphic }] : [] };
  }
  closePopup() {}
  async goTo({ target, zoom }, { signal }) {
    signal.throwIfAborted();
    const graphic = [...this.#markers.values()].find(({ geometry }) => geometry === target[0]);
    this.#viewpoint = { ...this.#viewpoint, areaNumber: graphic.attributes.areaNumber };
    event("insight_focused", { count: target.length, zoom, areaNumber: this.#viewpoint.areaNumber });
  }
  destroy() { event("view_destroyed"); }
}
export async function loadArcgis() {
  return {
    Map: class { add() {} }, MapView: View, FeatureLayer: Layer,
    Graphic, Point: Value, HeatmapRenderer: Value, UniqueValueRenderer: Value,
    PictureMarkerSymbol: Value, PopupTemplate: Value, config: {},
    reactiveUtils: { watch(getter, callback) { callback(getter()); return { remove() {} }; } }
  };
}
