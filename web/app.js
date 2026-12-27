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
  //  - tipo: museo, area archeologica, monumento... (icona nella legenda);
  //  - candidati: se c'erano altri oggetti OSM altrettanto plausibili (alone viola).
  // [chiave, colore, etichetta, descrizione]
  const MATCH = [
    ["near", "#16a34a", "Trovato Vicino", "Oggetto OSM con lo stesso nome, o quasi, entro 250 m"],
    ["name", "#1a4fa3", "Trovato Per Nome", "Stesso nome, ma tra 250 m e 3 km: di solito è la posizione MiC a essere imprecisa"],
    ["probable", "#0891b2", "Trovato Probabile", "Oggetto dello stesso tipo entro 75 m, senza nome o con un nome simile solo in parte"],
    ["mic_only", "#dc2626", "Solo MiC", "Non trovato su OpenStreetMap: assente, chiuso o con un altro nome"],
    ["osm_only", "#64748b", "Solo OSM", "Museo su OpenStreetMap che non è nell'elenco MiC"],
  ];
  const TAGS = [
    ["ok", "#4ade80", "Tag Coerenti", "Nessuna differenza, o solo valori equivalenti"],
    ["missing", "#f59e0b", "Tag Mancanti Su OSM", "OSM non ha alcune informazioni presenti nell'elenco MiC"],
    ["conflict", "#e11d48", "Tag In Conflitto", "Valori diversi: nome, tipo, orari o contatti"],
    ["none", "#cbd5e1", "Senza Confronto", "Solo MiC o solo OSM: niente da confrontare"],
  ];
  const KINDS = [ // il secondo campo è l'icona: il tipo non ha un colore sulla mappa
    ["museo", '<path d="M3 9.500 12 4l9 5.500zM4 20.500h16M6 10v7.500M10 10v7.500M14 10v7.500M18 10v7.500"/>', "Musei", "Musei, gallerie e raccolte"],
    ["archeologia", '<path d="M9 3h6M10 3v3.500C7 8 5.500 10.500 5.500 13c0 3.500 2.500 6 4.500 8h4c2-2 4.500-4.500 4.500-8 0-2.500-1.500-5-4.500-6.500V3M5.800 12h12.400"/>', "Aree Archeologiche", "Aree e parchi archeologici"],
    ["monumento", '<path d="M5 21V4h3v3h2.500V4h3v3H16V4h3v17zM10 21v-5a2 2 0 0 1 4 0v5"/>', "Monumenti E Palazzi", "Ville, palazzi, castelli, monumenti e architetture"],
    ["culto", '<path d="M12 2v6M9.500 4.500h5M12 8l6 5v8H6v-8zM10.500 21v-4h3v4"/>', "Chiese", "Chiese ed edifici di culto"],
    ["archivio", '<path d="M12 6.500C10 5 7 4.500 3.500 5v13.500c3.500-.5 6.500 0 8.500 1.500 2-1.500 5-2 8.500-1.500V5C17 4.500 14 5 12 6.500zM12 6.500V20"/>', "Archivi E Biblioteche", "Archivi di Stato e biblioteche statali"],
    ["altro", '<path d="M12 21v-7M12 17l3-2.500M12 3a5 5 0 0 0-4.500 7A4 4 0 0 0 9 17h6a4 4 0 0 0 1.500-7A5 5 0 0 0 12 3z"/>', "Altro", "Parchi, giardini e altri luoghi della cultura"],
  ];
  const AMB_COLOR = "#7c3aed";
  const AMB_DESC = "Altri oggetti OSM vicini sono candidati altrettanto plausibili";
  const COLOR = Object.fromEntries(MATCH.map(([t, c]) => [t, c]));
  const NAME = Object.fromEntries([...MATCH, ...TAGS].map(([t, , n]) => [t, n]));
  const DESC = Object.fromEntries([...MATCH, ...TAGS].map(([t, , , d]) => [t, d]));
  // Segni bianchi nei punti (ui.js): distinguono l'abbinamento anche senza i colori.
  const MARK = { near: "near", name: "name", probable: "probable", mic_only: "missing", osm_only: "osm" };
  const TAG_COLOR = Object.fromEntries(TAGS.map(([t, c]) => [t, c]));
  const OSM_TYPE = { n: "node", w: "way", r: "relation" };
  const PCT = new Intl.NumberFormat("it-IT", { style: "percent", maximumFractionDigits: 1 });
  const DATE_FMT = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Rome" });
  const DAY_FMT = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Rome" });

  // Filtri: chiavi "m:<abbinamento>", "t:<tag>", "k:<tipo>". Un luogo è visibile
  // se tutte le sue categorie sono attive e, con "Solo Ambigui", se è ambiguo.
  const ALL_KEYS = [...MATCH.map(([t]) => "m:" + t), ...TAGS.map(([t]) => "t:" + t), ...KINDS.map(([t]) => "k:" + t)];
  const ONLY_AMB = "only-ambiguous";
  const saved = JSON.parse(localStorage.getItem("mv-filters") || "null");
  const enabled = new Set((saved || ALL_KEYS).filter((k) => k === ONLY_AMB || ALL_KEYS.includes(k)));
  const passes = (m, t, a, k) => enabled.has("k:" + k) && enabled.has("m:" + m) && enabled.has("t:" + (t || "none")) && (a || !enabled.has(ONLY_AMB));

  // Chiave dei conteggi degli aggregati: "abbinamento|tag|ambiguo|tipo".
  function parseCombo(key) {
    const [m, t, a, k] = key.split("|");
    return [m, t || null, a === "1", k];
  }

  // ---------------------------------------------------------------- legenda
  // Clic sul nome: mostra/nasconde la categoria (simbolo sbiadito se nascosta).
  // Al passaggio del mouse: descrizione e totale in Italia.
  const legendEl = document.getElementById("legend");
  const ACT = new Set(["m:mic_only", "t:missing", "t:conflict"]); // voci su cui c'è da lavorare
  const legendItems = {};
  const saveFilters = () => localStorage.setItem("mv-filters", JSON.stringify([...enabled]));
  function legendGroup(title, options, prefix, items, swatch) {
    const box = UI.legendGroup(title, options);
    for (const [t, color, name, desc] of items) {
      const key = prefix + t;
      const btn = document.createElement("button");
      btn.className = ACT.has(key) ? "lg-item act" : "lg-item";
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(enabled.has(key)));
      btn.innerHTML = `${swatch(t, color)}<span class="name">${name}</span><span class="lg-n"></span><span class="tip">${desc}</span>`;
      btn.addEventListener("click", () => {
        enabled.has(key) ? enabled.delete(key) : enabled.add(key);
        btn.setAttribute("aria-pressed", String(enabled.has(key)));
        saveFilters();
        render(); // i filtri lavorano sui dati già scaricati: nessuna nuova richiesta
      });
      legendItems[key] = btn;
      box.append(btn);
    }
  }
  // I totali in Italia sono accanto a ogni voce.
  const filtersActive = () => enabled.has(ONLY_AMB) || !ALL_KEYS.every((k) => enabled.has(k));
  function showAll() {
    ALL_KEYS.forEach((k) => enabled.add(k));
    enabled.delete(ONLY_AMB);
    ambSwitch.setAttribute("aria-checked", "false");
    Object.values(legendItems).forEach((b) => b.setAttribute("aria-pressed", "true"));
    localStorage.removeItem("mv-filters");
    updateFilteredBadge();
    render();
  }
  const updateFilteredBadge = () => UI.setFiltered(filtersActive(), showAll);
  legendEl.addEventListener("click", () => setTimeout(updateFilteredBadge));

  updateFilteredBadge();

  // Simboli della legenda e dei riquadri, con gli stessi segni dei punti sulla mappa.
  const matchSwatch = (t) => UI.swatch(COLOR[t], MARK[t]);
  const tagSwatch = (t) => UI.ring(TAG_COLOR[t], t);
  legendGroup("Abbinamento", { ring: "anello esterno", scope: "in Italia" }, "m:", MATCH, matchSwatch);
  legendGroup("Tag", { ring: "anello medio" }, "t:", TAGS, tagSwatch);
  // Chiuso alla prima visita: così la legenda sta tutta anche in una finestra bassa.
  legendGroup("Tipo", { open: false }, "k:", KINDS, (t, paths) => `<svg class="icon kind" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`);
  // Un solo interruttore: quasi tutti i luoghi hanno un solo candidato.
  const ambSwitch = document.createElement("button");
  ambSwitch.type = "button";
  ambSwitch.className = "lg-item lg-switch";
  ambSwitch.setAttribute("role", "switch");
  ambSwitch.setAttribute("aria-checked", String(enabled.has(ONLY_AMB)));
  ambSwitch.innerHTML = `<span class="swatch halo"></span><span class="name">Solo Ambigui</span><span class="lg-n"></span><span class="tip">Mostra solo i luoghi con altri oggetti OSM vicini altrettanto plausibili (anello interno nei gruppi)</span>`;
  ambSwitch.addEventListener("click", () => {
    enabled.has(ONLY_AMB) ? enabled.delete(ONLY_AMB) : enabled.add(ONLY_AMB);
    ambSwitch.setAttribute("aria-checked", String(enabled.has(ONLY_AMB)));
    saveFilters();
    render();
  });
  legendEl.append(ambSwitch);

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

  // Disegnate a ogni stile, anche al cambio di tema, senza aspettare le icone della mappa
  // di base. I segni e gli anelli dei tag sono di ui.js.
  const ARROWS = [...MATCH, ["alt", AMB_COLOR]].map(([t, color]) => ["arrow-" + t, color]);
  const addArrows = () => {
    for (const [id, color] of ARROWS) if (!map.hasImage(id)) map.addImage(id, arrowImage(color), { pixelRatio: ARROW.ratio });
  };
  map.on("style.load", addArrows);
  map.on("styleimagemissing", ({ id }) => { if (id.startsWith("arrow-")) addArrows(); });

  // Appena c'è lo stile, senza aspettare i tile della mappa di base.
  map.once("style.load", () => {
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
        "circle-stroke-width": ["match", ["get", "tag_status"], ["ok", "missing", "conflict"], 3, 1.5],
        "circle-stroke-color": ["match", ["get", "tag_status"], "ok", TAG_COLOR.ok, "missing", TAG_COLOR.missing, "conflict", TAG_COLOR.conflict, "#fff"],
      } });
    // Segno dell'abbinamento, e interruzioni bianche sull'anello dei tag da sistemare.
    const over = { "icon-allow-overlap": true, "icon-ignore-placement": true,
                   "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 13, 0.7, 17, 1] };
    map.addLayer({ id: "rings", type: "symbol", source: "stations", filter: ["in", ["get", "tag_status"], ["literal", ["missing", "conflict"]]],
      layout: { "icon-image": ["concat", "ring-", ["get", "tag_status"]], ...over } });
    map.addLayer({ id: "marks", type: "symbol", source: "stations",
      layout: { "icon-image": ["concat", "mark-", ["match", ["get", "match_type"], ...Object.entries(MARK).flat(), "osm"]], ...over } });

    for (const layer of ["stations", "osmpos"]) {
      map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
    }
    // Il nodo OSM apre gli stessi dettagli del luogo MiC collegato.
    map.on("click", (e) => {
      const f = map.queryRenderedFeatures(e.point, { layers: ["stations", "osmpos"] })[0];
      if (f) openPopup(f.properties.id, UI.pointOf(f));
    });
    render(); // i dati possono essere arrivati prima dello stile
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
  let failShown = false, failed = null; // ultimo errore dell'API, finché una richiesta non riesce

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
      const fc = await UI.getJSON(`${API}/v1/places?${q}`);
      if (generation !== null && fc.generation !== generation) cache.clear(); // nuovi dati sul server
      generation = fc.generation;
      remember(key, { clustered: !!fc.clustered, features: fc.features });
      failed = null;
    } catch (err) {
      console.error(key, err);
      failed = err;
    } finally {
      pending.delete(key);
    }
  }

  function retry() {
    update();
    loadStatus();
    loadStats();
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
    // Una mappa vuota sembrerebbe "qui non c'è niente".
    if (failed || failShown) UI.dataError(failed, retry); // non toccare gli altri avvisi
    failShown = !!failed;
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

  // Oltre questa distanza il collegamento attraversa la mappa con l'altro capo fuori dalla
  // vista: si disegna solo per il luogo aperto.
  const FAR_M = 250;
  let openId = null;

  function render() {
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
        if (p.osm && (p.distance_m <= FAR_M || p.id === openId)) addLink(out, p.id, p.match_type, from, [p.osm.lon, p.osm.lat], false);
        // Luogo ambiguo: una freccia verso ogni altro candidato OSM.
        if (p.ambiguous) for (const c of p.candidates || []) addLink(out, p.id, p.match_type, from, [c.lon, c.lat], true);
      }
    }
    // Prima che lo stile sia pronto ci sono solo gli aggregati.
    for (const [k, features] of Object.entries({ stations: points, ...out })) map.getSource(k)?.setData({ type: "FeatureCollection", features });
    renderClusters(clusters);
    shown = points;
    if (markers.size || (points.length && map.getSource("stations"))) UI.drawn();
    UI.refreshObjects();
  }

  // Elenco dei luoghi nella vista, per chi non usa il mouse: gli stessi della mappa.
  let shown = [];
  UI.setObjects({
    title: "Luoghi nella vista",
    rows() {
      if (!shown.length && markers.size) return "Avvicinati per vedere i singoli luoghi";
      const view = map.getBounds();
      return shown.filter((f) => view.contains(f.geometry.coordinates)).map(({ geometry, properties: p }) => ({
        id: p.id, at: geometry.coordinates, color: COLOR[p.match_type], mark: MARK[p.match_type],
        title: p.mic?.name || p.osm?.name || "Museo senza nome",
        sub: [NAME[p.match_type], p.tag_status && NAME[p.tag_status], p.ambiguous && "Ambiguo"].filter(Boolean).join(" · "),
      }));
    },
    open: (row) => openPopup(row.id, row.at),
  });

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
        if (el.matches(":focus-visible")) map.getCanvas().focus(); // da tastiera: il grafico sta per sparire
        map.easeTo({ center, zoom: Math.min(map.getZoom() + 2, 16) });
      });
      const showDetails = () => {
        hoverPopup?.remove();
        hoverPopup = new maplibregl.Popup({ closeButton: false, focusAfterOpen: false, offset: el.offsetWidth / 2 + 4, className: "pie-popup" })
          .setLngLat(center).setHTML(pieDetails(counts, c.tags, c.amb, total)).addTo(map);
      };
      const hideDetails = () => { hoverPopup?.remove(); hoverPopup = null; };
      el.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse" && HOVER.matches) showDetails(); }); // al tocco: solo ingrandimento
      el.addEventListener("pointerleave", hideDetails);
      el.addEventListener("focus", () => { if (el.matches(":focus-visible")) showDetails(); });
      el.addEventListener("blur", hideDetails);
      markers.set(sig, new maplibregl.Marker({ element: el }).setLngLat(center).addTo(map));
      // Dopo addTo, che scrive un'etichetta sua.
      el.setAttribute("aria-label", `${UI.num(total)} ${total === 1 ? "luogo" : "luoghi"}, ${PCT.format((c.counts.mic_only || 0) / total)} solo MiC. Ingrandisci`);
    }
    for (const [sig, m] of markers) {
      if (!keep.has(sig)) { m.remove(); markers.delete(sig); }
    }
  }

  // Grafico ad anelli concentrici con il totale al centro:
  //  esterno = abbinamento, centrale = stato dei tag, interno = luoghi ambigui.
  const PIE_TAG_COLOR = { ...TAG_COLOR, none: "var(--line)" };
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
    const el = document.createElement("button");
    el.type = "button";
    el.className = "pie";
    el.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
      <circle cx="${r}" cy="${r}" r="${r}" class="bg"/>${paths}
      <text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" font-size="${Math.max(10, Math.round(r3 * 0.68))}">${UI.num(total)}</text></svg>`;
    return el;
  }

  function pieDetails(counts, tags, amb, total) {
    const row = (sw, name, n) => `<tr><td>${sw}${name}</td><td class="n">${PCT.format(n / total)}</td><td class="n">${UI.num(n)}</td></tr>`;
    const head = (title, ring) => `<tr class="ring-name"><td colspan="3">${title}: ${ring}</td></tr>`;
    const m = counts.slice().sort((a, b) => b[1] - a[1]).map(([t, n]) => row(matchSwatch(t), NAME[t], n)).join("");
    const t = TAGS.filter(([k]) => tags[k]).map(([k]) => row(tagSwatch(k), NAME[k], tags[k])).join("");
    return `<div class="pie-details"><b>${UI.num(total)} ${total === 1 ? "luogo" : "luoghi"}</b><table>
      ${head("Abbinamento", "anello esterno")}${m}${t ? head("Tag", "anello medio") + t : ""}
      ${amb ? head("Candidati", "anello interno") + row(`<span class="sw halo"></span>`, "Ambiguo", amb) : ""}</table>
      <div class="hint">Clic per ingrandire</div></div>`;
  }

  // ---------------------------------------------------------------- dettagli di un luogo
  const CHANGESET = { comment: "Musei e luoghi della cultura: verifica dei dati", hashtags: "#MuseiOSM" };
  const idHash = (extra) => new URLSearchParams({ ...extra, ...CHANGESET }).toString().replace(/\+/g, "%20");

  // ---------------------------------------------------------------- confronto tag
  // Lo stato di ogni tag arriva dal server (stesse regole usate per le categorie):
  // in conflitto, mancante su OSM, equivalente, uguale.
  const STATES = {
    conflict: { icon: "≠", label: "In conflitto", many: "in conflitto", order: 0 },
    missing: { icon: "+", label: "Manca su OSM", many: "mancano su OSM", order: 1 },
    equiv: { icon: "≈", label: "Equivalente", many: "equivalenti", order: 2 },
    same: { icon: "✓", label: "Uguale", many: "uguali", order: 3 },
    old: { icon: "?", label: "Da verificare: la scheda MiC non è aggiornata da oltre 3 anni", one: "da verificare", many: "da verificare", order: 4 },
    info: { icon: "·", label: "Non confrontabile", order: 5 },
    mic: { icon: "·", label: "Solo nei dati MiC", order: 6 },
    osm: { icon: "·", label: "Solo su OSM", order: 7 },
  };

  // I valori lunghi vanno a capo dopo un separatore, non a metà parola.
  // (gli orari restano interi).
  const soft = (v) => esc(v).replace(/[_;/@=](?=\S)|[:.-](?=[^\s\d])/g, "$&<wbr>");

  // Una colonna per ogni fonte presente: MiC, OSM o tutte e due.
  function diffTable(ptags, otags, serverDiff, hasMic, hasOsm) {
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
      .map((s) => `<span class="chip ${s}">${STATES[s].icon} ${counts[s]} ${counts[s] === 1 ? STATES[s].one || STATES[s].label.replace(/^./, (c) => c.toLowerCase()) : STATES[s].many}</span>`).join("") : "";
    const none = '<span class="none">—</span>';
    const both = hasMic && hasOsm; // con una fonte sola non c'è nulla da confrontare
    const body = rows.map((r) => `<tr class="${r.st}" title="${STATES[r.st].label}">
        <th>${wikiKey(r.k, r.ov ?? r.pv)}</th>
        ${hasMic ? `<td>${r.pv == null ? none : soft(r.pv)}</td>` : ""}
        ${hasOsm ? `<td>${r.ov == null ? none : soft(r.ov)}</td>` : ""}
        ${both ? `<td class="st"><span aria-hidden="true">${STATES[r.st].icon}</span><span class="sr-only">${STATES[r.st].label}</span></td>` : ""}</tr>`).join("");
    return `${summary ? `<div class="chips">${summary}</div>` : ""}
      <table class="diff-table"><tr><th class="k">Tag</th>${hasMic ? "<th>MiC</th>" : ""}${hasOsm ? "<th>OSM</th>" : ""}${both ? '<th class="st">Stato</th>' : ""}</tr>${body}</table>`;
  }

  function badges(d) {
    const out = [UI.badge(NAME[d.match_type], COLOR[d.match_type], DESC[d.match_type])];
    if (d.tag_status) out.push(UI.badge(NAME[d.tag_status], TAG_COLOR[d.tag_status], DESC[d.tag_status]));
    if (d.ambiguous) out.push(UI.badge("Ambiguo", AMB_COLOR, AMB_DESC));
    return out.join(" ");
  }

  const getPlace = (id) => UI.getJSON(`${API}/v1/places/${encodeURIComponent(id)}`);

  // Luogo indicato nell'indirizzo (?r=), per i link condivisi.
  async function openLinked(id) {
    let place;
    try {
      place = await getPlace(id);
    } catch (err) {
      UI.notice(err.status === 404 ? "Il luogo del link non è più nella mappa" : UI.errorText(err), "Chiudi", () => UI.notice(""));
      return;
    }
    const at = place.geometry.coordinates;
    if (map.getZoom() < POINTS_FROM_TZ || !map.getBounds().contains(at)) map.jumpTo({ center: at, zoom: 16 });
    openPopup(id, at, place);
  }

  async function openPopup(id, lngLat, place) {
    const popup = UI.openDetails(lngLat, () => { openId = null; render(); }, id);
    openId = id;
    render();
    let data;
    try {
      data = (place || (await getPlace(id))).properties;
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
      // Colorato solo se c'è qualcosa da sistemare.
      const plain = !data.ambiguous && !["missing", "conflict"].includes(data.tag_status);
      editors.push(UI.editButtons(t, osm.id, [osm.lon, osm.lat], CHANGESET, { plain }));
    } else {
      editors.push(`<div class="editors"><a class="ed primary" href="${esc(`https://www.openstreetmap.org/edit?editor=id#${idHash({ map: `19/${lat}/${lon}` })}`)}" target="_blank" rel="noopener">Apri la zona in iD</a></div>`);
    }
    const cands = (data.candidates || []).map((c) =>
      `<li><a href="https://www.openstreetmap.org/${OSM_TYPE[c.osm_type]}/${c.osm_id}" target="_blank" rel="noopener">${esc(c.name || `${OSM_TYPE[c.osm_type]}/${c.osm_id}`)}</a>
       · ${UI.num(Math.round(c.distance_m))} m${c.taken ? " · già abbinato a un altro luogo" : ""}</li>`).join("");
    const candTitle = data.ambiguous ? "Altri candidati OSM altrettanto plausibili" : "Oggetti OSM simili nei dintorni";
    const where = [all["@indirizzo"], [all["addr:postcode"], all["addr:city"], all["@provincia"] && all["@provincia"] !== all["addr:city"] && `(${all["@provincia"]})`].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const edited = all["@modificato"];
    popup.setHTML(`<div class="popup">
      <h2>${esc(all.name || otags.name || "Museo senza nome")}<span class="h-sub">${esc(all["@tipo"] || "Museo su OpenStreetMap")}</span></h2>
      ${where ? `<div class="addr">${esc(where)}</div>` : ""}
      <div class="badges">${badges(data)}</div>
      <div>${DESC[data.match_type]}${data.distance_m != null ? ` · <b>${UI.num(Math.round(data.distance_m))} m</b> di distanza` : ""}</div>
      ${mic?.approx ? '<div class="note">La posizione MiC è solo approssimata: è la stessa per più luoghi.</div>' : ""}
      ${links.length ? `<div class="links">${links.join("")}</div>` : ""}
      ${editors.join("")}
      ${diffTable(ptags, otags, data.diff || {}, !!mic, !!osm)}
      ${all["@orari"] ? `<div class="muted small-note">Orari MiC: ${esc(all["@orari"])}</div>` : ""}
      ${cands ? `<div class="cands"><b>${candTitle}</b><ul>${cands}</ul></div>` : ""}
      ${all["@descrizione"] ? `<details class="cmp"><summary>Descrizione del MiC</summary><p>${esc(all["@descrizione"])}</p></details>` : ""}
      ${mic ? `<div class="muted small-note">Scheda DBUnico ${esc(mic.ref)}${edited ? `, modificata il ${DAY_FMT.format(new Date(edited + "T12:00:00Z"))}` : ""} · MiC, <a href="https://creativecommons.org/licenses/by/4.0/deed.it" target="_blank" rel="noopener">CC BY 4.0</a>. Non copiare questi valori in OSM: verificali sul posto o sul sito del museo.</div>` : ""}
    </div>`);
  }

  // ---------------------------------------------------------------- stato e totali
  // Completezza: luoghi trovati su tutto l'elenco MiC, compresi quelli senza posizione.
  let found = null, places = null;
  const showCompleteness = () => { if (found != null && places) UI.setCompleteness(found, places, "dei luoghi MiC è su OSM"); };
  const fmtDate = (s) => (s ? DATE_FMT.format(new Date(s)) : "sconosciuto");
  async function loadStatus() {
    try {
      const s = await (await fetch(`${API}/v1/status`)).json();
      const lagMin = s.osm?.data_timestamp ? (Date.now() - new Date(s.osm.data_timestamp)) / 60000 : Infinity;
      places = s.mic?.places;
      showCompleteness();
      const errors = Object.keys(s.errors || {});
      let state, text;
      if (errors.length) { state = "bad"; text = "Problema di aggiornamento: " + errors.join(", "); }
      else if (s.osm?.feed_status && s.osm.feed_status !== "ready") { state = "updating"; text = "Importazione dei dati OSM in corso"; }
      else if (!s.conflation || (s.pending_rebuild && lagMin > 30)) { state = "updating"; text = "Aggiornamento dei dati OSM in corso"; }
      else { state = "ok"; text = "Dati aggiornati"; }
      UI.setStatus(state, text, `<div>Elenco MiC del: ${s.mic?.published_at ? DAY_FMT.format(new Date(s.mic.published_at)) : "non caricato"}${s.mic?.places ? ` · ${UI.num(s.mic.places)} luoghi, ${UI.num(s.mic.no_position || 0)} senza posizione (non sono sulla mappa)` : ""}</div>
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
        if (legendItems[key]) legendItems[key].querySelector(".lg-n").textContent = UI.num(n || 0);
      };
      const c = s.counts || {};
      found = (c.near || 0) + (c.name || 0) + (c.probable || 0);
      showCompleteness();
      for (const [t] of MATCH) set("m:" + t, s.counts[t]);
      for (const [t] of KINDS) set("k:" + t, s.kind_counts?.[t]);
      if (s.tag_counts) {
        const tc = s.tag_counts;
        for (const [t] of TAGS) set("t:" + t, t === "none" ? (s.counts.mic_only || 0) + (s.counts.osm_only || 0) : tc[t]);
        ambSwitch.querySelector(".lg-n").textContent = UI.num(s.ambiguous || 0);
      }
    } catch (err) { /* i totali sono facoltativi */ }
  }

  // I dati si chiedono subito, senza aspettare la mappa di base.
  map.on("moveend", update);
  update();
  if (UI.linkedId) openLinked(UI.linkedId);
  loadStatus();
  loadStats();
  setInterval(() => { loadStatus(); loadStats(); }, 5 * 60 * 1000);
})();
