/* Wildfire Intelligence
   Renders only records returned by NASA EONET and the public NIFC VIIRS service.
   No API key. No fabricated incidents, coordinates, or metrics. */
"use strict";

const EONET_LIMIT = 1000;
const HOT_FEATURE_LIMIT = 2500;
const HOT_LIST_LIMIT = 80;
const REQUEST_TIMEOUT_MS = 45000;
const DAY_WINDOWS = [7, 30, 90];
const HOT_AGES = [6, 24, 72];
const MIN_FRP_OPTIONS = [0, 2, 8, 20, 50, 150];
const DEFAULT_HOT_AGE = 24;
const DEFAULT_CENTER = [18, 8];
const DEFAULT_ZOOM = 2;
const FOCUS_ZOOM = 7;
const FRAME_MAX_ZOOM = 8;
const EARTH_RADIUS_KM = 6371;
const I4_SATURATION_K = 367;
const SIZE_SMALL = 1000;
const SIZE_MID = 5000;
const SIZE_LARGE = 20000;
const TOAST_MS = 8000;
const MOVE_DEBOUNCE_MS = 450;

const COLORS = {
  wildfire: "#e4572e",
  prescribed: "#9cbaa2",
  selection: "#f6f1e8",
  hover: "#e6c36a",
  you: "#8ec8ff",
  frpTop: "#f4efe4",
  frpMissing: "#8d8276",
};

const FRP_STOPS = [
  { min: 0, color: "#e6c36a", label: "Under 2 MW" },
  { min: 2, color: "#f0a202", label: "2 to 8 MW" },
  { min: 8, color: "#e36a12", label: "8 to 20 MW" },
  { min: 20, color: "#d63c2e", label: "20 to 50 MW" },
  { min: 50, color: "#a31545", label: "50 to 150 MW" },
  { min: 150, color: "#f4efe4", label: "150 MW and above" },
];

const SATELLITES = {
  N: "Suomi NPP",
  NPP: "Suomi NPP",
  N20: "NOAA-20",
  J1: "NOAA-20",
  N21: "NOAA-21",
  J2: "NOAA-21",
};

const HOT_FIELDS = [
  "OBJECTID", "latitude", "longitude", "bright_ti4", "bright_ti5", "scan", "track",
  "acq_date", "acq_time", "satellite", "confidence", "version", "frp", "daynight",
  "hours_old", "esritimeutc",
].join(",");

const state = {
  events: [],
  skipped: 0,
  returned: 0,
  mode: "loading",
  fetchedAt: null,
  newestEventDate: null,
  hotspots: [],
  hotMeta: emptyHotMeta("idle"),
  me: null,
  selected: null,
  listTab: "events",
};

let config = null;
let map = null;
let hotLayer = null;
let eventLayer = null;
let meLayer = null;
let trackLayer = null;
let selectionRing = null;
let hoverRing = null;
let hotRenderer = null;
let eventRenderer = null;
let labelLayer = null;
let nightLabels = null;
let basemaps = null;
let hotSeq = 0;
let regionSignature = "";
let tileErrors = 0;
let toastTimer = 0;
const eventMarkers = new Map();

const $ = (id) => document.getElementById(id);

function emptyHotMeta(status) {
  return {
    status,
    count: null,
    peakFrp: null,
    newestHours: null,
    drawn: 0,
    truncated: false,
    age: DEFAULT_HOT_AGE,
    confidence: "all",
    minFrp: 0,
    error: null,
    hidden: false,
  };
}

function readConfig() {
  const node = $("wildfire-config");
  if (!node) throw new Error("Missing map configuration.");
  const parsed = JSON.parse(node.textContent);
  if (!parsed.firmsQuery || !parsed.eonet || !parsed.snapshot) {
    throw new Error("Map configuration is incomplete.");
  }
  return parsed;
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value, window.location.href);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch (error) {
    return null;
  }
  return null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function allowedNumber(value, allowed, fallback) {
  const number = Number(value);
  return allowed.includes(number) ? number : fallback;
}

function finiteOrNull(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function debounce(fn, wait) {
  let timer = 0;
  return function debounced(...args) {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn.apply(this, args), wait);
  };
}

function formatInt(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return Math.round(number).toLocaleString();
}

function formatFrp(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return number.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function formatAcresFull(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return number.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

function formatAcresCompact(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  if (number >= 1000000) {
    return (number / 1000000).toLocaleString(undefined, { maximumFractionDigits: 2 }) + "M";
  }
  if (number >= 10000) return Math.round(number / 1000).toLocaleString() + "k";
  return Math.round(number).toLocaleString();
}

function formatKelvin(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return number.toLocaleString(undefined, { maximumFractionDigits: 2 }) + " K";
}

function formatMeasure(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return number.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function formatEpochUtc(ms) {
  const number = Number(ms);
  if (!Number.isFinite(number)) return null;
  const date = new Date(number);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function formatIsoUtc(iso) {
  if (!iso || typeof iso !== "string") return null;
  if (!iso.endsWith("Z")) return iso;
  const day = iso.slice(0, 10);
  const clock = iso.slice(11, 16);
  if (/^\d{2}:\d{2}$/.test(clock)) return day + " " + clock + " UTC";
  return day;
}

function formatCoord(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return Math.abs(lat).toFixed(4) + "° " + ns + ", " + Math.abs(lon).toFixed(4) + "° " + ew;
}

function satelliteLabel(code) {
  if (!code) return null;
  const name = SATELLITES[code];
  return name ? code + " (" + name + ")" : String(code);
}

function dayNightLabel(value) {
  if (value === "D") return "Day";
  if (value === "N") return "Night";
  return value || null;
}

function frpColor(frp) {
  const value = Number(frp);
  if (!Number.isFinite(value)) return COLORS.frpMissing;
  let color = FRP_STOPS[0].color;
  for (const stop of FRP_STOPS) {
    if (value >= stop.min) color = stop.color;
  }
  return color;
}

function frpRadius(frp) {
  const value = Number.isFinite(Number(frp)) ? Math.max(0, Number(frp)) : 0;
  return clamp(3.2 + Math.log10(value + 1) * 5.2, 3.2, 13);
}

function acresRadius(acres) {
  if (!Number.isFinite(acres)) return 6;
  return clamp(5 + Math.log10(acres + 1) * 3.1, 6, 18);
}

function confidenceOpacity(value) {
  if (value === "high") return 0.95;
  if (value === "nominal") return 0.82;
  if (value === "low") return 0.55;
  return 0.7;
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

function selectedSource() {
  const pressed = document.querySelector("#sourceSwitch button[aria-pressed='true']");
  return pressed ? pressed.dataset.source : "all";
}

function hotLayerVisible() {
  return Boolean($("hot").checked) && selectedSource() !== "eonet";
}

function eventLayerVisible() {
  return selectedSource() !== "firms";
}

async function getJson(url, options) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: (options && options.cache) || "no-store",
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error("the response was not JSON");
    }
  } catch (error) {
    if (error && error.name === "AbortError") throw new Error("the request timed out");
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

function withQuery(base, params) {
  const url = new URL(base, window.location.href);
  Object.entries(params).forEach(([key, value]) => {
    if (value != null) url.searchParams.set(key, String(value));
  });
  return url.toString();
}

function showToast(message) {
  const node = $("toast");
  node.hidden = false;
  node.textContent = message;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    node.hidden = true;
  }, TOAST_MS);
}

function setHotState(message, isError) {
  const node = $("hotState");
  node.textContent = message;
  node.classList.toggle("is-error", Boolean(isError));
}

function announce(message) {
  $("selectionAnnouncer").textContent = message;
}

function parseTitle(title) {
  const parts = String(title || "").split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 3) {
    return {
      region: parts[parts.length - 1],
      county: parts[parts.length - 2],
      name: parts.slice(0, -2).join(", "),
    };
  }
  if (parts.length === 2) return { region: parts[1], county: null, name: parts[0] };
  return { region: null, county: null, name: title || "Untitled incident" };
}

function normalizeEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  const geoms = (raw.geometry || []).filter((geom) => geom && geom.type === "Point" && Array.isArray(geom.coordinates));
  if (!geoms.length) return null;
  const track = [];
  for (const geom of geoms) {
    const lon = Number(geom.coordinates[0]);
    const lat = Number(geom.coordinates[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    track.push({ lat, lon, date: geom.date || "", geom });
  }
  if (!track.length) return null;
  const latest = track[track.length - 1];
  const geom = latest.geom;
  const parsed = parseTitle(raw.title);
  const acres = geom.magnitudeUnit === "acres" ? finiteOrNull(geom.magnitudeValue) : null;
  const title = raw.title || parsed.name;
  const sources = Array.isArray(raw.sources)
    ? raw.sources.map((source) => ({
      id: source && source.id ? String(source.id) : null,
      url: source && source.url ? String(source.url) : null,
    })).filter((source) => source.id || source.url)
    : [];
  const category = Array.isArray(raw.categories) && raw.categories[0] ? raw.categories[0].title || null : null;
  return {
    id: String(raw.id || latest.lat + "," + latest.lon + "," + (latest.date || "")),
    title,
    name: parsed.name,
    county: parsed.county,
    region: parsed.region,
    lat: latest.lat,
    lon: latest.lon,
    date: latest.date || "",
    acres,
    magnitudeValue: geom.magnitudeValue == null ? null : geom.magnitudeValue,
    magnitudeUnit: geom.magnitudeUnit || null,
    rx: /prescribed|\bRX\b/i.test(title),
    description: typeof raw.description === "string" && raw.description.trim() ? raw.description.trim() : null,
    link: raw.link || null,
    sources,
    sourceId: sources[0] ? sources[0].id : null,
    eonetCategory: category,
    closed: raw.closed || null,
    pointCount: track.length,
    track: track.map((point) => [point.lat, point.lon]),
  };
}

function asEvents(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.events)) return payload.events;
  return [];
}

function newestDate(events) {
  let best = "";
  for (const ev of events) {
    const day = (ev.date || "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day > best) best = day;
  }
  return best || null;
}

function matchesSize(ev, band) {
  if (!band) return true;
  const acres = ev.acres;
  if (band === "unknown") return acres == null;
  if (acres == null) return false;
  if (band === "lt1000") return acres < SIZE_SMALL;
  if (band === "1k") return acres >= SIZE_SMALL && acres < SIZE_MID;
  if (band === "5k") return acres >= SIZE_MID && acres < SIZE_LARGE;
  if (band === "20k") return acres >= SIZE_LARGE;
  return true;
}

function passes(ev, options) {
  const opts = options || {};
  const type = $("type").value;
  if (type === "wild" && ev.rx) return false;
  if (type === "rx" && !ev.rx) return false;
  const query = $("q").value.trim().toLowerCase();
  if (query) {
    const haystack = [ev.title, ev.name, ev.county, ev.region, ev.description, ev.sourceId]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  if (!opts.ignoreRegion && $("region").value && ev.region !== $("region").value) return false;
  if (!matchesSize(ev, $("size").value)) return false;
  const from = $("dateFrom").value;
  if (from && (!ev.date || ev.date.slice(0, 10) < from)) return false;
  return true;
}

function filteredEvents(options) {
  return state.events.filter((ev) => passes(ev, options));
}

function sortedEvents(list) {
  const mode = $("sort").value;
  const out = list.slice();
  if (mode === "near" && state.me) {
    out.forEach((ev) => {
      ev.km = distanceKm(state.me[0], state.me[1], ev.lat, ev.lon);
    });
    out.sort((a, b) => a.km - b.km);
    return out;
  }
  if (mode === "size") {
    out.sort((a, b) => (b.acres || 0) - (a.acres || 0) || String(b.date).localeCompare(String(a.date)));
    return out;
  }
  if (mode === "name") {
    out.sort((a, b) => String(a.title).localeCompare(String(b.title)));
    return out;
  }
  out.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  return out;
}

function visibleEvents() {
  return sortedEvents(filteredEvents());
}

function countInView(events) {
  if (!map) return 0;
  const bounds = map.getBounds();
  return events.filter((ev) => bounds.contains([ev.lat, ev.lon])).length;
}

function topRegions(events, limit) {
  const byRegion = new Map();
  for (const ev of events) {
    const key = ev.region || "Unparsed title";
    const row = byRegion.get(key) || { region: key, acres: 0, acresKnown: 0, count: 0 };
    row.count += 1;
    if (ev.acres != null) {
      row.acres += ev.acres;
      row.acresKnown += 1;
    }
    byRegion.set(key, row);
  }
  return [...byRegion.values()].sort((a, b) => {
    if (b.acres !== a.acres) return b.acres - a.acres;
    if (b.count !== a.count) return b.count - a.count;
    return a.region.localeCompare(b.region);
  }).slice(0, limit);
}

function eonetStatusText() {
  const latest = state.newestEventDate ? " Latest incident report " + state.newestEventDate + "." : "";
  const skipped = state.skipped
    ? " " + formatInt(state.skipped) + " events had no point geometry and are not mapped."
    : "";
  if (state.mode === "live") {
    const fetched = state.fetchedAt ? " Fetched " + formatEpochUtc(state.fetchedAt) + "." : "";
    return "Live NASA EONET. " + formatInt(state.events.length) + " open incidents with a point." + fetched + latest + skipped;
  }
  if (state.mode === "snapshot") {
    return "Showing the saved EONET snapshot because the live feed did not load. "
      + formatInt(state.events.length) + " incidents with a point." + latest + skipped;
  }
  if (state.mode === "empty") {
    return "NASA EONET could not be loaded, and the saved snapshot was unreachable. No incidents are shown.";
  }
  return "Loading NASA EONET…";
}

function eonetFreshNote() {
  if (state.mode === "live" && state.fetchedAt) {
    const latest = state.newestEventDate ? " Latest incident report " + state.newestEventDate + "." : "";
    return "EONET fetched " + formatEpochUtc(state.fetchedAt) + "." + latest;
  }
  if (state.mode === "snapshot") {
    const latest = state.newestEventDate ? " Latest geometry date in the file: " + state.newestEventDate + "." : "";
    return "Saved EONET snapshot, live feed unavailable." + latest;
  }
  if (state.mode === "empty") return "EONET did not load.";
  return "Waiting for EONET.";
}

async function loadEvents() {
  const days = allowedNumber($("days").value, DAY_WINDOWS, 30);
  $("status").textContent = "Loading NASA EONET…";
  const liveUrl = withQuery(config.eonet, {
    category: "wildfires",
    status: "open",
    days: String(days),
    limit: String(EONET_LIMIT),
  });
  let payload = null;
  let mode = "live";
  try {
    payload = await getJson(liveUrl);
  } catch (error) {
    mode = "snapshot";
    try {
      const snapshotUrl = new URL(config.snapshot, window.location.href).href;
      payload = await getJson(snapshotUrl, { cache: "default" });
    } catch (snapshotError) {
      state.mode = "empty";
      state.events = [];
      state.fetchedAt = null;
      state.newestEventDate = null;
      document.body.dataset.eonet = "error";
      $("status").textContent = eonetStatusText();
      renderEvents();
      return;
    }
  }
  const raw = asEvents(payload);
  const normalized = [];
  let skipped = 0;
  for (const item of raw) {
    const ev = normalizeEvent(item);
    if (ev) normalized.push(ev);
    else skipped += 1;
  }
  state.events = normalized;
  state.skipped = skipped;
  state.returned = raw.length;
  state.mode = mode;
  state.fetchedAt = mode === "live" ? Date.now() : null;
  state.newestEventDate = newestDate(normalized);
  if (state.selected && state.selected.kind === "event" && !normalized.some((ev) => ev.id === state.selected.id)) {
    state.selected = null;
    hideRing();
    clearTrack();
  }
  document.body.dataset.eonet = "ready";
  document.body.dataset.eonetMode = mode;
  $("status").textContent = eonetStatusText();
  renderEvents();
}

function firmsQueryParts() {
  const age = allowedNumber($("hotAge").value, HOT_AGES, DEFAULT_HOT_AGE);
  const confidence = $("confidence").value;
  const minFrp = allowedNumber($("minFrp").value, MIN_FRP_OPTIONS, 0);
  const parts = ["hours_old <= " + age];
  if (confidence === "high" || confidence === "nominal" || confidence === "low") {
    parts.push("confidence = '" + confidence + "'");
  } else if (confidence === "nominal-high") {
    parts.push("confidence IN ('nominal','high')");
  }
  if (minFrp > 0) parts.push("frp >= " + minFrp);
  return { where: parts.join(" AND "), age, confidence, minFrp };
}

function viewEnvelope() {
  const bounds = map.getBounds();
  let west = bounds.getWest();
  let south = clamp(bounds.getSouth(), -85, 85);
  let east = bounds.getEast();
  let north = clamp(bounds.getNorth(), -85, 85);
  if (north < south) {
    const swap = north;
    north = south;
    south = swap;
  }
  if (west > east || east - west >= 359) return "-180,-85,180,85";
  west = clamp(west, -180, 180);
  east = clamp(east, -180, 180);
  if (east - west < 0.05) return "-180,-85,180,85";
  return [west, south, east, north].map((value) => value.toFixed(4)).join(",");
}

function parseHotFeature(feature) {
  const props = feature && feature.properties ? feature.properties : null;
  const coords = feature && feature.geometry && feature.geometry.coordinates;
  if (!props || !coords || coords.length < 2) return null;
  const lon = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const id = props.OBJECTID != null
    ? String(props.OBJECTID)
    : [lat, lon, props.acq_time, props.frp].join(",");
  return {
    id,
    lat,
    lon,
    frp: finiteOrNull(props.frp),
    confidence: props.confidence || null,
    brightTi4: finiteOrNull(props.bright_ti4),
    brightTi5: finiteOrNull(props.bright_ti5),
    scan: finiteOrNull(props.scan),
    track: finiteOrNull(props.track),
    acqTime: finiteOrNull(props.acq_time),
    acqDate: finiteOrNull(props.acq_date),
    esriTime: finiteOrNull(props.esritimeutc),
    hoursOld: props.hours_old == null ? null : Number(props.hours_old),
    satellite: props.satellite || null,
    daynight: props.daynight || null,
    version: props.version || null,
  };
}

function filterEcho(query) {
  const bits = [];
  if (query.confidence !== "all") bits.push("confidence " + query.confidence);
  if (query.minFrp > 0) bits.push("FRP at least " + query.minFrp + " MW");
  return bits.length ? " Filters: " + bits.join(", ") + "." : "";
}

function hotSuccessMessage(meta, query) {
  const echo = filterEcho(query);
  const source = " Source: NASA FIRMS near-real-time, NIFC public service, no key.";
  if (meta.count === 0) {
    return "No VIIRS detections in this view for the last " + meta.age + " h." + echo;
  }
  const countText = meta.count == null ? "a count was not returned" : formatInt(meta.count) + " VIIRS detections in this view";
  const newest = meta.newestHours == null ? "" : " Newest hours_old is " + formatInt(meta.newestHours) + ".";
  if (meta.hidden) {
    return "Detections are hidden by the source filter. " + countText + ", last " + meta.age + " h." + newest + echo + source;
  }
  const drawn = meta.truncated
    ? " Map shows " + formatInt(meta.drawn) + " strongest by fire radiative power."
    : " Map shows all " + formatInt(meta.drawn) + " returned.";
  return countText + ", last " + meta.age + " h." + newest + drawn + echo + source;
}

let hotSlowTimer = 0;

async function loadHot() {
  const seq = ++hotSeq;
  const ageFallback = allowedNumber($("hotAge").value, HOT_AGES, DEFAULT_HOT_AGE);
  if (!$("hot").checked) {
    state.hotspots = [];
    state.hotMeta = emptyHotMeta("off");
    state.hotMeta.age = ageFallback;
    hotLayer.clearLayers();
    setHotState("Satellite detections off.");
    document.body.dataset.hot = "off";
    renderList();
    renderKpis();
    updateSelectionRing();
    return;
  }
  const query = firmsQueryParts();
  const envelope = viewEnvelope();
  const draw = hotLayerVisible();
  setHotState("Loading satellite detections for this view…");
  window.clearTimeout(hotSlowTimer);
  state.hotMeta = Object.assign({}, state.hotMeta, { slow: false });
  hotSlowTimer = window.setTimeout(function () {
    if (state.hotMeta.status === "loading" || state.hotMeta.status === "refreshing") {
      state.hotMeta = Object.assign({}, state.hotMeta, { slow: true });
      renderKpis();
      setHotState("Satellite detections are slow to answer. The map and reported incidents above are already live.", true);
    }
  }, 8000);
  if (state.hotMeta.status === "ok" || state.hotMeta.status === "refreshing") {
    state.hotMeta = Object.assign({}, state.hotMeta, { status: "refreshing", age: query.age });
  } else {
    state.hotMeta = Object.assign(emptyHotMeta("loading"), { age: query.age });
    renderKpis();
  }
  const shared = {
    where: query.where,
    geometry: envelope,
    geometryType: "esriGeometryEnvelope",
    inSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
  };
  try {
    const statsPayload = await getJson(withQuery(config.firmsQuery, Object.assign({}, shared, {
      f: "json",
      returnGeometry: "false",
      outStatistics: JSON.stringify([
        { statisticType: "count", onStatisticField: "OBJECTID", outStatisticFieldName: "n" },
        { statisticType: "max", onStatisticField: "frp", outStatisticFieldName: "frp_max" },
        { statisticType: "min", onStatisticField: "hours_old", outStatisticFieldName: "h_min" },
      ]),
    })));
    if (seq !== hotSeq) return;
    if (statsPayload.error) throw new Error(statsPayload.error.message || "service error");
    let features = [];
    let exceeded = false;
    if (draw) {
      const featurePayload = await getJson(withQuery(config.firmsQuery, Object.assign({}, shared, {
        f: "geojson",
        outFields: HOT_FIELDS,
        outSR: "4326",
        resultRecordCount: String(HOT_FEATURE_LIMIT),
        orderByFields: "frp DESC",
        returnGeometry: "true",
      })));
      if (seq !== hotSeq) return;
      if (featurePayload.error) throw new Error(featurePayload.error.message || "service error");
      features = (featurePayload.features || []).map(parseHotFeature).filter(Boolean);
      exceeded = Boolean(featurePayload.exceededTransferLimit);
    }
    const attrs = statsPayload.features && statsPayload.features[0] ? statsPayload.features[0].attributes || {} : {};
    const count = finiteOrNull(attrs.n);
    state.hotspots = features;
    state.hotMeta = {
      status: "ok",
      count,
      peakFrp: finiteOrNull(attrs.frp_max),
      newestHours: attrs.h_min == null ? null : Number(attrs.h_min),
      drawn: features.length,
      truncated: draw && count != null ? features.length < count : draw && exceeded,
      age: query.age,
      confidence: query.confidence,
      minFrp: query.minFrp,
      error: null,
      hidden: !draw,
    };
    drawHotspots(features);
    setHotState(hotSuccessMessage(state.hotMeta, query), false);
    document.body.dataset.hot = "ready";
  } catch (error) {
    if (seq !== hotSeq) return;
    const message = error && error.message ? error.message : "request failed";
    state.hotspots = [];
    state.hotMeta = Object.assign(emptyHotMeta("error"), { age: query.age, error: message, hidden: !draw });
    hotLayer.clearLayers();
    setHotState("Satellite detections unavailable right now (" + message + "). Reported incidents still work.", true);
    document.body.dataset.hot = "error";
  }
  renderList();
  renderKpis();
  updateSelectionRing();
}

function drawHotspots(hots) {
  hotLayer.clearLayers();
  if (!hotLayerVisible()) return;
  for (const hot of hots) {
    const fill = frpColor(hot.frp);
    const marker = L.circleMarker([hot.lat, hot.lon], {
      renderer: hotRenderer,
      pane: "hotPane",
      radius: frpRadius(hot.frp),
      color: fill === COLORS.frpTop ? "#24160f" : fill,
      weight: 0.8,
      fillColor: fill,
      fillOpacity: confidenceOpacity(hot.confidence),
    });
    marker.on("click", () => selectHot(hot, "map"));
    marker.on("mouseover", () => showHover([hot.lat, hot.lon], frpRadius(hot.frp) + 4));
    marker.on("mouseout", hideHover);
    marker.addTo(hotLayer);
  }
}

function drawEventMarkers(events) {
  eventLayer.clearLayers();
  eventMarkers.clear();
  if (!eventLayerVisible()) return;
  for (const ev of events) {
    const color = ev.rx ? COLORS.prescribed : COLORS.wildfire;
    const marker = L.circleMarker([ev.lat, ev.lon], {
      renderer: eventRenderer,
      pane: "eventPane",
      radius: acresRadius(ev.acres),
      color,
      weight: 2,
      fillColor: color,
      fillOpacity: 0.22,
    });
    marker.on("click", () => selectEvent(ev.id, "map"));
    marker.on("mouseover", () => showHover(marker.getLatLng(), acresRadius(ev.acres) + 5));
    marker.on("mouseout", hideHover);
    marker.addTo(eventLayer);
    eventMarkers.set(ev.id, marker);
  }
}

function drawMe() {
  meLayer.clearLayers();
  if (!state.me) return;
  L.circleMarker(state.me, {
    pane: "pickPane",
    radius: 6,
    color: COLORS.you,
    weight: 2,
    fillColor: COLORS.you,
    fillOpacity: 0.95,
  }).bindTooltip("Your location, kept in this browser", { direction: "top" }).addTo(meLayer);
}

function clearTrack() {
  if (trackLayer) trackLayer.clearLayers();
}

function drawTrack(ev) {
  clearTrack();
  if (!ev || !ev.track || ev.track.length < 2) return;
  L.polyline(ev.track, {
    pane: "eventPane",
    color: ev.rx ? COLORS.prescribed : COLORS.wildfire,
    weight: 2,
    opacity: 0.85,
  }).addTo(trackLayer);
}

function makeRing(color) {
  return L.circleMarker([0, 0], {
    pane: "pickPane",
    radius: 8,
    color,
    weight: 2,
    fill: false,
    fillOpacity: 0,
    opacity: 0,
    interactive: false,
  }).addTo(map);
}

function showRing(latlng, radius) {
  selectionRing.setLatLng(latlng);
  selectionRing.setRadius(radius);
  selectionRing.setStyle({ opacity: 1 });
}

function hideRing() {
  selectionRing.setStyle({ opacity: 0 });
}

function showHover(latlng, radius) {
  hoverRing.setLatLng(latlng);
  hoverRing.setRadius(radius);
  hoverRing.setStyle({ opacity: 0.95 });
}

function hideHover() {
  hoverRing.setStyle({ opacity: 0 });
}

function updateSelectionRing() {
  const selected = state.selected;
  if (!selected) {
    hideRing();
    return;
  }
  if (selected.kind === "event") {
    const marker = eventMarkers.get(selected.id);
    const ev = state.events.find((item) => item.id === selected.id);
    if (!marker || !ev) {
      hideRing();
      return;
    }
    showRing(marker.getLatLng(), acresRadius(ev.acres) + 6);
    return;
  }
  if (!selected.record) {
    hideRing();
    return;
  }
  showRing([selected.record.lat, selected.record.lon], frpRadius(selected.record.frp) + 5);
}

function focusLatLng(latlng, minZoom) {
  const zoom = Math.max(map.getZoom(), minZoom);
  const target = L.latLng(latlng);
  const zoomChange = zoom !== map.getZoom();
  const offCenter = map.getCenter().distanceTo(target) > 2500;
  if (!zoomChange && !offCenter) return;
  if (prefersReducedMotion()) map.setView(target, zoom, { animate: false });
  else map.flyTo(target, zoom, { duration: 0.65 });
}

function frameIncidents() {
  const events = visibleEvents();
  if (!events.length) {
    showToast("No incidents match the current filters.");
    return;
  }
  if (events.length === 1) {
    focusLatLng([events[0].lat, events[0].lon], FRAME_MAX_ZOOM);
    return;
  }
  const bounds = L.latLngBounds(events.map((ev) => [ev.lat, ev.lon]));
  map.fitBounds(bounds, {
    padding: [32, 32],
    animate: !prefersReducedMotion(),
    maxZoom: FRAME_MAX_ZOOM,
  });
}

function fillRegions(events) {
  const select = $("region");
  const current = select.value;
  const counts = new Map();
  for (const ev of events) {
    if (!ev.region) continue;
    counts.set(ev.region, (counts.get(ev.region) || 0) + 1);
  }
  const names = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (current && !names.some(([name]) => name === current)) names.push([current, 0]);
  const signature = names.map(([name, count]) => name + ":" + count).join("|");
  if (signature === regionSignature && select.options.length) return;
  regionSignature = signature;
  const options = ['<option value="">All regions</option>'].concat(
    names.map(([name, count]) => `<option value="${esc(name)}">${esc(name)} (${formatInt(count)})</option>`),
  );
  select.innerHTML = options.join("");
  if ([...select.options].some((option) => option.value === current)) select.value = current;
}

function renderEvents() {
  drawEventMarkers(visibleEvents());
  fillRegions(filteredEvents({ ignoreRegion: true }));
  updateSelectionRing();
  renderList();
  renderKpis();
  if (state.selected) renderDetail();
}

function findHot(id) {
  return state.hotspots.find((item) => item.id === id)
    || (state.selected && state.selected.kind === "hot" && state.selected.record && state.selected.record.id === id
      ? state.selected.record
      : null);
}

function hotListRows() {
  const sorted = state.hotspots.slice().sort((a, b) => (b.frp || 0) - (a.frp || 0));
  let rows = sorted.slice(0, HOT_LIST_LIMIT);
  if (state.selected && state.selected.kind === "hot" && state.selected.record) {
    const selected = state.selected.record;
    if (!rows.some((row) => row.id === selected.id)) rows = [selected].concat(rows).slice(0, HOT_LIST_LIMIT);
  }
  return rows;
}

function eventRow(ev) {
  const current = state.selected && state.selected.kind === "event" && state.selected.id === ev.id;
  const kind = ev.rx ? "Prescribed burn" : "Wildfire";
  const acres = ev.acres == null ? "Size not reported" : formatAcresFull(ev.acres) + " acres";
  const day = ev.date ? ev.date.slice(0, 10) : "Date not reported";
  const place = [ev.county, ev.region].filter(Boolean).join(", ") || "Region not parsed from the title";
  const near = $("sort").value === "near" && state.me && Number.isFinite(ev.km)
    ? " · " + Math.round(ev.km).toLocaleString() + " km"
    : "";
  return `<button type="button" class="row-btn" data-kind="event" data-id="${esc(ev.id)}" aria-current="${current ? "true" : "false"}">
    <i class="swatch ${ev.rx ? "rx" : "wild"}" aria-hidden="true"></i>
    <span><strong>${esc(ev.name || ev.title)}</strong><small>${esc(place)}</small><small>${esc(kind)} · ${esc(acres)} · ${esc(day)}${esc(near)}</small></span>
  </button>`;
}

function hotRow(hot) {
  const current = state.selected && state.selected.kind === "hot" && state.selected.id === hot.id;
  const frp = hot.frp == null ? "FRP not reported" : formatFrp(hot.frp) + " MW";
  const confidence = hot.confidence || "confidence not reported";
  const age = hot.hoursOld == null ? "age not reported" : hot.hoursOld + " h old";
  const when = hot.acqTime ? formatEpochUtc(hot.acqTime) : "acquisition time not reported";
  const sat = satelliteLabel(hot.satellite) || "satellite not reported";
  const day = dayNightLabel(hot.daynight) || "day/night not reported";
  return `<button type="button" class="row-btn" data-kind="hot" data-id="${esc(hot.id)}" aria-current="${current ? "true" : "false"}">
    <i class="swatch" style="background:${frpColor(hot.frp)}" aria-hidden="true"></i>
    <span><strong>${esc(frp)} · ${esc(confidence)}</strong><small>${esc(sat)} · ${esc(day)} · ${esc(age)}</small><small>${esc(when)}</small></span>
  </button>`;
}

function renderList() {
  const list = $("list");
  const previous = document.activeElement;
  const focusId = previous && list.contains(previous) ? previous.dataset.id : null;
  const scroll = list.scrollTop;
  const events = visibleEvents();
  const eventCount = events.length;
  const hotCount = state.hotMeta.count;
  $("tabEvents").setAttribute("aria-selected", state.listTab === "events" ? "true" : "false");
  $("tabHots").setAttribute("aria-selected", state.listTab === "hots" ? "true" : "false");
  $("tabEvents").textContent = "Incidents (" + formatInt(eventCount) + ")";
  $("tabHots").textContent = "Detections" + (hotCount == null ? "" : " (" + formatInt(hotCount) + ")");
  list.setAttribute("aria-labelledby", state.listTab === "events" ? "tabEvents" : "tabHots");
  if (state.listTab === "events") {
    const sortLabel = { newest: "newest report", size: "reported size", name: "name", near: "distance" }[$("sort").value] || "newest report";
    const nearNote = $("sort").value === "near" && !state.me ? " Choose Fires near me to sort by distance." : "";
    $("listMeta").textContent = formatInt(eventCount) + " shown · sorted by " + sortLabel + "." + nearNote;
    list.innerHTML = events.length
      ? events.map(eventRow).join("")
      : '<p class="empty">No incidents match these filters. <button type="button" class="text-btn" data-action="clear">Clear filters</button></p>';
  } else if (!$("hot").checked || state.hotMeta.status === "off") {
    $("listMeta").textContent = "Satellite detections are off.";
    list.innerHTML = '<p class="empty">Turn satellite detections on to load VIIRS hotspots for this view.</p>';
  } else if (state.hotMeta.status === "error") {
    $("listMeta").textContent = "The VIIRS service did not answer.";
    list.innerHTML = '<p class="empty">Detections are unavailable. Reported incidents are unchanged.</p>';
  } else if (state.hotMeta.status === "loading" || state.hotMeta.status === "idle") {
    $("listMeta").textContent = "Loading detections…";
    list.innerHTML = '<p class="empty">Asking the VIIRS service for this map view.</p>';
  } else if (!state.hotspots.length && hotLayerVisible()) {
    $("listMeta").textContent = "No detections in this view for the current filters.";
    list.innerHTML = '<p class="empty">No VIIRS detections matched this view. Zoom or widen the age and confidence filters.</p>';
  } else if (!hotLayerVisible()) {
    $("listMeta").textContent = "The detection layer is hidden. The summary still counts this view.";
    list.innerHTML = '<p class="empty">Choose All or FIRMS to draw detections. The count above is still the service total for this view.</p>';
  } else {
    const rows = hotListRows();
    const capped = state.hotspots.length > rows.length;
    $("listMeta").textContent = (capped ? "Strongest " + formatInt(rows.length) + " on this list. " : "")
      + formatInt(state.hotMeta.drawn) + " drawn"
      + (state.hotMeta.count == null ? "." : " of " + formatInt(state.hotMeta.count) + " counted in view.");
    list.innerHTML = rows.map(hotRow).join("");
  }
  list.scrollTop = scroll;
  if (focusId) {
    const next = list.querySelector('[data-id="' + CSS.escape(focusId) + '"]');
    if (next) next.focus();
  }
}

function metric(label, value) {
  if (value == null || value === "") return "";
  return `<p><span>${esc(label)}</span><strong>${esc(value)}</strong></p>`;
}

function linkList(links) {
  const seen = new Set();
  const items = [];
  for (const link of links) {
    const href = safeUrl(link.href);
    if (!href || seen.has(href)) continue;
    seen.add(href);
    items.push(`<li><a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(link.label)}</a></li>`);
  }
  if (!items.length) return "";
  return `<ul class="links">${items.join("")}</ul>`;
}

function osmUrl(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const la = lat.toFixed(5);
  const lo = lon.toFixed(5);
  return "https://www.openstreetmap.org/?mlat=" + la + "&mlon=" + lo + "#map=10/" + la + "/" + lo;
}

function confidencePlain(value) {
  if (value === "low") return "Low confidence usually means a weaker thermal anomaly, and in daytime it is often associated with sun glint.";
  if (value === "nominal") return "Nominal confidence means a clear thermal anomaly that was not flagged as daytime sun glint.";
  if (value === "high") return "High confidence means the pixel saturated the sensor, which usually indicates a strong detection.";
  return "This page does not add an interpretation for an unrecognized confidence code.";
}

function eventNarrative(ev) {
  const kind = ev.rx ? "prescribed burn" : "wildfire";
  const sentences = ["NASA EONET lists this as an open " + kind + "."];
  const when = formatIsoUtc(ev.date);
  if (when) sentences.push("The latest point in the record is dated " + when + ".");
  if (ev.acres != null) sentences.push("The reported size on that point is " + formatAcresFull(ev.acres) + " acres.");
  else if (ev.magnitudeValue != null && ev.magnitudeUnit) {
    sentences.push("The reported magnitude is " + ev.magnitudeValue + " " + ev.magnitudeUnit + ".");
  } else sentences.push("This record has no reported size.");
  if (ev.description) sentences.push('The source note says: "' + ev.description + '".');
  if (ev.region) sentences.push('The region "' + ev.region + '" is parsed from the event title, the text after the last comma, so it is approximate.');
  if (ev.rx) sentences.push('The prescribed-burn label comes from the title containing "Prescribed" or "RX". EONET still files it under the wildfires category.');
  if (ev.pointCount > 1) sentences.push("This record has " + ev.pointCount + " point geometries. The marker and the line use those coordinates in order, and the latest point is the one summarized above.");
  sentences.push("EONET can leave an incident open long after the last update. This is a reported incident, not a live perimeter and not an evacuation notice.");
  return sentences.join(" ");
}

function clockOffsetHours(acq, esri) {
  if (acq == null || esri == null) return null;
  const hours = (esri - acq) / 3600000;
  if (!Number.isFinite(hours)) return null;
  return Math.round(hours * 10) / 10;
}

function offsetSentence(hours) {
  if (hours == null) return null;
  const absolute = Math.abs(hours);
  const shown = Number.isInteger(absolute) ? String(absolute) : absolute.toFixed(1);
  if (hours === 0) return "In this record, esritimeutc matches acq_time.";
  const direction = hours > 0 ? "ahead of" : "behind";
  return "In this record, esritimeutc is " + shown + " hours " + direction + " acq_time. The acquisition time above is acq_time.";
}

function hotNarrative(hot) {
  const sentences = ["This is one VIIRS thermal hotspot from NASA FIRMS near-real-time data, as published by the National Interagency Fire Center. It is a hot pixel, not a confirmed fire."];
  if (hot.confidence) sentences.push("The confidence class is " + hot.confidence + ". " + confidencePlain(hot.confidence));
  else sentences.push("Confidence was not included for this pixel.");
  if (hot.frp != null) {
    sentences.push("Fire radiative power is " + formatFrp(hot.frp) + " megawatts, the energy release rate estimated for this pixel at the overpass. A higher value means a more intense detection, not a larger burned area.");
  } else sentences.push("Fire radiative power was not included for this pixel.");
  if (hot.brightTi4 != null) {
    let line = "The I-4 brightness temperature is " + formatKelvin(hot.brightTi4) + ".";
    if (hot.brightTi4 >= I4_SATURATION_K) {
      line += " That meets the 367 K saturation point of VIIRS band I-4, so the pixel was at or hotter than that channel could measure.";
    }
    sentences.push(line);
  }
  if (hot.hoursOld != null) sentences.push("The service marks it " + hot.hoursOld + " hours old.");
  const offset = offsetSentence(clockOffsetHours(hot.acqTime, hot.esriTime));
  if (offset) sentences.push(offset);
  sentences.push("A single fire can produce many pixels, and hot pixels can also be industry, gas flares, or sun glint. For safety decisions, use your local fire authority.");
  return sentences.join(" ");
}

function eventHidden(ev) {
  return !visibleEvents().some((item) => item.id === ev.id);
}

function renderDetail() {
  const node = $("detail");
  const scroll = node.scrollTop;
  const selected = state.selected;
  node.classList.toggle("is-empty", !selected);
  if (!selected) {
    node.innerHTML = '<p class="eyebrow">Selection</p><h2>Nothing selected</h2><p class="plain">Choose an incident or a detection. Every figure in this panel is copied from the NASA record.</p>';
    node.scrollTop = scroll;
    clearTrack();
    return;
  }
  if (selected.kind === "event") {
    const ev = state.events.find((item) => item.id === selected.id);
    if (!ev) {
      state.selected = null;
      node.innerHTML = '<p class="eyebrow">Selection</p><h2>Record no longer in this response</h2><p class="plain">The incident is not in the current EONET payload.</p>';
      return;
    }
    drawTrack(ev);
    const links = [];
    for (const source of ev.sources) {
      if (source.url) links.push({ href: source.url, label: (source.id || "Source") + " record" });
    }
    if (ev.link) links.push({ href: ev.link, label: "EONET event record" });
    const osm = osmUrl(ev.lat, ev.lon);
    if (osm) links.push({ href: osm, label: "This coordinate on OpenStreetMap" });
    const hidden = eventHidden(ev) ? '<p class="flag">Hidden by the current filters. Clear filters to see it in the list.</p>' : "";
    const sourceNames = ev.sources.map((source) => source.id).filter(Boolean).join(", ");
    node.innerHTML = `<p class="eyebrow">NASA EONET</p>
      <h2>${esc(ev.title)}</h2>
      <p class="tag-row"><span class="tag ${ev.rx ? "rx" : "wild"}">${ev.rx ? "Prescribed burn" : "Wildfire"}</span><span class="tag src">${esc(ev.eonetCategory || "Wildfires category")}</span></p>
      <div class="metrics">
        ${metric("Reported size", ev.acres == null ? (ev.magnitudeValue == null ? "Not in this record" : ev.magnitudeValue + " " + (ev.magnitudeUnit || "")) : formatAcresFull(ev.acres) + " acres")}
        ${metric("Latest report", formatIsoUtc(ev.date) || "Not in this record")}
        ${metric("Region from title", ev.region || "Not parsed")}
        ${metric("County from title", ev.county || "Not parsed")}
        ${metric("Coordinates", formatCoord(ev.lat, ev.lon))}
        ${metric("Source", sourceNames || "Not in this record")}
        ${metric("EONET id", ev.id)}
        ${metric("Points in record", String(ev.pointCount))}
      </div>
      <p class="plain">${esc(eventNarrative(ev))}</p>
      ${hidden}
      ${linkList(links)}
      <details class="raw"><summary>Source fields</summary><div class="metrics">
        ${metric("title", ev.title)}
        ${metric("geometry date", ev.date || null)}
        ${metric("magnitudeValue", ev.magnitudeValue)}
        ${metric("magnitudeUnit", ev.magnitudeUnit)}
        ${metric("latitude", String(ev.lat))}
        ${metric("longitude", String(ev.lon))}
        ${metric("description", ev.description)}
        ${metric("closed", ev.closed)}
        ${metric("link", ev.link)}
      </div></details>`;
    node.scrollTop = scroll;
    return;
  }
  const hot = selected.record;
  clearTrack();
  if (!hot) return;
  const links = [];
  const osm = osmUrl(hot.lat, hot.lon);
  if (osm) links.push({ href: osm, label: "This coordinate on OpenStreetMap" });
  links.push({ href: "https://firms.modaps.eosdis.nasa.gov/", label: "NASA FIRMS" });
  const offset = clockOffsetHours(hot.acqTime, hot.esriTime);
  node.innerHTML = `<p class="eyebrow">FIRMS VIIRS · NIFC</p>
    <h2>${esc(hot.frp == null ? "Detection" : formatFrp(hot.frp) + " MW")}</h2>
    <p class="tag-row"><span class="tag hot">${esc(hot.confidence || "confidence not reported")}</span><span class="tag src">Hot pixel</span></p>
    <div class="metrics">
      ${metric("Fire radiative power", hot.frp == null ? "Not in this record" : formatFrp(hot.frp) + " MW")}
      ${metric("Confidence", hot.confidence || "Not in this record")}
      ${metric("Acquisition (UTC)", hot.acqTime ? formatEpochUtc(hot.acqTime) : "Not in this record")}
      ${metric("Service age", hot.hoursOld == null ? "Not in this record" : hot.hoursOld + " h")}
      ${metric("I-4 brightness", formatKelvin(hot.brightTi4) || "Not in this record")}
      ${metric("I-5 brightness", formatKelvin(hot.brightTi5) || "Not in this record")}
      ${metric("Satellite", satelliteLabel(hot.satellite) || "Not in this record")}
      ${metric("Day or night", dayNightLabel(hot.daynight) || "Not in this record")}
      ${metric("Along-scan pixel size", hot.scan == null ? "Not in this record" : formatMeasure(hot.scan) + " km")}
      ${metric("Along-track pixel size", hot.track == null ? "Not in this record" : formatMeasure(hot.track) + " km")}
      ${metric("Coordinates", formatCoord(hot.lat, hot.lon))}
      ${metric("Product version", hot.version || "Not in this record")}
    </div>
    <p class="plain">${esc(hotNarrative(hot))}</p>
    ${linkList(links)}
    <details class="raw"><summary>Source fields</summary><div class="metrics">
      ${metric("OBJECTID", hot.id)}
      ${metric("frp", hot.frp)}
      ${metric("confidence", hot.confidence)}
      ${metric("bright_ti4", hot.brightTi4)}
      ${metric("bright_ti5", hot.brightTi5)}
      ${metric("acq_time", hot.acqTime ? formatEpochUtc(hot.acqTime) : null)}
      ${metric("acq_date", hot.acqDate ? formatEpochUtc(hot.acqDate) : null)}
      ${metric("hours_old", hot.hoursOld)}
      ${metric("esritimeutc", hot.esriTime ? formatEpochUtc(hot.esriTime) : null)}
      ${metric("esritimeutc minus acq_time (h)", offset)}
      ${metric("satellite", hot.satellite)}
      ${metric("daynight", hot.daynight)}
      ${metric("scan", hot.scan)}
      ${metric("track", hot.track)}
      ${metric("version", hot.version)}
      ${metric("latitude", String(hot.lat))}
      ${metric("longitude", String(hot.lon))}
    </div></details>`;
  node.scrollTop = scroll;
}

function renderKpis() {
  const events = visibleEvents();
  const inView = countInView(events);
  const regions = topRegions(events, 3);
  $("kpis").innerHTML = [
    kpiEvents(events, inView),
    kpiHots(),
    kpiPeak(),
    kpiRegions(regions),
    kpiFresh(),
  ].join("");
}

function kpiEvents(events, inView) {
  const wild = events.filter((ev) => !ev.rx).length;
  const prescribed = events.length - wild;
  return `<article class="kpi"><p class="kpi-value">${formatInt(events.length)}</p><p class="kpi-label">Open incidents</p><p class="kpi-note">${formatInt(wild)} wildfire · ${formatInt(prescribed)} prescribed, after filters. ${formatInt(inView)} inside the map view. NASA EONET.</p></article>`;
}

function kpiHots() {
  const hot = state.hotMeta;
  if (!$("hot").checked || hot.status === "off") {
    return '<article class="kpi"><p class="kpi-value">Off</p><p class="kpi-label">Detections in view</p><p class="kpi-note">Satellite detections are switched off.</p></article>';
  }
  if (hot.status === "error") {
    return `<article class="kpi"><p class="kpi-value">—</p><p class="kpi-label">Detections in view</p><p class="kpi-note">The VIIRS service did not answer. ${esc(hot.error || "")}</p></article>`;
  }
  if (hot.status !== "ok" && hot.status !== "refreshing") {
    const note = hot.slow
      ? "Satellite detections are slow to answer. The map and incidents are already live."
      : "Asking the VIIRS service for this map view.";
    return `<article class="kpi"><p class="kpi-value">…</p><p class="kpi-label">Detections in view</p><p class="kpi-note">${note}</p></article>`;
  }
  const count = hot.count == null ? "—" : formatInt(hot.count);
  const updating = hot.status === "refreshing" ? " Updating this view." : "";
  const cap = hot.hidden
    ? "Layer hidden by the source filter."
    : (hot.truncated ? "Map draws " + formatInt(hot.drawn) + " strongest by FRP." : "Map draws every detection returned.");
  return `<article class="kpi"><p class="kpi-value">${count}</p><p class="kpi-label">Detections in view</p><p class="kpi-note">Last ${formatInt(hot.age)} h. ${cap}${updating} NASA FIRMS via NIFC.</p></article>`;
}

function kpiPeak() {
  const hot = state.hotMeta;
  if (!$("hot").checked || hot.status === "off") {
    return '<article class="kpi"><p class="kpi-value">Off</p><p class="kpi-label">Peak FRP in view</p><p class="kpi-note">Turn detections on to read fire radiative power.</p></article>';
  }
  if (hot.status === "error") {
    return '<article class="kpi"><p class="kpi-value">—</p><p class="kpi-label">Peak FRP in view</p><p class="kpi-note">Unavailable until the VIIRS service answers.</p></article>';
  }
  if ((hot.status === "ok" || hot.status === "refreshing") && hot.peakFrp != null) {
    const updating = hot.status === "refreshing" ? " Refreshing." : "";
    return `<article class="kpi"><p class="kpi-value">${formatFrp(hot.peakFrp)}<span class="unit"> MW</span></p><p class="kpi-label">Peak FRP in view</p><p class="kpi-note">Maximum fire radiative power from the service aggregate for this view and these filters.${updating}</p></article>`;
  }
  if (hot.status === "ok" || hot.status === "refreshing") {
    return '<article class="kpi"><p class="kpi-value">—</p><p class="kpi-label">Peak FRP in view</p><p class="kpi-note">No fire radiative power in this view.</p></article>';
  }
  const note = hot.slow
    ? "Satellite detections are slow to answer. The map and incidents are already live."
    : "Waiting for the VIIRS aggregate.";
  return `<article class="kpi"><p class="kpi-value">…</p><p class="kpi-label">Peak FRP in view</p><p class="kpi-note">${note}</p></article>`;
}

function kpiRegions(regions) {
  if (!regions.length) {
    return '<article class="kpi kpi-regions"><p class="kpi-label">Top reported regions</p><p class="kpi-value">—</p><p class="kpi-note">No incidents in the current filters.</p></article>';
  }
  const items = regions.map((row) => {
    const size = row.acresKnown ? formatAcresCompact(row.acres) + " acres" : "size not reported";
    return `<li><span>${esc(row.region)}</span><b>${esc(size)} · ${formatInt(row.count)}</b></li>`;
  }).join("");
  return `<article class="kpi kpi-regions"><p class="kpi-label">Top reported regions</p><ol class="region-rank">${items}</ol><p class="kpi-note">Ranked by summed reported acres on filtered incidents. Names are parsed from titles.</p></article>`;
}

function kpiFresh() {
  const hot = state.hotMeta;
  const note = eonetFreshNote();
  if ($("hot").checked && (hot.status === "ok" || hot.status === "refreshing") && hot.newestHours != null) {
    return `<article class="kpi"><p class="kpi-value">${formatInt(hot.newestHours)}<span class="unit"> h</span></p><p class="kpi-label">Newest detection</p><p class="kpi-note">VIIRS hours_old in this view. ${esc(note)}</p></article>`;
  }
  const value = state.mode === "live" ? "Live" : state.mode === "snapshot" ? "Snapshot" : "—";
  return `<article class="kpi"><p class="kpi-value">${value}</p><p class="kpi-label">Data freshness</p><p class="kpi-note">${esc(note)}</p></article>`;
}

function renderLegend() {
  $("legendRamp").innerHTML = FRP_STOPS.map((stop) => `<span style="background:${stop.color}" title="${esc(stop.label)}"></span>`).join("");
}

function selectEvent(id, source) {
  const ev = state.events.find((item) => item.id === id);
  if (!ev) return;
  state.selected = { kind: "event", id: ev.id };
  state.listTab = "events";
  showRing([ev.lat, ev.lon], acresRadius(ev.acres) + 6);
  drawTrack(ev);
  if (source !== "map" || map.getZoom() < FOCUS_ZOOM) focusLatLng([ev.lat, ev.lon], FOCUS_ZOOM);
  else focusLatLng([ev.lat, ev.lon], map.getZoom());
  renderDetail();
  renderList();
  announce("Selected " + (ev.rx ? "prescribed burn" : "wildfire") + " " + ev.title + ".");
  if (source === "map") scrollListTo(ev.id);
  else maybeRevealDetail();
}

function selectHot(hot, source) {
  state.selected = { kind: "hot", id: hot.id, record: hot };
  state.listTab = "hots";
  showRing([hot.lat, hot.lon], frpRadius(hot.frp) + 5);
  clearTrack();
  const floor = map.getZoom() < FOCUS_ZOOM ? FOCUS_ZOOM : map.getZoom();
  focusLatLng([hot.lat, hot.lon], floor);
  renderDetail();
  renderList();
  const frp = hot.frp == null ? "fire radiative power not reported" : formatFrp(hot.frp) + " megawatts";
  announce("Selected VIIRS detection, " + frp + ", confidence " + (hot.confidence || "not reported") + ".");
  if (source === "map") scrollListTo(hot.id);
  else maybeRevealDetail();
}

function scrollListTo(id) {
  const row = $("list").querySelector('[data-id="' + CSS.escape(id) + '"]');
  if (row) row.scrollIntoView({ block: "nearest" });
}

function maybeRevealDetail() {
  if (window.matchMedia("(max-width: 860px)").matches) {
    $("detail").scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }
}

function setSource(source) {
  document.querySelectorAll("#sourceSwitch button").forEach((button) => {
    button.setAttribute("aria-pressed", button.dataset.source === source ? "true" : "false");
  });
  if (source === "eonet") state.listTab = "events";
  if (source === "firms") state.listTab = "hots";
  drawEventMarkers(visibleEvents());
  if (!hotLayerVisible()) hotLayer.clearLayers();
  updateSelectionRing();
  renderList();
  renderKpis();
  loadHot();
}

function clearFilters() {
  $("q").value = "";
  $("type").value = "all";
  $("region").value = "";
  $("size").value = "";
  $("dateFrom").value = "";
  $("confidence").value = "all";
  $("minFrp").value = "0";
  $("sort").value = "newest";
  document.querySelectorAll("#sourceSwitch button").forEach((button) => {
    button.setAttribute("aria-pressed", button.dataset.source === "all" ? "true" : "false");
  });
  state.listTab = "events";
  renderEvents();
  loadHot();
}

function locate() {
  if (!navigator.geolocation) {
    showToast("Location is not available in this browser.");
    return;
  }
  showToast("Asking the browser for your location. It stays on this device.");
  navigator.geolocation.getCurrentPosition((position) => {
    state.me = [position.coords.latitude, position.coords.longitude];
    $("sort").value = "near";
    drawMe();
    renderEvents();
    focusLatLng(state.me, 6);
    showToast("Incidents are sorted by distance from you. The coordinate was not sent to this project.");
  }, () => {
    showToast("Location permission was denied. Nothing was sent.");
  }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 120000 });
}

function setBasemap(name) {
  Object.entries(basemaps).forEach(([key, layer]) => {
    if (key === name) {
      if (!map.hasLayer(layer)) layer.addTo(map);
    } else if (map.hasLayer(layer)) map.removeLayer(layer);
  });
  if (map.hasLayer(labelLayer)) map.removeLayer(labelLayer);
  if (nightLabels && map.hasLayer(nightLabels)) map.removeLayer(nightLabels);
  if (name === "satellite") labelLayer.addTo(map);
  if (name === "night") nightLabels.addTo(map);
  document.querySelectorAll("#basemapSwitch button").forEach((button) => {
    button.setAttribute("aria-pressed", button.dataset.base === name ? "true" : "false");
  });
  tileErrors = 0;
}

function watchTiles(layer) {
  layer.on("tileerror", () => {
    tileErrors += 1;
    if (tileErrors === 8) showToast("Some basemap tiles failed to load. You can switch basemap.");
  });
}

function bind() {
  $("filters").addEventListener("submit", (event) => {
    event.preventDefault();
    renderEvents();
  });
  $("go").addEventListener("click", () => {
    loadEvents();
    loadHot();
  });
  $("near").addEventListener("click", locate);
  $("days").addEventListener("change", loadEvents);
  $("hot").addEventListener("change", loadHot);
  $("hotAge").addEventListener("change", loadHot);
  $("confidence").addEventListener("change", loadHot);
  $("minFrp").addEventListener("change", loadHot);
  $("type").addEventListener("change", renderEvents);
  $("size").addEventListener("change", renderEvents);
  $("sort").addEventListener("change", renderEvents);
  $("dateFrom").addEventListener("change", renderEvents);
  $("q").addEventListener("input", debounce(renderEvents, 120));
  $("region").addEventListener("change", () => {
    renderEvents();
    if ($("region").value) frameIncidents();
  });
  $("clearFilters").addEventListener("click", clearFilters);
  $("frameEvents").addEventListener("click", frameIncidents);
  $("tabEvents").addEventListener("click", () => {
    state.listTab = "events";
    renderList();
  });
  $("tabHots").addEventListener("click", () => {
    state.listTab = "hots";
    renderList();
  });
  document.querySelectorAll("#sourceSwitch button").forEach((button) => {
    button.addEventListener("click", () => setSource(button.dataset.source));
  });
  document.querySelectorAll("#basemapSwitch button").forEach((button) => {
    button.addEventListener("click", () => setBasemap(button.dataset.base));
  });
  $("list").addEventListener("click", (event) => {
    if (event.target.closest("[data-action='clear']")) {
      clearFilters();
      return;
    }
    const button = event.target.closest("button[data-id]");
    if (!button) return;
    if (button.dataset.kind === "hot") {
      const hot = findHot(button.dataset.id);
      if (hot) selectHot(hot, "list");
      return;
    }
    selectEvent(button.dataset.id, "list");
  });
  $("list").addEventListener("mouseover", (event) => {
    const button = event.target.closest("button[data-id]");
    if (!button) return;
    if (button.dataset.kind === "hot") {
      const hot = findHot(button.dataset.id);
      if (hot) showHover([hot.lat, hot.lon], frpRadius(hot.frp) + 4);
      return;
    }
    const marker = eventMarkers.get(button.dataset.id);
    const ev = state.events.find((item) => item.id === button.dataset.id);
    if (marker && ev) showHover(marker.getLatLng(), acresRadius(ev.acres) + 5);
  });
  $("list").addEventListener("mouseout", (event) => {
    const button = event.target.closest("button[data-id]");
    if (!button) return;
    const related = event.relatedTarget && event.relatedTarget.closest
      ? event.relatedTarget.closest("button[data-id]")
      : null;
    if (related === button) return;
    hideHover();
  });
  $("list").addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [...$("list").querySelectorAll("button[data-id]")];
    const index = buttons.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const next = buttons[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) next.focus();
  });
  map.on("moveend", debounce(() => {
    if (state.hotMeta.status === "ok") {
      state.hotMeta = Object.assign({}, state.hotMeta, { status: "refreshing" });
    }
    renderKpis();
    loadHot();
  }, MOVE_DEBOUNCE_MS));
  window.addEventListener("resize", debounce(() => map.invalidateSize(), 150));
}

function init() {
  config = readConfig();
  if (typeof L === "undefined") {
    $("status").textContent = "The map library did not load from vendor/leaflet.js.";
    document.body.dataset.eonet = "error";
    document.body.dataset.hot = "error";
    return;
  }
  L.Icon.Default.mergeOptions({
    iconUrl: "vendor/images/marker-icon.png",
    iconRetinaUrl: "vendor/images/marker-icon-2x.png",
    shadowUrl: "vendor/images/marker-shadow.png",
  });
  map = L.map("map", {
    zoomControl: false,
    minZoom: 2,
    maxZoom: 18,
    worldCopyJump: false,
    maxBounds: L.latLngBounds([-85, -180], [85, 180]),
    maxBoundsViscosity: 0.9,
  }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  L.control.zoom({ position: "topright" }).addTo(map);
  L.control.scale({ position: "bottomright", maxWidth: 120 }).addTo(map);
  map.createPane("hotPane");
  map.getPane("hotPane").style.zIndex = 410;
  map.createPane("eventPane");
  map.getPane("eventPane").style.zIndex = 430;
  map.createPane("labelPane");
  map.getPane("labelPane").style.zIndex = 350;
  map.getPane("labelPane").style.pointerEvents = "none";
  map.createPane("pickPane");
  map.getPane("pickPane").style.zIndex = 470;
  const esriAttribution = "Tiles &copy; Esri &mdash; Esri, HERE, Garmin, FAO, NOAA, USGS, &copy; OpenStreetMap contributors, and the GIS User Community";
  basemaps = {
    night: L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 18,
      maxNativeZoom: 16,
      attribution: esriAttribution,
    }),
    streets: L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }),
    satellite: L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 19,
      attribution: "Tiles &copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community",
    }),
  };
  nightLabels = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
    pane: "labelPane",
    maxZoom: 18,
    maxNativeZoom: 16,
    attribution: esriAttribution,
  });
  labelLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", {
    pane: "labelPane",
    maxZoom: 19,
    attribution: "Labels &copy; Esri",
  });
  Object.values(basemaps).forEach(watchTiles);
  watchTiles(nightLabels);
  watchTiles(labelLayer);
  setBasemap("night");
  hotRenderer = L.canvas({ padding: 0.4 });
  eventRenderer = L.canvas({ padding: 0.4 });
  hotLayer = L.layerGroup().addTo(map);
  eventLayer = L.layerGroup().addTo(map);
  meLayer = L.layerGroup().addTo(map);
  trackLayer = L.layerGroup().addTo(map);
  selectionRing = makeRing(COLORS.selection);
  hoverRing = makeRing(COLORS.hover);
  renderLegend();
  if (window.matchMedia("(max-width: 860px)").matches) $("legend").removeAttribute("open");
  bind();
  requestAnimationFrame(() => {
    map.invalidateSize();
    loadEvents();
    loadHot();
  });
}

init();
