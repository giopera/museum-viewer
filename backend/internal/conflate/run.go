package conflate

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giopera/museum-viewer/backend/internal/config"
	"github.com/giopera/museum-viewer/backend/internal/db"
	"github.com/giopera/museum-viewer/backend/internal/pyval"
)

type micRow struct {
	ref, kind string
	lon, lat  float64
	approx    bool
	tags      Tags
	words     []string
	town      []string
}

type osmRow struct {
	key      OSMKey
	version  *int32
	lon, lat float64
	tags     Tags
	names    [][]string
}

// OSMKey identifies an OSM object.
type OSMKey struct {
	Type string
	ID   int64
}

// haversine gives the distance in metres between two points.
func haversine(lon1, lat1, lon2, lat2 float64) float64 {
	const r = 6371008.8
	p1, p2 := lat1*math.Pi/180, lat2*math.Pi/180
	dp, dl := p2-p1, (lon2-lon1)*math.Pi/180
	a := math.Sin(dp/2)*math.Sin(dp/2) + math.Cos(p1)*math.Cos(p2)*math.Sin(dl/2)*math.Sin(dl/2)
	return 2 * r * math.Asin(math.Sqrt(a))
}

// pyFloat is written like Python's json.dumps writes a float (29.0, not 29),
// so the stored JSON stays identical to what the Python version wrote.
type pyFloat float64

func (f pyFloat) MarshalJSON() ([]byte, error) { return []byte(pyval.FormatFloat(float64(f))), nil }

// candJSON is one alternative OSM object, as stored in result.candidates.
type candJSON struct {
	OSMType   string  `json:"osm_type"`
	OSMID     int64   `json:"osm_id"`
	Lon       pyFloat `json:"lon"`
	Lat       pyFloat `json:"lat"`
	Name      any     `json:"name"`
	DistanceM pyFloat `json:"distance_m"`
	Score     pyFloat `json:"score"`
	Taken     *bool   `json:"taken,omitempty"`
}

type outRow struct {
	id, kind    string
	mtype       string
	tagStatus   *string
	ambiguous   bool
	lon, lat    float64
	micRef      *string
	approx      bool
	plon, plat  *float64
	ptags       Tags
	okey        *OSMKey
	version     *int32
	olon, olat  *float64
	otags       Tags
	dist, score *float64
	diff        Diff
	cands       []candJSON
}

// Stats is the summary stored in kv_state["conflation"].
type Stats map[string]any

func jsonOrNil(v any, isNil bool) any {
	if isNil {
		return nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(b)
}

// Run rebuilds the result table in one transaction.
func Run(ctx context.Context, cfg *config.Config, pool *pgxpool.Pool) (Stats, error) {
	t0 := time.Now()
	dirty, err := db.GetMap(ctx, pool, "conflation.dirty")
	if err != nil {
		return nil, err
	}
	osmState, err := db.GetMap(ctx, pool, "osm")
	if err != nil {
		return nil, err
	}
	osmTS := osmState["timestamp"] // OSM data this run reflects

	var places []micRow
	var weights Weights
	rows, err := pool.Query(ctx, "SELECT ref, kind, ST_X(geom), ST_Y(geom), approx, tags FROM mic_place WHERE geom IS NOT NULL ORDER BY ref")
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var r micRow
		var raw []byte
		if err := rows.Scan(&r.ref, &r.kind, &r.lon, &r.lat, &r.approx, &raw); err != nil {
			rows.Close()
			return nil, err
		}
		if r.tags, err = pyval.DecodeTags(raw); err != nil {
			rows.Close()
			return nil, err
		}
		r.words = Words(pyval.Str(r.tags["name"]))
		r.town = Words(pyval.Str(r.tags["addr:city"]))
		weights.Add(r.words)
		places = append(places, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	var osm []osmRow
	rows, err = pool.Query(ctx, "SELECT osm_type::text, osm_id, version, ST_X(geom), ST_Y(geom), tags FROM osm_place ORDER BY osm_type, osm_id")
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var r osmRow
		var raw []byte
		if err := rows.Scan(&r.key.Type, &r.key.ID, &r.version, &r.lon, &r.lat, &raw); err != nil {
			rows.Close()
			return nil, err
		}
		if r.tags, err = pyval.DecodeTags(raw); err != nil {
			rows.Close()
			return nil, err
		}
		r.names = names(r.tags)
		if len(r.names) > 0 {
			weights.Add(r.names[0])
		}
		osm = append(osm, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Candidates: every OSM object within MatchRadiusM, looked up on a grid
	// with cells of that size (longitude cells are sized for 47.5°N, where
	// they are narrowest).
	limits := Limits{Near: cfg.NearRadiusM, Match: cfg.MatchRadiusM, SameKind: cfg.SameKindRadiusM}
	dLat := cfg.MatchRadiusM / 111_000
	dLon := dLat / math.Cos(47.5*math.Pi/180)
	type cell [2]int
	cellOf := func(lon, lat float64) cell { return cell{int(math.Floor(lon / dLon)), int(math.Floor(lat / dLat))} }
	grid := map[cell][]int{}
	for i, o := range osm {
		c := cellOf(o.lon, o.lat)
		grid[c] = append(grid[c], i)
	}
	byMIC := make([][]*Cand, len(places))  // matches
	around := make([][]*Cand, len(places)) // objects of the same kind or name nearby, as hints
	var all []*Cand
	for i, p := range places {
		c0 := cellOf(p.lon, p.lat)
		for dx := -1; dx <= 1; dx++ {
			for dy := -1; dy <= 1; dy++ {
				for _, j := range grid[cell{c0[0] + dx, c0[1] + dy}] {
					o := &osm[j]
					d := haversine(p.lon, p.lat, o.lon, o.lat)
					if d > cfg.MatchRadiusM {
						continue
					}
					c := Cand{MIC: i, OSM: j, Dist: d, Fit: KindFit(p.kind, o.tags)}
					for _, n := range o.names {
						if sim, specific := weights.Similarity(p.words, n, p.town); sim > c.Sim {
							c.Sim, c.Specific = sim, specific
						}
					}
					c.Type = Classify(c, p.kind, len(o.names) == 0, p.approx, limits)
					c.Score = ScorePair(c, limits)
					if c.Type != "" {
						byMIC[i] = append(byMIC[i], &c)
						all = append(all, &c)
					} else if c.Sim >= minSimilarity || (c.Fit >= 0.9 && d <= cfg.NearRadiusM) {
						around[i] = append(around[i], &c)
					}
				}
			}
		}
	}

	// Greedy one-to-one assignment, best score first.
	sortCands(all)
	usedMIC := make([]bool, len(places))
	usedOSM := make([]bool, len(osm))
	type matched struct {
		c      *Cand
		others []*Cand
	}
	var matches []matched
	for _, c := range all {
		if usedMIC[c.MIC] || usedOSM[c.OSM] {
			continue
		}
		var close []*Cand
		for _, o := range byMIC[c.MIC] {
			if o != c && !usedOSM[o.OSM] && math.Abs(o.Score-c.Score) < 0.04 && o.Type == c.Type {
				close = append(close, o)
			}
		}
		usedMIC[c.MIC], usedOSM[c.OSM] = true, true
		matches = append(matches, matched{c, close})
	}

	cstate, err := db.GetMap(ctx, pool, "conflation")
	if err != nil {
		return nil, err
	}
	prevGen, _ := pyval.Float(cstate["generation"])
	gen := int(prevGen) + 1

	counts := map[string]int{}
	tagCounts := map[string]int{}
	kindCounts := map[string]int{}
	nAmbiguous := 0
	now := time.Now()
	var out []outRow

	candOf := func(o *Cand, taken *bool) candJSON {
		r := osm[o.OSM]
		return candJSON{OSMType: r.key.Type, OSMID: r.key.ID, Lon: pyFloat(r.lon), Lat: pyFloat(r.lat),
			Name: r.tags["name"], DistanceM: pyFloat(pyval.Round(o.Dist, 1)), Score: pyFloat(o.Score), Taken: taken}
	}
	add := func(r outRow, p *micRow, o *osmRow, sim float64) {
		if p != nil {
			r.id, r.kind, r.micRef, r.approx = "mic:"+p.ref, p.kind, &p.ref, p.approx
			r.lon, r.lat, r.plon, r.plat, r.ptags = p.lon, p.lat, &p.lon, &p.lat, p.tags
		}
		if o != nil {
			r.okey, r.version, r.olon, r.olat, r.otags = &o.key, o.version, &o.lon, &o.lat, o.tags
			if p != nil {
				st, diff := TagCheck(p.tags, o.tags, sim, now)
				r.tagStatus, r.diff = &st, diff
				tagCounts[st]++
			}
		}
		counts[r.mtype]++
		kindCounts[r.kind]++
		if r.ambiguous {
			nAmbiguous++
		}
		out = append(out, r)
	}
	ptr := func(f float64) *float64 { return &f }

	for _, m := range matches {
		c := m.c
		sortCands(m.others)
		var cands []candJSON
		for i, o := range m.others {
			if i < 5 {
				cands = append(cands, candOf(o, nil))
			}
		}
		add(outRow{mtype: c.Type, dist: ptr(pyval.Round(c.Dist, 1)), score: ptr(c.Score), cands: cands,
			ambiguous: len(m.others) > 0}, &places[c.MIC], &osm[c.OSM], c.Sim)
	}
	for i := range places {
		if usedMIC[i] {
			continue
		}
		// The best OSM objects around (assigned or not) as a hint for mappers.
		hints := append(append([]*Cand(nil), byMIC[i]...), around[i]...)
		sortCands(hints)
		var cands []candJSON
		for j, o := range hints {
			if j < 3 {
				taken := usedOSM[o.OSM]
				cands = append(cands, candOf(o, &taken))
			}
		}
		add(outRow{mtype: "mic_only", cands: cands}, &places[i], nil, 0)
	}
	for j := range osm {
		if o := &osm[j]; !usedOSM[j] && IsMuseum(o.tags) {
			add(outRow{id: fmt.Sprintf("osm:%s%d", o.key.Type, o.key.ID), kind: "museo", mtype: "osm_only",
				lon: o.lon, lat: o.lat}, nil, o, 0)
		}
	}

	stats := Stats{
		"generation": gen, "model": ModelVersion, "osm_timestamp": osmTS, "built_at": pyval.IsoNow(),
		"counts": counts, "tag_counts": tagCounts, "ambiguous": nAmbiguous,
		"kind_counts": kindCounts, "mic_total": len(places), "osm_total": len(osm),
	}
	dirtyAt, _ := pyval.Float(dirty["at"])

	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `CREATE TEMP TABLE result_in (
			id text, kind text, match_type text, tag_status text, ambiguous boolean, lon float8, lat float8,
			mic_ref text, plon float8, plat float8, mic_approx boolean, mic_tags jsonb, osm_type text, osm_id bigint, osm_version integer,
			olon float8, olat float8, osm_tags jsonb, distance_m real, score real, diff jsonb, candidates jsonb
		) ON COMMIT DROP`); err != nil {
			return err
		}
		src := make([][]any, len(out))
		for i, r := range out {
			var ot *string
			var oid *int64
			if r.okey != nil {
				ot, oid = &r.okey.Type, &r.okey.ID
			}
			var dist, score *float32
			if r.dist != nil {
				d, s := float32(*r.dist), float32(*r.score)
				dist, score = &d, &s
			}
			src[i] = []any{r.id, r.kind, r.mtype, r.tagStatus, r.ambiguous, r.lon, r.lat, r.micRef, r.plon, r.plat, r.approx,
				jsonOrNil(r.ptags, r.ptags == nil), ot, oid, r.version, r.olon, r.olat,
				jsonOrNil(r.otags, r.otags == nil), dist, score,
				jsonOrNil(r.diff, r.diff == nil), jsonOrNil(r.cands, r.cands == nil)}
		}
		if _, err := tx.CopyFrom(ctx, pgx.Identifier{"result_in"}, []string{"id", "kind", "match_type", "tag_status", "ambiguous",
			"lon", "lat", "mic_ref", "plon", "plat", "mic_approx", "mic_tags", "osm_type", "osm_id", "osm_version", "olon", "olat",
			"osm_tags", "distance_m", "score", "diff", "candidates"}, pgx.CopyFromRows(src)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM result"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO result (id, kind, match_type, tag_status, ambiguous, geom, mic_ref, mic_geom, mic_approx,
				mic_tags, osm_type, osm_id, osm_version, osm_geom, osm_tags, distance_m, score, diff, candidates, generation)
			SELECT id, kind, match_type, tag_status, ambiguous, ST_SetSRID(ST_MakePoint(lon, lat), 4326), mic_ref,
				CASE WHEN plon IS NOT NULL THEN ST_SetSRID(ST_MakePoint(plon, plat), 4326) END, mic_approx, mic_tags,
				osm_type, osm_id, osm_version,
				CASE WHEN olon IS NOT NULL THEN ST_SetSRID(ST_MakePoint(olon, olat), 4326) END, osm_tags,
				distance_m, score, diff, candidates, $1
			FROM result_in`, gen); err != nil {
			return err
		}
		stats["duration_s"] = pyval.Round(time.Since(t0).Seconds(), 1)
		if err := db.SetState(ctx, tx, "conflation", stats); err != nil {
			return err
		}
		// Only clear the flag if nothing changed since we read the inputs.
		_, err := tx.Exec(ctx, "DELETE FROM kv_state WHERE key = 'conflation.dirty' AND (value->>'at')::float8 <= $1", dirtyAt)
		return err
	})
	if err != nil {
		return nil, err
	}
	slog.Info("conflation done", "generation", gen, "counts", counts, "seconds", stats["duration_s"])
	return stats, nil
}
