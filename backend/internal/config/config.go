// Package config reads the runtime configuration from environment variables.
package config

import (
	"os"
	"strconv"
	"strings"
)

type Config struct {
	DatabaseURL string
	DataDir     string

	// MiC open data ("Luoghi della cultura", DBUnico 2.0)
	MICURL           string
	MICCheckInterval int
	// Refuse a new list smaller than this share of the previous one.
	MICMinRatio float64

	// OpenStreetMap data comes from the OSM updater (github.com/giopera/osm-updater).
	UpdaterURL           string
	UpdaterToken         string
	OSMFeedName          string
	FeedRegisterInterval int

	// Conflation
	MatchRadiusM        float64
	NearRadiusM         float64
	SameKindRadiusM     float64
	ConflateMinInterval int
	ExportsKeep         int

	// API
	CORSOrigins    string
	APIMaxFeatures int
	ListenAddr     string

	UserAgent string
}

func env(name, def string) string {
	if v, ok := os.LookupEnv(name); ok {
		return v
	}
	return def
}

func envInt(name string, def int) int {
	if v, ok := os.LookupEnv(name); ok {
		n, err := strconv.Atoi(strings.TrimSpace(v))
		if err != nil {
			panic("invalid " + name + ": " + v)
		}
		return n
	}
	return def
}

func envFloat(name string, def float64) float64 {
	if v, ok := os.LookupEnv(name); ok {
		f, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
		if err != nil {
			panic("invalid " + name + ": " + v)
		}
		return f
	}
	return def
}

func Load() *Config {
	return &Config{
		DatabaseURL: env("DATABASE_URL", "postgresql://museums:museums@localhost:5432/museums"),
		DataDir:     env("DATA_DIR", "/data"),

		MICURL:           env("MIC_URL", "https://dati.beniculturali.it/dataset/dataset-luoghi.json"),
		MICCheckInterval: envInt("MIC_CHECK_INTERVAL", 6*3600),
		MICMinRatio:      envFloat("MIC_MIN_RATIO", 0.8),

		UpdaterURL:           env("UPDATER_URL", "http://osm-updater:8000"),
		UpdaterToken:         env("UPDATER_TOKEN", ""),
		OSMFeedName:          env("OSM_FEED_NAME", "museums_mic"),
		FeedRegisterInterval: envInt("FEED_REGISTER_INTERVAL", 3600),

		MatchRadiusM:        envFloat("MATCH_RADIUS_M", 3000),
		NearRadiusM:         envFloat("NEAR_RADIUS_M", 250),
		SameKindRadiusM:     envFloat("SAME_KIND_RADIUS_M", 75),
		ConflateMinInterval: envInt("CONFLATE_MIN_INTERVAL", 600),
		ExportsKeep:         envInt("EXPORTS_KEEP", 14),

		CORSOrigins:    env("CORS_ORIGINS", "https://museums.giope.re,http://localhost:5173,http://localhost:8000"),
		APIMaxFeatures: envInt("API_MAX_FEATURES", 4000),
		ListenAddr:     env("LISTEN_ADDR", ":8000"),

		UserAgent: env("USER_AGENT", "museum-viewer/0.1 (+https://github.com/giopera/museum-viewer)"),
	}
}
