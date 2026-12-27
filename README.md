# Museums (museum-viewer)

Sister project of [CSCS](https://github.com/giopera/pun-viewer) (charging stations) and
[FSCS](https://github.com/giopera/fuel-viewer) (fuel), for museums. It matches the museums and
other cultural places of the Ministero della Cultura (MiC) open data with **OpenStreetMap**.

- **Web panel:** `web/` (static, GitHub Pages; at <https://museums.giope.re>)
- **API:** `backend/` (Go, Docker Compose; at <https://api-museums.giope.re>)

```
 osm-updater stack: OSM Italy + minutely diffs ──► PostGIS ──► view osm_feeds.museums_mic
                                                                      │
 this stack:  MiC list (JSON-LD) ──► places ──► comparison ◄──────────┘ ──► API ──► web
                                                    └──► .osm.pbf dumps
```

## Data source

[Luoghi della cultura](https://www.dati.gov.it/view-dataset/dataset?id=f43f148b-01fb-406d-8337-b92f8dbb6543)
(MiC, DBUnico 2.0, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.it)): one JSON-LD
file of about 90 MB. On 25 December 2026 it had 6,714 published places, two thirds of them museums.
The worker checks it every 6 hours and downloads it only when it changed.

What to know about it:

- 591 places have no valid coordinates, so they are not on the map. 136 share their position with at
  least four others (a town centre): the page marks it as approximate.
- Most records were last edited in 2020-2021. Contacts and opening hours of records older than three
  years are shown but not counted as differences.
- **CC BY 4.0 is not enough to copy the data into OSM** without a waiver from the MiC, and none was
  found on the OSM wiki. The page therefore opens the editors on the right spot but never fills in
  MiC values: check them on site or on a source OSM accepts.

The names of the people in charge of each place, which the file also has, are not read.

## Comparison with OSM

There is no MiC identifier on OSM, so the name decides and the distance supports it. Names are
compared word by word: rare words count more, generic ones ("museo", "civico", "chiesa") little,
and the name of the town is optional.

| `match_type` | Meaning |
| --- | --- |
| `near` | A matching name within 250 m (`NEAR_RADIUS_M`). An object of another kind, such as a church for a museum, needs an almost identical name. |
| `name` | Almost the same name between 250 m and 3 km (`MATCH_RADIUS_M`): usually the MiC position is off. |
| `probable` | The same kind within 75 m (`SAME_KIND_RADIUS_M`), without a name or with a partly similar one. |
| `mic_only` | Not found on OSM: missing, closed, or under another name. |
| `osm_only` | A `tourism=museum` on OSM that is not in the list. Other kinds of OSM objects are only candidates. |

Matching is one-to-one, best score first. `ambiguous` flags another candidate that was almost as good.

`tag_status` (matched places): `ok`, `missing` or `conflict`. Compared: `name`, `website`, `phone`,
`email`, `opening_hours` (plain weekly values only) and the main tag of the categories that have a
clear one (`tourism=museum`, `historic=archaeological_site`, `amenity=library`, `amenity=archive`).
`diff` gives `[mic, osm, state]` per differing key.

`kind` groups the MiC categories: `museo`, `archeologia`, `monumento`, `culto`, `archivio`, `altro`.

## API

Read-only JSON with ETag caching and gzip. `GET /docs` has the OpenAPI page.

| Endpoint | Description |
| --- | --- |
| `GET /v1/places?bbox=minLon,minLat,maxLon,maxLat` | Results as GeoJSON (grid clusters when more than `limit`). Filters: `types`, `tags`, `kinds`, `ambiguous`, `name`. |
| `GET /v1/places/{id}` | Full record (`mic:<DBUnico number>` or `osm:n123`). |
| `GET /v1/stats?by=match_type\|region\|kind` | Counts. |
| `GET /v1/status` | MiC list, OSM feed, last rebuild, errors and warnings. |
| `GET /v1/dumps/latest.osm.pbf` | The latest comparison as an OSM PBF. |

## Running the API (Docker)

It needs a running [osm-updater](https://github.com/giopera/osm-updater) stack (0.3.0 or later) on the
same host, and uses its own schema (`museums`), feed (`museums_mic`) and port (8086).

```sh
# 1. In the osm-updater directory: a database login
docker compose exec updater osm-updater add-client museums

# 2. Here
git clone https://github.com/giopera/museum-viewer.git && cd museum-viewer
cp .env.example .env        # set MUSEUMS_DATABASE_URL (step 1) and UPDATER_TOKEN (the updater's CONTROL_TOKEN)
docker compose up -d
docker compose logs -f worker
```

Then point `api-museums.giope.re` at `127.0.0.1:8086`. The new feed makes the updater read its Italy
extract again: the other sites get no OSM changes until that ends (some minutes).

To update: `git pull && docker compose pull && docker compose up -d`.

```sh
docker compose exec worker museums worker mic        # download and import the MiC list now
docker compose exec worker museums worker conflate   # rebuild the comparison now
curl -s localhost:8086/v1/status | jq
```

## Web panel

A static page in Italian (MapLibre GL, no build step). Test it with
`python -m http.server -d web 5173` and `http://localhost:5173/?api=http://localhost:8086`.

`?r=<id>` in the address opens a place (`mic:103724`, `osm:w42130418`), so an open place can be shared.
The completeness figure counts every matched place over the whole MiC list, places without a position included.

`web/ui.css` and `web/ui.js` are the same files in all the map sites; `data-site` on `<body>` selects
the site. After a change, copy both files to the other repositories.

## Development

```sh
cd backend
go vet ./... && go test ./...
go build -o museums ./cmd/museums
./museums import dataset-luoghi.json    # load a local copy of the list
DATA_DIR=./data ./museums serve         # API on :8000
```

## Licences and attribution

- Code: MIT (see `LICENSE`).
- Cultural places: Ministero della Cultura, Luoghi della cultura (DBUnico 2.0), CC BY 4.0. Matched and normalised here.
- OpenStreetMap data © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright). The comparison output contains OSM data.
- MapLibre GL JS 4.7.1: BSD-3-Clause, in `web/vendor/` with its licence.
- Basemap: MapTiler with a key, otherwise the OSM vector tiles and the CC0 "colorful" style in `web/basemap/`.
