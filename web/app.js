/* Musei: i luoghi della cultura del Ministero della Cultura (MiC) confrontati con OpenStreetMap.
   Plain JS + MapLibre, nessun passaggio di build. */
(function () {
  "use strict";

  const { esc, HOVER, wikiKey, flash } = UI; // interfaccia comune (ui.js)

  const cfg = window.MUSEUM_VIEWER_CONFIG;
  const params = new URLSearchParams(location.search);
  const API = (params.get("api") || cfg.apiUrl).replace(/\/$/, "");

  // Ogni luogo ha più categorie indipendenti:
  //  - abbinamento: come è stata trovata la corrispondenza su OSM (colore del punto);
  //  - tag: se i tag OSM sono coerenti con i dati MiC (anello attorno al punto);
  //  - tipo: museo, area archeologica, monumento...;
  //  - candidati: se c'erano altri oggetti OSM altrettanto plausibili (alone viola).
  // [chiave, colore, etichetta, descrizione]
  const MATCH = [
    ["near", "#16a34a", "Trovato Vicino", "Oggetto OSM con lo stesso nome, o quasi, entro 250 m"],
    ["name", "#0891b2", "Trovato Per Nome", "Stesso nome, ma tra 250 m e 3 km: di solito è la posizione MiC a essere imprecisa"],
    ["probable", "#ca8a04", "Trovato Probabile", "Oggetto dello stesso tipo entro 75 m, senza nome o con un nome simile solo in parte"],
    ["mic_only", "#dc2626", "Solo MiC", "Non trovato su OpenStreetMap: assente, chiuso o con un altro nome"],
    ["osm_only", "#64748b", "Solo OSM", "Museo su OpenStreetMap che non è nell'elenco MiC"],
  ];
  const TAGS = [
    ["ok", "#ffffff", "Tag Coerenti", "Nessuna differenza, o solo valori equivalenti"],
    ["missing", "#f59e0b", "Tag Mancanti Su OSM", "OSM non ha alcune informazioni presenti nell'elenco MiC"],
    ["conflict", "#e11d48", "Tag In Conflitto", "Valori diversi: nome, tipo, orari o contatti"],
    ["none", "#cbd5e1", "Senza Confronto", "Solo MiC o solo OSM: niente da confrontare"],
  ];
  const KINDS = [
    ["museo", "", "Musei", "Musei, gallerie e raccolte"],
    ["archeologia", "", "Aree Archeologiche", "Aree e parchi archeologici"],
    ["monumento", "", "Monumenti E Palazzi", "Ville, palazzi, castelli, monumenti e architetture"],
    ["culto", "", "Chiese", "Chiese ed edifici di culto"],
    ["archivio", "", "Archivi E Biblioteche", "Archivi di Stato e biblioteche statali"],
    ["altro", "", "Altro", "Parchi, giardini e altri luoghi della cultura"],
  ];
  const AMB = [
    ["1", "#7c3aed", "Ambiguo", "Altri oggetti OSM vicini sono candidati altrettanto plausibili"],
    ["0", "#94a3b8", "Univoco", "Un solo candidato plausibile"],
  ];
  const AMB_COLOR = "#7c3aed";
  const COLOR = Object.fromEntries(MATCH.map(([t, c]) => [t, c]));
  const NAME = Object.fromEntries([...MATCH, ...TAGS].map(([t, , n]) => [t, n]));
  const DESC = Object.fromEntries([...MATCH, ...TAGS].map(([t, , , d]) => [t, d]));
  const TAG_COLOR = Object.fromEntries(TAGS.map(([t, c]) => [t, c]));
  const OSM_TYPE = { n: "node", w: "way", r: "relation" };
  const NUM = new Intl.NumberFormat("it-IT");
  const PCT = new Intl.NumberFormat("it-IT", { style: "percent", maximumFractionDigits: 1 });
  const DATE_FMT = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Rome" });
  const DAY_FMT = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Rome" });

  // Filtri: chiavi "m:<abbinamento>", "t:<tag>", "k:<tipo>", "a:<0|1>". Un luogo è visibile
  // se tutte le sue categorie sono attive.
  const ALL_KEYS = [...MATCH.map(([t]) => "m:" + t), ...TAGS.map(([t]) => "t:" + t), ...KINDS.map(([t]) => "k:" + t), ...AMB.map(([t]) => "a:" + t)];
  const saved = JSON.parse(localStorage.getItem("mv-filters") || "null");
  const enabled = new Set((saved || ALL_KEYS).filter((k) => ALL_KEYS.includes(k)));
  const passes = (m, t, a, k) => enabled.has("k:" + k) && enabled.has("m:" + m) && enabled.has("t:" + (t || "none")) && enabled.has("a:" + (a ? 1 : 0));

  // Chiave dei conteggi degli aggregati: "abbinamento|tag|ambiguo|tipo".
  function parseCombo(key) {
    const [m, t, a, k] = key.split("|");
    return [m, t || null, a === "1", k];
  }

  // ---------------------------------------------------------------- legenda
  // Clic sul nome: mostra/nasconde la categoria (simbolo sbiadito se nascosta).
  // Al passaggio del mouse: descrizione e totale in Italia.
  const legendEl = document.getElementById("legend-items");
  const legendItems = {};
  function legendGroup(title, prefix, items, swatch) {
    const h = document.createElement("div");
    h.className = "lg-title";
    h.textContent = title;
    legendEl.appendChild(h);
    for (const [t, color, name, desc] of items) {
      const key = prefix + t;
      const btn = document.createElement("button");
      btn.className = "lg-item";
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(enabled.has(key)));
      btn.innerHTML = `${swatch(t, color)}<span class="name">${name}</span><span class="lg-n"></span><span class="tip">${desc}</span>`;
      btn.addEventListener("click", () => {
        enabled.has(key) ? enabled.delete(key) : enabled.add(key);
        btn.setAttribute("aria-pressed", String(enabled.has(key)));
        localStorage.setItem("mv-filters", JSON.stringify([...enabled]));
        render(); // i filtri lavorano sui dati già scaricati: nessuna nuova richiesta
      });
      legendItems[key] = btn;
      legendEl.appendChild(btn);
    }
  }
  // I totali in Italia sono accanto a ogni voce.
  const filtersActive = () => !ALL_KEYS.every((k) => enabled.has(k));
  function showAll() {
    ALL_KEYS.forEach((k) => enabled.add(k));
    Object.values(legendItems).forEach((b) => b.setAttribute("aria-pressed", "true"));
    localStorage.removeItem("mv-filters");
    updateFilteredBadge();
    render();
  }
  const updateFilteredBadge = () => UI.setFiltered(filtersActive(), showAll);
  legendEl.addEventListener("click", () => setTimeout(updateFilteredBadge));

  updateFilteredBadge();

  legendGroup("Tipo", "k:", KINDS, () => '<span class="swatch kind"></span>');
  legendGroup("Abbinamento", "m:", MATCH, (t, c) => `<span class="swatch" style="background:${c}"></span>`);
  legendGroup("Tag", "t:", TAGS, (t, c) =>
    `<span class="swatch ring${t === "none" ? " none" : ""}" style="border-color:${t === "ok" ? "#4ade80" : c}"></span>`);
  legendGroup("Candidati", "a:", AMB, (t, c) => `<span class="swatch ${t === "1" ? "halo" : "plain"}"></span>`);

  document.getElementById("dump").href = `${API}/v1/dumps/latest.osm.pbf`;

  // ---------------------------------------------------------------- mappa
  const map = UI.createMap(cfg);

  const empty = { type: "FeatureCollection", features: [] };
  const colorExpr = ["match", ["get", "match_type"], ...MATCH.flatMap(([t, c]) => [t, c]), "#000"];
  const linkColor = ["case", ["get", "alt"], AMB_COLOR, colorExpr];

  // Punta di freccia: triangolo pieno, disegnato in alta risoluzione per ogni colore
  // (niente SDF, così i bordi restano nitidi). Misure in px CSS a icon-size 1 (zoom 20).
  const ARROW = { len: 14, wide: 11, ratio: 4 };
  const ARROW_MIN_PX = 32; // sotto questa lunghezza della linea la punta si nasconde
  function arrowImage(color) {
    const r = ARROW.ratio, w = ARROW.len * r, h = ARROW.wide * r, c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(w, h / 2);
    g.lineTo(0, 0);
    g.lineTo(0, h);
    g.closePath();
    g.fill();
    return g.getImageData(0, 0, w, h);
  }

  // Disegnate quando servono, anche dopo un cambio della mappa di base.
  const ARROWS = Object.fromEntries([...MATCH, ["alt", AMB_COLOR]].map(([t, color]) => ["arrow-" + t, color]));
  map.on("styleimagemissing", ({ id }) => {
    if (ARROWS[id] && !map.hasImage(id)) map.addImage(id, arrowImage(ARROWS[id]), { pixelRatio: ARROW.ratio });
  });

  map.on("load", () => {
    for (const id of ["stations", "links", "arrows", "osmpos"]) map.addSource(id, { type: "geojson", data: empty });

    // Linea continua MiC → OSM con la punta di freccia sull'oggetto OSM.
    map.addLayer({ id: "links", type: "line", source: "links",
      layout: { "line-cap": "round" },
      paint: { "line-color": linkColor, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1.5, 16, 2.5, 20, 3.5] } });
    // Tutto è calcolato dal motore della mappa a ogni fotogramma, così punta, linea e
    // nodo restano allineati anche durante lo zoom. La punta tocca il bordo del nodo OSM
    // e si nasconde quando la linea è troppo corta per contenerla.
    const zooms = [13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
    map.addLayer({ id: "arrows", type: "symbol", source: "arrows", minzoom: 13,
      layout: { "icon-image": ["case", ["get", "alt"], "arrow-alt", ["concat", "arrow-", ["get", "match_type"]]],
                "icon-anchor": "right", "icon-rotate": ["get", "rot"],
                "icon-rotation-alignment": "map", "icon-pitch-alignment": "map",
                "icon-allow-overlap": true, "icon-ignore-placement": true,
                "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.6, 16, 0.8, 20, 1],
                // distanza punta-centro = raggio + bordo del nodo OSM, in unità dell'icona
                "icon-offset": ["interpolate", ["linear"], ["zoom"], 13, ["literal", [-12, 0]], 16, ["literal", [-10.6, 0]], 20, ["literal", [-8.5, 0]]] },
      paint: { "icon-opacity": ["step", ["zoom"], 0,
        ...zooms.flatMap((z) => [z, ["case", [">=", ["get", "l0"], ARROW_MIN_PX / 2 ** z], 1, 0]])] } });
    // Nodo OSM di arrivo: cerchio bianco bordato del colore dell'abbinamento.
    map.addLayer({ id: "osmpos", type: "circle", source: "osmpos",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 3.5, 16, 6],
               "circle-color": "#fff", "circle-stroke-width": 2.5, "circle-stroke-color": linkColor } });
    // Alone viola per i luoghi ambigui.
    map.addLayer({ id: "halo", type: "circle", source: "stations", filter: ["==", ["get", "ambiguous"], true],
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 9, 13, 12, 17, 16],
               "circle-color": "rgba(124,58,237,0.12)", "circle-stroke-width": 2, "circle-stroke-color": AMB_COLOR } });
    // Luogo (posizione MiC, o OSM per "Solo OSM"): colore = abbinamento, anello = stato dei tag.
    map.addLayer({ id: "stations", type: "circle", source: "stations",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 5, 13, 7, 17, 10],
        "circle-color": colorExpr,
        "circle-stroke-width": ["match", ["get", "tag_status"], ["missing", "conflict"], 3, 1.5],
        "circle-stroke-color": ["match", ["get", "tag_status"], "missing", TAG_COLOR.missing, "conflict", TAG_COLOR.conflict, "#fff"],
      } });

    for (const layer of ["stations", "osmpos"]) {
      map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
    }
    // Il nodo OSM apre gli stessi dettagli del luogo MiC collegato.
    map.on("click", (e) => {
      const f = map.queryRenderedFeatures(e.point, { layers: ["stations", "osmpos"] })[0];
      if (f) openPopup(f.properties.id, UI.pointOf(f));
    });
    map.on("moveend", update);
    update();
  });

  // ---------------------------------------------------------------- dati per tile
  // La vista è divisa in tile (schema web mercator). Ogni tile viene scaricata
  // una sola volta e tenuta in cache: spostando la mappa si scaricano solo le
  // aree mancanti. Se una tile a zoom più basso contiene già tutti i punti
  // (non aggregati), viene riusata per gli zoom più alti senza nuove richieste.
  const MIN_TZ = 3, MAX_TZ = 14;
  const POINTS_FROM_TZ = 12; // sotto questo zoom si mostrano sempre aggregati
  const TILE_LIMIT = 1500;   // anche da vicino, oltre questa soglia l'API aggrega
  const GRID = 4;            // celle di aggregazione per lato di tile
  const CACHE_MAX = 600;
  const cache = new Map();  // "z/x/y" -> {clustered, features}
  const pending = new Set();
  let generation = null;

  const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
  const lat2y = (lat, z) => {
    const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
  };
  const x2lon = (x, z) => (x / 2 ** z) * 360 - 180;
  const y2lat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
  const tileBbox = (z, x, y) => [x2lon(x, z), y2lat(y + 1, z), x2lon(x + 1, z), y2lat(y, z)];

  function visibleTiles() {
    const z = Math.max(MIN_TZ, Math.min(MAX_TZ, Math.floor(map.getZoom())));
    const b = map.getBounds();
    const x0 = lon2x(Math.max(-180, b.getWest()), z), x1 = lon2x(Math.min(179.999, b.getEast()), z);
    const y0 = lat2y(b.getNorth(), z), y1 = lat2y(b.getSouth(), z);
    const tiles = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push([z, x, y]);
    return tiles;
  }

  // Tile in cache per questa posizione: la tile stessa o un antenato con tutti i punti.
  function cached(z, x, y) {
    const own = cache.get(`${z}/${x}/${y}`);
    if (own) return own;
    for (let dz = 1; z - dz >= MIN_TZ; dz++) {
      const anc = cache.get(`${z - dz}/${x >> dz}/${y >> dz}`);
      if (anc && !anc.clustered) return anc;
    }
    return null;
  }

  function remember(key, value) {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  }

  async function fetchTile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (pending.has(key)) return;
    pending.add(key);
    try {
      const q = new URLSearchParams({ bbox: tileBbox(z, x, y).map((v) => v.toFixed(6)).join(","),
                                      limit: String(z >= POINTS_FROM_TZ ? TILE_LIMIT : 1), grid: String(GRID) });
      const res = await fetch(`${API}/v1/places?${q}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const fc = await res.json();
      if (generation !== null && fc.generation !== generation) cache.clear(); // nuovi dati sul server
      generation = fc.generation;
      remember(key, { clustered: !!fc.clustered, features: fc.features });
    } catch (err) {
      console.error(key, err);
    } finally {
      pending.delete(key);
    }
  }

  let loads = 0;
  async function update() {
    const tiles = visibleTiles();
    const missing = tiles.filter(([z, x, y]) => !cached(z, x, y));
    render();
    if (!missing.length) return;
    const loading = document.getElementById("loading");
    loading.hidden = false;
    loads++;
    // Al massimo 6 richieste in parallelo.
    const queue = missing.slice();
    await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
      while (queue.length) {
        await fetchTile(...queue.shift());
        render();
      }
    }));
    if (--loads === 0) loading.hidden = true;
  }

  // ---------------------------------------------------------------- disegno
  const markers = new Map(); // chiave aggregato -> marker HTML
  let hoverPopup = null;

  // Direzione (gradi da nord, in senso orario) da a verso b, in proiezione mercatore.
  function bearing(a, b) {
    const pa = maplibregl.MercatorCoordinate.fromLngLat(a), pb = maplibregl.MercatorCoordinate.fromLngLat(b);
    return (Math.atan2(pb.x - pa.x, -(pb.y - pa.y)) * 180) / Math.PI;
  }

  function addLink(out, id, mtype, from, to, alt) {
    const props = { id, match_type: mtype, alt };
    out.links.push({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: [from, to] } });
    out.osmpos.push(UI.withPoint({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: to } }));
    // l0: lunghezza della linea in pixel a zoom 0 (mondo di 512 px), per nascondere la punta se non ci sta.
    const pa = maplibregl.MercatorCoordinate.fromLngLat(from), pb = maplibregl.MercatorCoordinate.fromLngLat(to);
    const l0 = Math.hypot(pb.x - pa.x, pb.y - pa.y) * 512;
    out.arrows.push({ type: "Feature", properties: { ...props, rot: bearing(from, to) - 90, l0 },
      geometry: { type: "Point", coordinates: to } });
  }

  function render() {
    if (!map.getSource("stations")) return;
    const seen = new Set();
    const points = [], out = { links: [], arrows: [], osmpos: [] };
    const clusters = [];
    const used = new Set();
    for (const [z, x, y] of visibleTiles()) {
      const t = cached(z, x, y);
      if (!t || used.has(t)) continue;
      used.add(t);
      if (t.clustered) {
        t.features.forEach((f, i) => clusters.push([`${z}/${x}/${y}/${i}`, f]));
        continue;
      }
      for (const f of t.features) {
        const p = f.properties;
        if (seen.has(p.id) || !passes(p.match_type, p.tag_status, p.ambiguous, p.kind)) continue;
        seen.add(p.id);
        points.push(UI.withPoint(f));
        if (!p.mic) continue;
        const from = [p.mic.lon, p.mic.lat];
        if (p.osm) addLink(out, p.id, p.match_type, from, [p.osm.lon, p.osm.lat], false);
        // Luogo ambiguo: una freccia verso ogni altro candidato OSM.
        if (p.ambiguous) for (const c of p.candidates || []) addLink(out, p.id, p.match_type, from, [c.lon, c.lat], true);
      }
    }
    map.getSource("stations").setData({ type: "FeatureCollection", features: points });
    for (const k of ["links", "arrows", "osmpos"]) map.getSource(k).setData({ type: "FeatureCollection", features: out[k] });
    renderClusters(clusters);
  }

  const MIN_SPACING = 110; // distanza minima in px tra i centri di due aggregati
  const pieRadius = (total) => Math.round(21 + 7 * Math.log10(total + 1));

  // Unisce gli aggregati che sullo schermo si sovrapporrebbero, così la mappa
  // resta leggibile a qualsiasi zoom (anche tra tile diverse).
  function mergeOnScreen(clusters) {
    const items = [];
    for (const [, f] of clusters) {
      const counts = {}, tags = {};
      let total = 0, amb = 0;
      for (const [key, n] of Object.entries(f.properties.counts)) {
        const [m, t, a, k] = parseCombo(key);
        if (!n || !passes(m, t, a, k)) continue;
        counts[m] = (counts[m] || 0) + n;
        tags[t || "none"] = (tags[t || "none"] || 0) + n;
        if (a) amb += n;
        total += n;
      }
      if (!total) continue;
      const [lon, lat] = f.geometry.coordinates;
      const pt = map.project([lon, lat]);
      items.push({ lon, lat, x: pt.x, y: pt.y, counts, tags, amb, total });
    }
    items.sort((a, b) => b.total - a.total);
    const kept = [];
    for (const it of items) {
      const host = kept.find((k) => Math.hypot(k.x - it.x, k.y - it.y) <
        Math.max(MIN_SPACING, pieRadius(k.total) + pieRadius(it.total) + 12));
      if (!host) { kept.push(it); continue; }
      const w = host.total + it.total;
      host.lon = (host.lon * host.total + it.lon * it.total) / w;
      host.lat = (host.lat * host.total + it.lat * it.total) / w;
      host.x = (host.x * host.total + it.x * it.total) / w;
      host.y = (host.y * host.total + it.y * it.total) / w;
      for (const [t, n] of Object.entries(it.counts)) host.counts[t] = (host.counts[t] || 0) + n;
      for (const [t, n] of Object.entries(it.tags)) host.tags[t] = (host.tags[t] || 0) + n;
      host.amb += it.amb;
      host.total = w;
    }
    return kept;
  }

  function renderClusters(clusters) {
    const keep = new Set();
    for (const c of mergeOnScreen(clusters)) {
      const counts = MATCH.map(([t]) => [t, c.counts[t] || 0]).filter(([, n]) => n > 0);
      const total = c.total, center = [c.lon, c.lat];
      const sig = `${c.lon.toFixed(5)},${c.lat.toFixed(5)}|${counts.map(([t, n]) => t + n).join(",")}|` +
        `${Object.entries(c.tags).map(([t, n]) => t + n).join(",")}|${c.amb}`;
      keep.add(sig);
      if (markers.has(sig)) continue;
      const el = pieElement(counts, c.tags, c.amb, total);
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        hoverPopup?.remove();
        map.easeTo({ center, zoom: Math.min(map.getZoom() + 2, 16) });
      });
      el.addEventListener("pointerenter", (e) => {
        if (e.pointerType !== "mouse" || !HOVER.matches) return; // al tocco: solo ingrandimento
        hoverPopup?.remove();
        hoverPopup = new maplibregl.Popup({ closeButton: false, offset: el.offsetWidth / 2 + 4, className: "pie-popup" })
          .setLngLat(center).setHTML(pieDetails(counts, c.tags, c.amb, total)).addTo(map);
      });
      el.addEventListener("pointerleave", () => { hoverPopup?.remove(); hoverPopup = null; });
      markers.set(sig, new maplibregl.Marker({ element: el }).setLngLat(center).addTo(map));
    }
    for (const [sig, m] of markers) {
      if (!keep.has(sig)) { m.remove(); markers.delete(sig); }
    }
  }

  // Grafico ad anelli concentrici con il totale al centro:
  //  esterno = abbinamento, centrale = stato dei tag, interno = luoghi ambigui.
  const PIE_TAG_COLOR = { ok: "#4ade80", missing: TAG_COLOR.missing, conflict: TAG_COLOR.conflict, none: "var(--line)" };
  function ring(r, outer, inner, parts, total) {
    let angle = -Math.PI / 2, out = "";
    const p = (rad, a) => `${(r + rad * Math.cos(a)).toFixed(2)} ${(r + rad * Math.sin(a)).toFixed(2)}`;
    for (const [color, n] of parts) {
      const frac = n / total;
      if (frac <= 0) continue;
      if (frac >= 0.9999) {
        out += `<circle cx="${r}" cy="${r}" r="${(outer + inner) / 2}" fill="none" stroke="${color}" stroke-width="${outer - inner}"/>`;
        break;
      }
      const a1 = angle + frac * 2 * Math.PI, large = frac > 0.5 ? 1 : 0;
      out += `<path d="M ${p(outer, angle)} A ${outer} ${outer} 0 ${large} 1 ${p(outer, a1)} L ${p(inner, a1)} A ${inner} ${inner} 0 ${large} 0 ${p(inner, angle)} Z" fill="${color}"/>`;
      angle = a1;
    }
    return out;
  }

  function pieElement(counts, tags, amb, total) {
    const r = pieRadius(total); // raggio in px
    const r1 = r * 0.74, r2 = r * 0.56, r3 = r * 0.47; // limiti degli anelli
    const tagParts = TAGS.map(([t]) => [PIE_TAG_COLOR[t], tags[t] || 0]);
    const paths = ring(r, r, r1 + 1, counts.map(([t, n]) => [COLOR[t], n]), total)
      + ring(r, r1, r2 + 1, tagParts, total)
      + `<circle cx="${r}" cy="${r}" r="${(r2 + r3) / 2}" class="track" stroke-width="${r2 - r3}"/>`
      + ring(r, r2, r3, [[AMB_COLOR, amb]], total);
    const size = r * 2;
    const el = document.createElement("div");
    el.className = "pie";
    el.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${r}" cy="${r}" r="${r}" class="bg"/>${paths}
      <text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" font-size="${Math.max(10, Math.round(r3 * 0.68))}">${NUM.format(total)}</text></svg>`;
    return el;
  }

  function pieDetails(counts, tags, amb, total) {
    const row = (sw, name, n) => `<tr><td>${sw}${name}</td><td class="n">${PCT.format(n / total)}</td><td class="n">${NUM.format(n)}</td></tr>`;
    const m = counts.slice().sort((a, b) => b[1] - a[1])
      .map(([t, n]) => row(`<span class="sw" style="background:${COLOR[t]}"></span>`, NAME[t], n)).join("");
    const t = TAGS.filter(([k]) => tags[k])
      .map(([k]) => row(`<span class="sw ring" style="border-color:${PIE_TAG_COLOR[k]}"></span>`, NAME[k], tags[k])).join("");
    const a = amb ? row(`<span class="sw halo"></span>`, "Ambiguo", amb) : "";
    return `<div class="pie-details"><b>${NUM.format(total)} luoghi</b><table>${m}
      ${t || a ? `<tr class="sep"><td colspan="3"></td></tr>${t}${a}` : ""}</table>
      <div class="hint">Clic per ingrandire</div></div>`;
  }

  // ---------------------------------------------------------------- dettagli di un luogo
  const CHANGESET = { comment: "Musei e luoghi della cultura: verifica dei dati", hashtags: "#MuseiOSM" };
  const idHash = (extra) => new URLSearchParams({ ...extra, ...CHANGESET }).toString().replace(/\+/g, "%20");

  // ---------------------------------------------------------------- confronto tag
  // Lo stato di ogni tag arriva dal server (stesse regole usate per le categorie):
  // in conflitto, mancante su OSM, equivalente, uguale.
  const STATES = {
    conflict: { icon: "≠", label: "In conflitto", order: 0 },
    missing: { icon: "+", label: "Manca su OSM", order: 1 },
    equiv: { icon: "≈", label: "Equivalente", order: 2 },
    same: { icon: "✓", label: "Uguale", order: 3 },
    old: { icon: "?", label: "Da verificare: la scheda MiC non è aggiornata da oltre 3 anni", order: 4 },
    info: { icon: "·", label: "Non confrontabile", order: 5 },
    mic: { icon: "·", label: "Solo nei dati MiC", order: 6 },
    osm: { icon: "·", label: "Solo su OSM", order: 7 },
  };

  function diffTable(ptags, otags, serverDiff, hasOsm) {
    const keys = [...new Set([...Object.keys(ptags), ...Object.keys(otags)])];
    if (!keys.length) return "";
    const rows = keys.map((k) => {
      const d = serverDiff[k], pv = ptags[k], ov = otags[k] ?? d?.[1]; // d[1]: valore in contact:*, url...
      let st;
      if (!hasOsm) st = "mic";
      else if (d) st = d[2]; // [mic, osm, stato]
      else if (pv == null) st = "osm";
      else if (ov == null) st = "mic";
      else st = String(pv).trim() === String(ov).trim() ? "same" : "equiv";
      return { k, st: STATES[st] ? st : "conflict", pv, ov };
    }).sort((a, b) => STATES[a.st].order - STATES[b.st].order || a.k.localeCompare(b.k));
    const counts = {};
    rows.forEach((r) => (counts[r.st] = (counts[r.st] || 0) + 1));
    const summary = hasOsm ? ["conflict", "missing", "equiv", "same", "old"].filter((s) => counts[s])
      .map((s) => `<span class="chip ${s}">${STATES[s].icon} ${counts[s]} ${STATES[s].label.split(":")[0]}</span>`).join("") : "";
    const none = '<span class="none">—</span>';
    const body = rows.map((r) => `<tr class="${r.st}" title="${STATES[r.st].label}">
        <td class="st">${STATES[r.st].icon}</td><th>${wikiKey(r.k, r.ov ?? r.pv)}</th>
        <td>${r.pv == null ? none : esc(r.pv)}</td>
        ${hasOsm ? `<td>${r.ov == null ? none : esc(r.ov)}</td>` : ""}</tr>`).join("");
    return `${summary ? `<div class="chips">${summary}</div>` : ""}
      <table class="diff-table"><tr><th></th><th>Tag</th><th>MiC</th>${hasOsm ? "<th>OSM</th>" : ""}</tr>${body}</table>`;
  }

  function badges(d) {
    const out = [`<span class="badge" style="background:${COLOR[d.match_type]}" title="${esc(DESC[d.match_type])}">${esc(NAME[d.match_type])}</span>`];
    if (d.tag_status) {
      const c = d.tag_status === "ok" ? "#16a34a" : TAG_COLOR[d.tag_status];
      out.push(`<span class="badge" style="background:${c}" title="${esc(DESC[d.tag_status])}">${esc(NAME[d.tag_status])}</span>`);
    }
    if (d.ambiguous) out.push(`<span class="badge" style="background:${AMB_COLOR}" title="${esc(AMB[0][3])}">Ambiguo</span>`);
    return out.join(" ");
  }

  async function openPopup(id, lngLat) {
    const popup = UI.openDetails(lngLat);
    let data;
    try {
      const res = await fetch(`${API}/v1/places/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = (await res.json()).properties;
    } catch (err) {
      popup.setHTML(`Impossibile caricare i dettagli: ${esc(err.message)}`);
      return;
    }
    const mic = data.mic, osm = data.osm, all = mic?.tags || {}, otags = osm?.tags || {};
    // Solo i tag OSM: le chiavi interne (@...) sono mostrate a parte.
    const ptags = Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith("@") && !k.startsWith("addr:")));
    const { lat, lon } = mic || osm;
    const links = [], editors = [];
    if (osm) {
      const t = OSM_TYPE[osm.type];
      links.push(`<a href="${osm.url}" target="_blank" rel="noopener">OSM ${t}/${osm.id}</a>`);
      editors.push(UI.editButtons(t, osm.id, [osm.lon, osm.lat], CHANGESET));
    } else {
      editors.push(`<div class="editors"><a class="ed" href="${esc(`https://www.openstreetmap.org/edit?editor=id#${idHash({ map: `19/${lat}/${lon}` })}`)}" target="_blank" rel="noopener">Apri la zona in iD</a></div>`);
    }
    const cands = (data.candidates || []).map((c) =>
      `<li><a href="https://www.openstreetmap.org/${OSM_TYPE[c.osm_type]}/${c.osm_id}" target="_blank" rel="noopener">${esc(c.name || `${OSM_TYPE[c.osm_type]}/${c.osm_id}`)}</a>
       · ${NUM.format(Math.round(c.distance_m))} m${c.taken ? " · già abbinato a un altro luogo" : ""}</li>`).join("");
    const candTitle = data.ambiguous ? "Altri candidati OSM altrettanto plausibili" : "Oggetti OSM simili nei dintorni";
    const where = [all["@indirizzo"], [all["addr:postcode"], all["addr:city"], all["@provincia"] && all["@provincia"] !== all["addr:city"] && `(${all["@provincia"]})`].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const edited = all["@modificato"];
    popup.setHTML(`<div class="popup">
      <h3>${esc(all.name || otags.name || "Museo senza nome")}<span class="h-sub">${esc(all["@tipo"] || "Museo su OpenStreetMap")}</span></h3>
      ${where ? `<div class="addr">${esc(where)}</div>` : ""}
      <div class="badges">${badges(data)}</div>
      <div>${DESC[data.match_type]}${data.distance_m != null ? ` · <b>${NUM.format(Math.round(data.distance_m))} m</b> di distanza` : ""}</div>
      ${mic?.approx ? '<div class="note">La posizione MiC è solo approssimata: è la stessa per più luoghi.</div>' : ""}
      ${links.length ? `<div class="links">${links.join("")}</div>` : ""}
      ${editors.join("")}
      ${diffTable(ptags, otags, data.diff || {}, !!osm)}
      ${all["@orari"] ? `<div class="muted small-note">Orari MiC: ${esc(all["@orari"])}</div>` : ""}
      ${cands ? `<div class="cands"><b>${candTitle}</b><ul>${cands}</ul></div>` : ""}
      ${all["@descrizione"] ? `<details class="cmp"><summary>Descrizione del MiC</summary><p>${esc(all["@descrizione"])}</p></details>` : ""}
      ${mic ? `<div class="muted small-note">Scheda DBUnico ${esc(mic.ref)}${edited ? `, modificata il ${DAY_FMT.format(new Date(edited + "T12:00:00Z"))}` : ""} · MiC, <a href="https://creativecommons.org/licenses/by/4.0/deed.it" target="_blank" rel="noopener">CC BY 4.0</a>. Non copiare questi valori in OSM: verificali sul posto o sul sito del museo.</div>` : ""}
    </div>`);
  }

  // ---------------------------------------------------------------- stato e totali
  const fmtDate = (s) => (s ? DATE_FMT.format(new Date(s)) : "sconosciuto");
  async function loadStatus() {
    try {
      const s = await (await fetch(`${API}/v1/status`)).json();
      const lagMin = s.osm?.data_timestamp ? (Date.now() - new Date(s.osm.data_timestamp)) / 60000 : Infinity;
      const errors = Object.keys(s.errors || {});
      let state, text;
      if (errors.length) { state = "bad"; text = "Problema di aggiornamento: " + errors.join(", "); }
      else if (s.osm?.feed_status && s.osm.feed_status !== "ready") { state = "updating"; text = "Importazione dei dati OSM in corso"; }
      else if (!s.conflation || (s.pending_rebuild && lagMin > 30)) { state = "updating"; text = "Aggiornamento dei dati OSM in corso"; }
      else { state = "ok"; text = "Dati aggiornati"; }
      UI.setStatus(state, text, `<div>Elenco MiC del: ${s.mic?.published_at ? DAY_FMT.format(new Date(s.mic.published_at)) : "non caricato"}${s.mic?.places ? ` · ${NUM.format(s.mic.places)} luoghi, ${NUM.format(s.mic.no_position || 0)} senza posizione (non sono sulla mappa)` : ""}</div>
        <div>Dati OSM aggiornati al: ${fmtDate(s.osm?.data_timestamp)}</div>
        <div>Confronto aggiornato ai dati OSM del: ${fmtDate(s.current_as_of || s.conflation?.built_at)}</div>
        <div>Ultimo ricalcolo: ${fmtDate(s.conflation?.built_at)}</div>
        ${s.warnings?.length ? `<div>${esc(s.warnings.map((w) => w.message).join("; "))}</div>` : ""}`);
    } catch (err) {
      UI.setStatus("bad", "API non raggiungibile", `<div>${esc(API)}</div>`);
    }
  }

  async function loadStats() {
    try {
      const s = await (await fetch(`${API}/v1/stats`)).json();
      const set = (key, n) => {
        if (legendItems[key]) legendItems[key].querySelector(".lg-n").textContent = NUM.format(n || 0);
      };
      const total = Object.values(s.counts || {}).reduce((a, b) => a + b, 0);
      for (const [t] of MATCH) set("m:" + t, s.counts[t]);
      for (const [t] of KINDS) set("k:" + t, s.kind_counts?.[t]);
      if (s.tag_counts) {
        const tc = s.tag_counts;
        for (const [t] of TAGS) set("t:" + t, t === "none" ? (s.counts.mic_only || 0) + (s.counts.osm_only || 0) : tc[t]);
        set("a:1", s.ambiguous);
        set("a:0", total - (s.ambiguous || 0));
      }
    } catch (err) { /* i totali sono facoltativi */ }
  }

  loadStatus();
  loadStats();
  setInterval(() => { loadStatus(); loadStats(); }, 5 * 60 * 1000);
})();
