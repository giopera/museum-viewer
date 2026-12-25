// Package conflate matches the places of the MiC list to OpenStreetMap.
//
// The list has no identifier that OSM knows, and its positions can be hundreds
// of metres off, so the name decides and the distance supports it.
//
// Match type (how the MiC place was found on OSM):
//
//	near      an object with a matching name within NEAR_RADIUS_M (250 m).
//	name      an object with almost the same name, up to MATCH_RADIUS_M (3 km).
//	probable  an object of the same kind within SAME_KIND_RADIUS_M (75 m), whose
//	          name is missing or only partly similar.
//	mic_only  no suitable OSM object.
//	osm_only  an OSM museum with no MiC place assigned.
//
// Tag status (matched places only):
//
//	ok        nothing differs, or only in equivalent ways.
//	missing   no conflicts, but OSM lacks something the MiC list has.
//	conflict  at least one value is different on the two sides.
//
// ambiguous is a flag: another OSM object is an almost equally good candidate.
package conflate

import (
	"math"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"

	"github.com/giopera/museum-viewer/backend/internal/mic"
	"github.com/giopera/museum-viewer/backend/internal/pyval"
)

// Tags is a tag dictionary (values are usually strings).
type Tags = pyval.Tags

// ModelVersion: bump when the meaning of the result table changes; the worker
// then rebuilds the comparison on start-up instead of waiting for new data.
const ModelVersion = 1

// A record edited longer ago than this keeps its contacts and opening hours
// out of the comparison: most of the list dates from 2020-2021.
const contactMaxAge = 3 * 365 * 24 * time.Hour

const (
	minSimilarity       = 0.5 // for "near"
	otherKindSimilarity = 0.8 // for "near", when the OSM object is of another kind
	weakSimilarity      = 0.3 // for "probable", when the OSM object has a name
	strongSimilarity    = 0.8 // for "name"
)

var (
	nonAlnum  = regexp.MustCompile(`[^a-z0-9]+`)
	stopWords = set("di del dello della dei degli delle da dal dalla de d e ed a al alla alle ai in nel nella l il lo la i gli le un una per con su s")
	// Words that say what a place is, not which one: they count little.
	kindWords = set("museo musei museum museale polo civico civica comunale nazionale statale raccolta collezione galleria pinacoteca " +
		"biblioteca archivio stato chiesa san santa santo santi ss parrocchia parrocchiale pieve oratorio convento monastero abbazia basilica duomo cattedrale " +
		"palazzo villa castello rocca torre casa area parco sito archeologico archeologica archeologici antiquarium centro fondazione sezione ex")
)

func set(s string) map[string]bool {
	m := map[string]bool{}
	for _, w := range strings.Fields(s) {
		m[w] = true
	}
	return m
}

// Words splits a name into its distinct words, without accents, punctuation
// and articles.
func Words(name string) []string {
	var b strings.Builder
	for _, r := range norm.NFKD.String(strings.NewReplacer("’", " ", "'", " ").Replace(name)) {
		if r < 128 {
			b.WriteRune(r)
		} else if r > 0x2000 {
			b.WriteByte(' ') // typographic quotes and dashes
		}
	}
	seen := map[string]bool{}
	var out []string
	for _, w := range strings.Fields(nonAlnum.ReplaceAllString(strings.ToLower(b.String()), " ")) {
		if !stopWords[w] && !seen[w] {
			seen[w] = true
			out = append(out, w)
		}
	}
	return out
}

// Weights gives every word of the names its importance: rare words identify a
// place, common ones do not.
type Weights struct {
	n  float64
	df map[string]int
}

func (w *Weights) Add(words []string) {
	if w.df == nil {
		w.df = map[string]int{}
	}
	w.n++
	for _, x := range words {
		w.df[x]++
	}
}

func (w *Weights) of(word string) float64 {
	v := math.Log(1+(w.n+1)/float64(1+w.df[word])) / math.Log(2+w.n)
	if kindWords[word] {
		v *= 0.35
	}
	return v
}

// sameWord accepts small spelling differences in long words.
func sameWord(a, b string) bool {
	if a == b {
		return true
	}
	if len(a) < 6 || len(b) < 6 || a[:3] != b[:3] {
		return false
	}
	if len(a) > len(b) {
		a, b = b, a
	}
	if len(b)-len(a) > 1 {
		return false
	}
	// at most one letter changed, added or removed
	i := 0
	for i < len(a) && a[i] == b[i] {
		i++
	}
	if len(a) == len(b) {
		return i == len(a) || a[i+1:] == b[i+1:]
	}
	return a[i:] == b[i+1:]
}

// Similarity compares two names, from 0 to 1. A name contained in the other
// ("Museo Stibbert", "Museo Federico Stibbert di Firenze") scores high, unless
// what they share is only generic. The words of the town are optional: "Museo
// civico di Pescia" is the "Museo Civico" there. specific says whether the
// names share a word that identifies the place.
func (w *Weights) Similarity(a, b, town []string) (s float64, specific bool) {
	s, specific = w.similarity(a, b)
	if a2, b2 := without(a, town), without(b, town); len(a2) < len(a) || len(b2) < len(b) {
		if s2, sp2 := w.similarity(a2, b2); s2 > s {
			return s2, sp2
		}
	}
	return s, specific
}

func without(words, drop []string) []string {
	var out []string
next:
	for _, w := range words {
		for _, d := range drop {
			if w == d {
				continue next
			}
		}
		out = append(out, w)
	}
	return out
}

func (w *Weights) similarity(a, b []string) (float64, bool) {
	if len(a) == 0 || len(b) == 0 {
		return 0, false
	}
	var wa, wb, common, specific float64
	for _, x := range b {
		wb += w.of(x)
	}
	for _, x := range a {
		v := w.of(x)
		wa += v
		for _, y := range b {
			if sameWord(x, y) {
				common += v
				if !kindWords[x] {
					specific += v
				}
				break
			}
		}
	}
	short, long := math.Min(wa, wb), math.Max(wa, wb)
	s := 0.65*math.Min(1, common/short) + 0.35*math.Min(1, common/long)
	if specific == 0 && len(a)+len(b) > 2 && !equal(a, b) {
		s *= 0.5 // "Museo civico", "Museo civico archeologico"
	}
	return s, specific > 0
}

func equal(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	m := map[string]bool{}
	for _, x := range a {
		m[x] = true
	}
	for _, x := range b {
		if !m[x] {
			return false
		}
	}
	return true
}

// IsMuseum reports whether an OSM object is a museum, the only kind expected
// to be in the MiC list whole.
func IsMuseum(osm Tags) bool { return osm["tourism"] == "museum" }

// KindFit says how well an OSM object suits a MiC kind, from 0 to 1.
func KindFit(kind string, osm Tags) float64 {
	is := func(k string, values ...string) bool {
		v, _ := osm[k].(string)
		for _, x := range values {
			if v == x || (x == "*" && v != "" && v != "no") {
				return true
			}
		}
		return false
	}
	library := is("amenity", "library", "archive") || is("office", "archive")
	switch kind {
	case "museo":
		switch {
		case is("tourism", "museum"):
			return 1
		case is("tourism", "gallery") || is("museum", "*"):
			return 0.9
		case library:
			return 0.1
		}
	case "archeologia":
		switch {
		case is("historic", "archaeological_site"):
			return 1
		case is("historic", "ruins", "tomb"):
			return 0.8
		}
	case "monumento":
		if is("historic", "*") {
			return 1
		}
	case "culto":
		if is("amenity", "place_of_worship") || is("historic", "church", "monastery") {
			return 1
		}
	case "archivio":
		if library {
			return 1
		}
		return 0.2
	}
	return 0.5
}

// sameKind: close enough in kind to accept a match without the name.
func sameKind(kind string, fit float64) bool {
	return fit >= 0.9 && (kind == "museo" || kind == "archivio" || kind == "archeologia")
}

// Cand is one possible MiC–OSM pair.
type Cand struct {
	MIC  int // index of the MiC place
	OSM  int // index of the OSM object
	Dist float64
	Sim  float64
	// Specific: the names share a word that identifies the place.
	Specific bool
	Fit      float64
	Type     string
	Score    float64
}

// Limits are the distances of Classify, in metres.
type Limits struct{ Near, Match, SameKind float64 }

// Classify returns the match type, or "" when the pair is not a match.
// noName: the OSM object has no name.
func Classify(c Cand, kind string, noName, approx bool, l Limits) string {
	need := minSimilarity
	if c.Fit < 0.8 { // a church or a theatre for a museum: only with a clear name
		need = otherKindSimilarity
	}
	switch {
	case c.Sim >= need && c.Dist <= l.Near:
		return "near"
	case c.Sim >= strongSimilarity && c.Specific && c.Dist <= l.Match:
		return "name"
	case !approx && sameKind(kind, c.Fit) && c.Dist <= l.SameKind && (noName || c.Sim >= weakSimilarity):
		return "probable"
	}
	return ""
}

// ScorePair combines name, distance and kind into one score.
func ScorePair(c Cand, l Limits) float64 {
	s := 0.65*c.Sim + 0.2*c.Fit
	if c.Dist < l.Near {
		s += 0.1 + 0.05*(1-c.Dist/l.Near)
	} else {
		s += 0.1 * math.Max(0, 1-c.Dist/l.Match)
	}
	return pyval.Round(s, 4)
}

// ---- tags ------------------------------------------------------------------

// Diff maps each key that is not identical to [mic_value, osm_value, state].
// States: missing, conflict, equiv, old (not counted: the MiC record is old)
// and info (not counted: the two values cannot be compared).
type Diff map[string][3]any

// osmKeys are the OSM keys that can hold each contact.
var osmKeys = map[string][]string{
	"website": {"website", "contact:website", "url"},
	"phone":   {"phone", "contact:phone", "contact:mobile"},
	"email":   {"email", "contact:email"},
}

func normURL(s string) string {
	u, err := url.Parse(strings.ToLower(strings.TrimSpace(s)))
	if err != nil {
		return s
	}
	return strings.TrimPrefix(u.Host, "www.") + strings.TrimRight(u.Path, "/")
}

// RecordDate is when the MiC record was last edited.
func RecordDate(m Tags) time.Time {
	s, _ := m["@modificato"].(string)
	t, _ := time.Parse("2006-01-02", s)
	return t
}

// TagCheck compares the MiC tags with the OSM tags and returns the status
// ("ok", "missing" or "conflict") and the differences. nameSim is the
// similarity of the names.
func TagCheck(m, osm Tags, nameSim float64, now time.Time) (string, Diff) {
	diff := Diff{}
	old := now.Sub(RecordDate(m)) > contactMaxAge
	for k, mv := range m {
		if strings.HasPrefix(k, "@") || strings.HasPrefix(k, "addr:") || pyval.Empty(mv) {
			continue
		}
		v := pyval.Str(mv)
		keys := osmKeys[k]
		if keys == nil {
			keys = []string{k}
		}
		var ov any
		for _, ok := range keys {
			if x := osm[ok]; !pyval.Empty(x) {
				ov = x
				break
			}
		}
		state := ""
		contact := osmKeys[k] != nil || k == "opening_hours"
		if ov == nil {
			state = "missing"
		} else if o := pyval.Str(ov); o != v {
			state = compare(k, v, o, osm, nameSim)
		}
		if contact && old && (state == "missing" || state == "conflict") {
			state = "old"
		}
		if state != "" {
			diff[k] = [3]any{mv, ov, state}
		}
	}
	status := "ok"
	for _, d := range diff {
		switch d[2] {
		case "conflict":
			return "conflict", diff
		case "missing":
			status = "missing"
		}
	}
	return status, diff
}

func compare(k, v, o string, osm Tags, nameSim float64) string {
	any := func(eq func(string) bool) string {
		for _, x := range strings.Split(o, ";") {
			if eq(strings.TrimSpace(x)) {
				return "equiv"
			}
		}
		return "conflict"
	}
	switch k {
	case "name":
		if nameSim >= minSimilarity {
			return "equiv"
		}
		return "conflict"
	case "tourism":
		if o == "gallery" || !pyval.Empty(osm["museum"]) {
			return "equiv"
		}
		return "conflict"
	case "historic":
		return "equiv" // ruins, tomb, city_gate...: more specific, not wrong
	case "amenity":
		if v == "archive" && osm["office"] == "archive" {
			return "equiv"
		}
		return "info" // the building can have another main use
	case "website":
		return any(func(x string) bool { return normURL(x) == normURL(v) })
	case "phone":
		return any(func(x string) bool { return mic.Phone(x) == v })
	case "email":
		return any(func(x string) bool { return strings.EqualFold(x, v) })
	case "opening_hours":
		a, okA := mic.NormalizeHours(v)
		b, okB := mic.NormalizeHours(o)
		switch {
		case !okA || !okB:
			return "info"
		case a == b:
			return "equiv"
		}
	}
	return "conflict"
}

// names are the OSM names of an object.
func names(osm Tags) [][]string {
	var out [][]string
	for _, k := range []string{"name", "name:it", "official_name", "alt_name", "old_name", "short_name", "museum:name"} {
		if v, _ := osm[k].(string); v != "" {
			for _, x := range strings.Split(v, ";") {
				if w := Words(x); len(w) > 0 {
					out = append(out, w)
				}
			}
		}
	}
	return out
}

func sortCands(c []*Cand) {
	sort.SliceStable(c, func(i, j int) bool {
		if c[i].Score != c[j].Score {
			return c[i].Score > c[j].Score
		}
		return c[i].Dist < c[j].Dist
	})
}
