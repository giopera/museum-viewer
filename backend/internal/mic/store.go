package mic

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giopera/museum-viewer/backend/internal/config"
	"github.com/giopera/museum-viewer/backend/internal/db"
	"github.com/giopera/museum-viewer/backend/internal/netx"
	"github.com/giopera/museum-viewer/backend/internal/pyval"
)

// Run downloads the list and imports it, unless the server says it has not
// changed since the last import (force skips that check). It returns true when
// something was imported.
func Run(ctx context.Context, cfg *config.Config, pool *pgxpool.Pool, force bool) (bool, error) {
	state, err := db.GetMap(ctx, pool, "mic")
	if err != nil {
		return false, err
	}
	req, err := http.NewRequestWithContext(ctx, "GET", cfg.MICURL, nil)
	if err != nil {
		return false, err
	}
	if etag, _ := state["etag"].(string); etag != "" && !force {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := netx.Client(cfg.UserAgent, 20*time.Minute).Do(req)
	if err != nil {
		return false, err
	}
	if resp.StatusCode == http.StatusNotModified {
		resp.Body.Close()
		return false, nil
	}
	if err := netx.Check(resp); err != nil {
		return false, err
	}
	defer resp.Body.Close()
	places, err := Parse(resp.Body)
	if err != nil {
		return false, fmt.Errorf("%s: %w", cfg.MICURL, err)
	}
	published := ""
	if t, err := http.ParseTime(resp.Header.Get("Last-Modified")); err == nil {
		published = pyval.Iso(t)
	}
	return Store(ctx, cfg, pool, places, published, resp.Header.Get("ETag"), force)
}

// Store replaces the list. A list much smaller than the previous one is
// treated as a broken publication and kept out (unless force).
func Store(ctx context.Context, cfg *config.Config, pool *pgxpool.Pool, places []Place, published, etag string, force bool) (bool, error) {
	state, err := db.GetMap(ctx, pool, "mic")
	if err != nil {
		return false, err
	}
	prev, _ := pyval.Float(state["places"])
	if len(places) == 0 {
		return false, fmt.Errorf("the MiC list is empty")
	}
	if prev > 0 && float64(len(places)) < prev*cfg.MICMinRatio && !force {
		slog.Warn("MiC list looks incomplete; keeping old data", "count", len(places), "previous", prev)
		return false, db.SetState(ctx, pool, "mic.warning", map[string]any{
			"count": len(places), "previous": int(prev),
			"message": "il nuovo elenco MiC sembra incompleto: resta quello precedente", "at": pyval.IsoNow(),
		})
	}
	seen := map[string]bool{}
	var src [][]any
	noGeom, approx := 0, 0
	for _, p := range places {
		if seen[p.Ref] {
			continue
		}
		seen[p.Ref] = true
		b, err := json.Marshal(p.Tags)
		if err != nil {
			return false, err
		}
		var lon, lat *float64
		if p.HasGeom {
			lon, lat = &p.Lon, &p.Lat
		} else {
			noGeom++
		}
		if p.Approx {
			approx++
		}
		src = append(src, []any{p.Ref, p.Kind, lon, lat, p.Approx, string(b)})
	}
	var removed int64
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `CREATE TEMP TABLE place_in (ref text PRIMARY KEY, kind text, lon float8, lat float8,
			approx boolean, tags jsonb) ON COMMIT DROP`); err != nil {
			return err
		}
		if _, err := tx.CopyFrom(ctx, pgx.Identifier{"place_in"}, []string{"ref", "kind", "lon", "lat", "approx", "tags"},
			pgx.CopyFromRows(src)); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, "DELETE FROM mic_place p WHERE NOT EXISTS (SELECT 1 FROM place_in i WHERE i.ref = p.ref)")
		if err != nil {
			return err
		}
		removed = tag.RowsAffected()
		if _, err := tx.Exec(ctx, `
			INSERT INTO mic_place (ref, kind, geom, approx, tags, first_seen, last_seen)
			SELECT ref, kind, CASE WHEN lon IS NOT NULL THEN ST_SetSRID(ST_MakePoint(lon, lat), 4326) END, approx, tags, now(), now()
			FROM place_in
			ON CONFLICT (ref) DO UPDATE SET kind = EXCLUDED.kind, geom = EXCLUDED.geom, approx = EXCLUDED.approx,
				tags = EXCLUDED.tags, last_seen = now()`); err != nil {
			return err
		}
		if err := db.SetState(ctx, tx, "mic", map[string]any{"published_at": published, "etag": etag, "places": len(seen),
			"no_position": noGeom, "approximate_position": approx, "removed": removed, "imported_at": pyval.IsoNow()}); err != nil {
			return err
		}
		if err := db.DeleteState(ctx, tx, "mic.warning"); err != nil {
			return err
		}
		return db.MarkDirty(ctx, tx, "mic")
	})
	if err != nil {
		return false, err
	}
	slog.Info("imported the MiC list", "published", published, "places", len(seen), "without_position", noGeom,
		"approximate", approx, "removed", removed)
	return true, nil
}
