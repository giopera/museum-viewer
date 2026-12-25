-- Museums schema. Idempotent: safe to run at every start. With the OSM updater's
-- database the tables go to the schema named like the login role (`museums`).

-- Small key/value store for pipeline checkpoints. Updated in the same
-- transaction as the data it describes, so a crash never desynchronises them.
CREATE TABLE IF NOT EXISTS kv_state (
    key        text PRIMARY KEY,
    value      jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- One row per published place of the MiC list "Luoghi della cultura",
-- ref = DBUnico number. geom is NULL for places without valid coordinates:
-- they cannot be compared with OSM. approx: the position is shared by several
-- places, so it is a town centre rather than the place itself.
CREATE TABLE IF NOT EXISTS mic_place (
    ref        text PRIMARY KEY,
    kind       text NOT NULL,
    geom       geometry(Point, 4326),
    approx     boolean NOT NULL DEFAULT false,
    tags       jsonb NOT NULL,
    first_seen timestamptz NOT NULL DEFAULT now(),
    last_seen  timestamptz NOT NULL DEFAULT now()
);

-- OSM objects: the view osm_place over the OSM updater's feed
-- (osm_feeds.<name>) is created by osmfeed.EnsureView once the feed exists.

-- Comparison output. Rebuilt atomically (DELETE + INSERT in one transaction),
-- so readers always see one complete generation.
CREATE TABLE IF NOT EXISTS result (
    id          text PRIMARY KEY,
    kind        text NOT NULL,
    match_type  text NOT NULL,
    tag_status  text,
    ambiguous   boolean NOT NULL DEFAULT false,
    geom        geometry(Point, 4326) NOT NULL,
    mic_ref     text,
    mic_geom    geometry(Point, 4326),
    mic_approx  boolean NOT NULL DEFAULT false,
    mic_tags    jsonb,
    osm_type    char(1),
    osm_id      bigint,
    osm_version integer,
    osm_geom    geometry(Point, 4326),
    osm_tags    jsonb,
    distance_m  real,
    score       real,
    diff        jsonb,
    candidates  jsonb,
    generation  integer NOT NULL
);
CREATE INDEX IF NOT EXISTS result_geom_idx ON result USING gist (geom);
CREATE INDEX IF NOT EXISTS result_ref_idx ON result (mic_ref);
