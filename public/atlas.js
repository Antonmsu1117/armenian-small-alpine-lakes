"use strict";

const get = (id) => document.getElementById(id);
const horizons = { surface: "Surface", "mid-water": "Mid-water", bottom: "Near bottom" };
const horizonColors = { surface: "#087a70", "mid-water": "#906014", bottom: "#574796" };
const groupColors = { Lakes: "#087d91", Hydroecology: "#9d511e", Meteorology: "#7550a0", Zooplankton: "#536b29" };
const number = new Intl.NumberFormat("en-GB", { maximumSignificantDigits: 5 });
const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "short", timeZone: "UTC" });
const dateLabel = (date) => dateFormat.format(new Date(date));
const text = (tag, value, className) => {
  const item = document.createElement(tag);
  item.textContent = value;
  if (className) item.className = className;
  return item;
};

async function read(path) {
  const response = await fetch("./" + path);
  if (!response.ok) throw new Error(path + " (" + response.status + ")");
  return response.json();
}

function displayValue(value) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") return number.format(value);
  if (typeof value === "object") {
    if (value.year && value.month && value.day) return [value.day, value.month, value.year].join(".");
    return JSON.stringify(value);
  }
  return String(value);
}

const sections = [...document.querySelectorAll(".view")];
const navigation = [...document.querySelectorAll("nav [data-view]")];
let map;
let pendingCountryFit;

function showView() {
  const hash = window.location.hash.slice(1);
  const selected = sections.find((section) => section.id === hash) || sections[0];
  for (const section of sections) section.hidden = section !== selected;
  for (const link of navigation) {
    if (link.dataset.view === selected.id) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (selected.id === "map-view" && map) requestAnimationFrame(() => {
    map.invalidateSize();
    if (pendingCountryFit) {
      pendingCountryFit();
      pendingCountryFit = null;
    }
  });
}

window.addEventListener("hashchange", showView);
showView();

function groupSites(samples) {
  const sites = new Map();
  for (const sample of samples) {
    const key = sample.lon + "," + sample.lat;
    if (!sites.has(key)) sites.set(key, { key, lon: sample.lon, lat: sample.lat, names: new Set(), samples: [] });
    const site = sites.get(key);
    site.names.add(sample.lake);
    site.samples.push(sample);
  }
  return [...sites.values()].map((site) => ({
    ...site, label: [...site.names].join(" / "),
    samples: site.samples.sort((a, b) => a.date.localeCompare(b.date))
  })).sort((a, b) => a.label.localeCompare(b.label));
}

function fieldList(fields) {
  const list = document.createElement("dl");
  list.className = "popup-data";
  for (const [key, value] of fields) list.append(text("dt", key), text("dd", displayValue(value)));
  return list;
}

function featureCard(records, layer) {
  const card = document.createElement("div");
  const heading = text("h3", layer.title, "popup-title");
  card.append(heading);
  const content = document.createElement("div");
  const render = (index) => {
    const properties = records[index].properties;
    const nameKey = Object.keys(properties).find((key) => /^(lake(?: name)?|name|station)$/i.test(key));
    const name = properties[nameKey];
    heading.textContent = name ? layer.title + " · " + name : layer.title;
    const fields = Object.entries(properties)
      .filter(([, value]) => value !== null && value !== "")
      .map(([key, value]) => [layer.fields[key] || key, value]);
    content.replaceChildren(fieldList(fields));
    if (records[index].attachments?.length) {
      const attachments = text("ul", "", "popup-attachments");
      for (const item of records[index].attachments) {
        const link = text("a", item.title);
        link.href = item.path ? "./" + item.path : item.source;
        link.target = "_blank";
        link.rel = "noopener";
        const entry = document.createElement("li");
        entry.append(link);
        attachments.append(entry);
      }
      content.append(attachments);
    }
  };
  if (records.length > 1) {
    const label = text("label", "Observation record", "popup-filter");
    const filter = document.createElement("select");
    for (const [index, feature] of records.entries()) {
      const key = Object.keys(feature.properties).find((field) => /^(date|data of sampling|year)$/i.test(field));
      const value = feature.properties[key];
      filter.add(new Option(value ? (index + 1) + " · " + displayValue(value) : String(index + 1), index));
    }
    filter.addEventListener("change", () => render(Number(filter.value)));
    label.append(filter);
    card.append(label);
  }
  card.append(content);
  const download = text("a", "Download GeoJSON layer", "button secondary");
  download.href = "./" + layer.path;
  download.download = "";
  card.append(download);
  render(0);
  return card;
}

function buildOverlay(data, layer, color) {
  const spatial = data.features.filter((feature) => feature.geometry);
  const pointGroups = new Map();
  const other = [];
  for (const feature of spatial) {
    if (feature.geometry.type !== "Point") {
      other.push(feature);
      continue;
    }
    const key = feature.geometry.coordinates.slice(0, 2).join(",");
    if (!pointGroups.has(key)) pointGroups.set(key, []);
    pointGroups.get(key).push(feature);
  }
  if (layer.group === "Meteorology" && pointGroups.size === 1) {
    const records = pointGroups.values().next().value;
    const station = records[0];
    records.splice(0, records.length, station, ...data.features.filter((feature) => feature !== station));
  }
  return L.geoJSON([...other, ...Array.from(pointGroups.values(), (records) => records[0])], {
    pane: layer.kind === "polygon" ? "lake-polygons" : "thematic-points",
    style: { color, weight: 2, fillOpacity: .19 },
    pointToLayer: (feature, latlng) => L.circleMarker(latlng, {
      pane: "thematic-points", radius: 6, color: "#fff", weight: 1.5, fillColor: color, fillOpacity: .95
    }),
    onEachFeature: (feature, featureLayer) => {
      featureLayer.bindPopup(() => {
        const records = feature.geometry.type === "Point"
          ? pointGroups.get(feature.geometry.coordinates.slice(0, 2).join(","))
          : [feature];
        return featureCard(records, layer);
      }, { maxWidth: 370 });
    }
  });
}

function setupBasemap(map) {
  const toggle = get("basemap");
  const attribution = '<a href="https://openfreemap.org/">OpenFreeMap</a> · ' +
    '<a href="https://openmaptiles.org/">OpenMapTiles</a> · ' +
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
  let layer;
  let styleRequest;
  const update = async () => {
    if (!toggle.checked) {
      if (layer) map.removeLayer(layer);
      return;
    }
    try {
      if (!L.maplibreGL) throw new Error("The vector map renderer could not load");
      if (!layer) {
        styleRequest ||= fetch("https://tiles.openfreemap.org/styles/liberty").then(async (response) => {
          if (!response.ok) throw new Error("Basemap style request failed (" + response.status + ")");
          const style = await response.json();
          style.layers = style.layers.filter((item) => item["source-layer"] !== "boundary");
          return style;
        });
        const style = await styleRequest;
        layer ||= L.maplibreGL({ style, attributionControl: { customAttribution: attribution } });
      }
      if (toggle.checked && !map.hasLayer(layer)) layer.addTo(map);
    } catch (error) {
      console.error(error);
      styleRequest = null;
      toggle.checked = false;
      message("The basemap is unavailable. Project layers are still available.");
    }
  };
  toggle.addEventListener("change", update);
  void update();
}

function setupMap(config, sites, openChemistry) {
  const [west, south, east, north] = config.extent;
  const country = L.latLngBounds([south, west], [north, east]);
  map = L.map("map", {
    scrollWheelZoom: false, zoomControl: false, zoomSnap: 0.05, zoomDelta: 0.5, minZoom: 2, maxZoom: 19
  }).setView(country.getCenter(), 7);
  const reset = () => map.fitBounds(country, { padding: [16, 16], animate: false });
  if (get("map-view").hidden) pendingCountryFit = reset;
  else reset();
  L.control.zoom({ position: "topright", zoomInTitle: "Zoom in", zoomOutTitle: "Zoom out" }).addTo(map);
  L.control.scale({ imperial: false }).addTo(map);
  map.attributionControl.setPrefix("Leaflet");
  setupBasemap(map);
  get("reset-map").addEventListener("click", reset);
  map.createPane("lake-polygons").style.zIndex = 405;
  map.createPane("samples-pane").style.zIndex = 435;
  map.createPane("thematic-points").style.zIndex = 440;

  const sampleLayer = L.featureGroup();
  for (const site of sites) {
    const marker = L.circleMarker([site.lat, site.lon], {
      pane: "samples-pane", radius: 6, color: "#fff", weight: 2, fillColor: "#006b63", fillOpacity: 1
    });
    const card = document.createElement("div");
    card.append(text("h3", site.label, "popup-title"), fieldList([
      ["Water samples", site.samples.length], ["Latitude", site.lat.toFixed(5)], ["Longitude", site.lon.toFixed(5)]
    ]));
    const button = text("button", "Hydrochemistry", "button");
    button.type = "button";
    button.addEventListener("click", () => openChemistry(site));
    card.append(button);
    marker.bindPopup(card);
    sampleLayer.addLayer(marker);
    site.marker = marker;
    get("lake-options").append(new Option(site.label, site.label));
  }

  const groups = new Map();
  const list = get("layer-list");
  const definition = { id: "samples", title: "Water sampling sites", group: "Lakes", kind: "point", count: sites.length };
  let sampleCheckbox;
  for (const layer of [definition, ...config.layers]) {
    if (!groups.has(layer.group)) {
      const group = document.createElement("details");
      group.open = layer.group === "Lakes";
      group.append(text("summary", layer.group));
      groups.set(layer.group, group);
      list.append(group);
    }
    const color = layer.id === "samples" ? "#006b63" : groupColors[layer.group];
    const checked = ["samples", 84, 53].includes(layer.id);
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = checked;
    const swatch = text("span", "", "swatch " + layer.kind);
    swatch.style.setProperty("--swatch", color);
    swatch.setAttribute("aria-hidden", "true");
    const label = text("label", "", "layer-row");
    const count = text("small", layer.locations || layer.count);
    if (layer.locations && layer.locations !== layer.count) count.title = "Records in the source layer: " + layer.count;
    label.append(checkbox, swatch, text("span", layer.title), count);
    groups.get(layer.group).append(label);
    let overlay = layer.id === "samples" ? sampleLayer : null;
    if (overlay) sampleCheckbox = checkbox;
    let loading;
    const toggle = async () => {
      if (!checkbox.checked) {
        if (overlay) map.removeLayer(overlay);
        return;
      }
      try {
        if (!overlay) {
          loading ||= read(layer.path);
          const data = await loading;
          overlay ||= buildOverlay(data, layer, color);
        }
        if (checkbox.checked) overlay.addTo(map);
      } catch (error) {
        console.error(error);
        checkbox.checked = false;
        loading = null;
        message("Could not load " + layer.title + ". Toggle the layer to retry.");
      }
    };
    checkbox.addEventListener("change", toggle);
    if (checked) void toggle();
  }

  const search = get("lake-search");
  const searchResult = get("search-result");
  const find = () => {
    const query = search.value.trim().toLowerCase();
    if (!query) {
      searchResult.textContent = "";
      return;
    }
    const match = sites.find((site) => site.label.toLowerCase() === query)
      || sites.find((site) => site.label.toLowerCase().includes(query));
    if (!match) {
      searchResult.textContent = "No matching sampling site found.";
      return;
    }
    if (!sampleCheckbox.checked) {
      sampleCheckbox.checked = true;
      sampleCheckbox.dispatchEvent(new Event("change"));
    }
    searchResult.textContent = match.label;
    map.setView([match.lat, match.lon], 12);
    match.marker.openPopup();
  };
  search.addEventListener("change", find);
  search.addEventListener("keydown", (event) => { if (event.key === "Enter") find(); });
}

let messageTimer;
function message(value) {
  const node = get("map-message");
  node.hidden = false;
  node.textContent = value;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { node.hidden = true; }, 9000);
}

function drawChart(rows, metric, label) {
  const chart = get("chart");
  const data = rows.filter((row) => typeof row.values[metric] === "number" && Number.isFinite(row.values[metric]));
  chart.replaceChildren(text("figcaption", label + " by sampling date"));
  if (!data.length) {
    chart.append(text("p", "No numerical values match the selected filters."));
    return;
  }
  const width = 800;
  const height = 300;
  const left = 74;
  const top = 20;
  const right = 750;
  const bottom = 254;
  const times = data.map((row) => Date.parse(row.date));
  const values = data.map((row) => row.values[metric]);
  const minTime = Math.min(...times);
  const maxTime = Math.max(...times);
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const pad = (maxValue - minValue || Math.abs(maxValue) || 1) * .1;
  const low = minValue - pad;
  const high = maxValue + pad;
  const x = (time) => minTime === maxTime ? (left + right) / 2 : left + (time - minTime) / (maxTime - minTime) * (right - left);
  const y = (value) => bottom - (value - low) / (high - low) * (bottom - top);
  const make = (tag, attributes, content) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    if (content) node.textContent = content;
    return node;
  };
  const svg = make("svg", {
    viewBox: [0, 0, width, height].join(" "), class: "chart-svg", role: "img",
    "aria-label": label + ". The values are available in the table below."
  });
  for (let index = 0; index <= 4; index++) {
    const value = low + (high - low) * index / 4;
    svg.append(make("line", { x1: left, x2: right, y1: y(value), y2: y(value), stroke: "#d5e1db" }));
    svg.append(make("text", { x: left - 9, y: y(value) + 5, "text-anchor": "end", fill: "#425b53", "font-size": 15 }, number.format(value)));
  }
  const dates = [...new Set(times)];
  const ticks = dates.length <= 5 ? dates : Array.from({ length: 5 }, (_, index) => dates[Math.round(index * (dates.length - 1) / 4)]);
  let lastLabelX = -Infinity;
  for (const time of ticks) {
    if (x(time) < lastLabelX + 80) continue;
    svg.append(make("text", { x: x(time), y: bottom + 24, "text-anchor": "middle", fill: "#425b53", "font-size": 15 }, dateLabel(time)));
    lastLabelX = x(time);
  }
  for (const row of data) {
    const value = row.values[metric];
    const point = make("circle", {
      cx: x(Date.parse(row.date)), cy: y(value), r: 6, fill: horizonColors[row.horizon], stroke: "#fff", "stroke-width": 1.4
    });
    point.append(make("title", {}, dateLabel(row.date) + " · " + horizons[row.horizon] + " · " + number.format(value)));
    svg.append(point);
  }
  chart.append(svg);
  const legend = text("div", "", "chart-legend");
  for (const horizon of Object.keys(horizons).filter((key) => data.some((row) => row.horizon === key))) {
    const entry = document.createElement("span");
    const dot = document.createElement("i");
    dot.style.background = horizonColors[horizon];
    entry.append(dot, document.createTextNode(horizons[horizon]));
    legend.append(entry);
  }
  chart.append(legend);
}

function setupChemistry(metrics, sites) {
  const siteSelect = get("chem-site");
  const metricSelect = get("chem-metric");
  const horizonSelect = get("chem-horizon");
  for (const site of sites) siteSelect.add(new Option(site.label, site.key));
  for (const [key, label] of Object.entries(metrics)) metricSelect.add(new Option(label, key));
  if (sites.some((site) => site.label === "Tsover")) siteSelect.value = sites.find((site) => site.label === "Tsover").key;
  const render = () => {
    const site = sites.find((item) => item.key === siteSelect.value);
    const metric = metricSelect.value;
    const rows = site.samples.filter((row) => !horizonSelect.value || row.horizon === horizonSelect.value);
    const label = metrics[metric];
    get("value-heading").textContent = label;
    get("sample-caption").textContent = "Measurements matching the filters (" + rows.length + ")";
    const tableRows = rows.map((row) => {
      const tr = document.createElement("tr");
      const values = [row.lake, dateLabel(row.date), horizons[row.horizon], row.values[metric], row.elevation, row.depth];
      tr.append(...values.map((value) => text("td", displayValue(value))));
      return tr;
    });
    get("sample-table").replaceChildren(...tableRows);
    drawChart(rows, metric, label);
  };
  for (const filter of [siteSelect, metricSelect, horizonSelect]) filter.addEventListener("change", render);
  render();
  return (site) => {
    siteSelect.value = site.key;
    horizonSelect.value = "";
    render();
    window.location.hash = "chemistry";
  };
}

async function setupGallery() {
  const images = await read("data/gallery.json");
  const featured = ["Lake photographs", "Bathymetry and diagrams", "Lake images and diagrams"];
  const rank = (group) => featured.includes(group) ? featured.indexOf(group) : featured.length;
  images.sort((a, b) => rank(a.group) - rank(b.group) || a.group.localeCompare(b.group, "en-GB"));
  const filter = get("gallery-filter");
  for (const name of new Set(images.map((image) => image.group))) {
    filter.add(new Option(name, name));
  }
  const dialog = get("image-viewer");
  const grid = get("gallery-grid");
  const render = () => {
    const visible = images.filter((image) => !filter.value || filter.value === image.group);
    grid.replaceChildren(...visible.map((image) => {
      const item = text("button", "", "gallery-item");
      item.type = "button";
      const preview = document.createElement("img");
      preview.alt = "";
      preview.loading = "lazy";
      preview.src = "./" + image.path;
      item.append(preview, text("strong", image.title), text("small", image.group));
      item.addEventListener("click", () => {
        get("full-image").src = preview.src;
        get("full-image").alt = image.title;
        get("image-title").textContent = image.title;
        dialog.showModal();
      });
      return item;
    }));
    if (!visible.length) grid.append(text("p", "There are no images in this category."));
  };
  filter.addEventListener("change", render);
  render();
}

async function start() {
  const results = await Promise.allSettled([
    (async () => {
      const { metrics, samples } = await read("data/samples.json");
      const sites = groupSites(samples);
      const years = samples.map((sample) => Number(sample.date.slice(0, 4)));
      get("site-total").textContent = sites.length;
      get("sample-total").textContent = samples.length;
      get("sample-period").textContent = Math.min(...years) + "–" + Math.max(...years);
      get("summary").hidden = false;
      const openChemistry = setupChemistry(metrics, sites);
      if (!window.L) throw new Error("Leaflet");
      setupMap(await read("data/layers.json"), sites, openChemistry);
    })(),
    setupGallery()
  ]);
  if (results.some((result) => result.status === "rejected")) {
    for (const result of results) if (result.status === "rejected") console.error(result.reason);
    const error = get("app-error");
    error.textContent = "Some data could not be loaded. Reload the page. If running locally, open the geoportal through an HTTP server.";
    error.hidden = false;
  }
}

void start();
