// Package mic reads the "Luoghi della cultura" open data of the Ministero
// della Cultura (DBUnico 2.0): museums, archaeological areas, monuments,
// churches, archives and libraries, state-run or not.
//
// The file is JSON-LD: one flat list of nodes that refer to each other by @id.
// It is read as a stream, keeping only the nodes and properties used here.
package mic

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/mail"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Place is one cultural place of the MiC list.
type Place struct {
	Ref      string // DBUnico number
	Kind     string // see Kinds
	Lon, Lat float64
	HasGeom  bool
	Approx   bool           // position shared by several places: a town centre, not the place
	Tags     map[string]any // OSM-style tags, plus "@..." keys for what has no OSM tag
}

// vals are the values of a JSON-LD property, whatever its form: a string, a
// number, {"@id": ...}, {"@value": ...} or a list of those.
type vals []string

func (v *vals) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if len(b) == 0 {
		return nil
	}
	switch b[0] {
	case '[':
		var list []json.RawMessage
		if err := json.Unmarshal(b, &list); err != nil {
			return err
		}
		for _, x := range list {
			if err := v.UnmarshalJSON(x); err != nil {
				return err
			}
		}
	case '{':
		var o struct {
			ID    string          `json:"@id"`
			Value json.RawMessage `json:"@value"`
		}
		if err := json.Unmarshal(b, &o); err != nil {
			return err
		}
		if o.Value != nil {
			return v.UnmarshalJSON(o.Value)
		}
		*v = append(*v, o.ID)
	case '"':
		var s string
		if err := json.Unmarshal(b, &s); err != nil {
			return err
		}
		*v = append(*v, strings.TrimSpace(s))
	case 'n': // null
	default:
		*v = append(*v, string(b))
	}
	return nil
}

func (v vals) first() string {
	if len(v) == 0 {
		return ""
	}
	return v[0]
}

func (v vals) has(s string) bool {
	for _, x := range v {
		if x == s {
			return true
		}
	}
	return false
}

type node struct {
	ID         string `json:"@id"`
	Type       vals   `json:"@type"`
	Identifier vals   `json:"l0:identifier"`
	Name       vals   `json:"cis:institutionalCISName"`
	DCType     vals   `json:"dc:type"`
	Lat        vals   `json:"geo:lat"`
	Long       vals   `json:"geo:long"`
	Site       vals   `json:"cis:hasSite"`
	Desc       vals   `json:"l0:description"`
	Access     vals   `json:"accessCondition:hasAccessCondition"`
	Contacts   vals   `json:"smapit:hasOnlineContactPoint"`
	// cis:Site, clvapit:Address and what they refer to
	Address  vals `json:"cis:siteAddress"`
	Full     vals `json:"clvapit:fullAddress"`
	PostCode vals `json:"clvapit:postCode"`
	City     vals `json:"clvapit:hasCity"`
	Province vals `json:"clvapit:hasProvince"`
	Region   vals `json:"clvapit:hasRegion"`
	L0Name   vals `json:"l0:name"`
	// contacts
	WebSite vals `json:"smapit:hasWebSite"`
	Phone   vals `json:"smapit:hasTelephone"`
	Email   vals `json:"smapit:hasEmail"`
	URL     vals `json:"smapit:URL"`
	Number  vals `json:"smapit:telephoneNumber"`
	Addr    vals `json:"smapit:emailAddress"`
	// record metadata
	Topic    vals `json:"foaf:primaryTopic"`
	Modified vals `json:"dcterms:modified"`
	State    vals `json:"owl:versionInfo"`
	Source   vals `json:"dc:source"`
}

const placeType = "cis:CulturalInstituteOrSite"

// Types whose nodes are needed to describe a place.
var usedTypes = map[string]bool{
	placeType: true, "cis:Site": true, "clvapit:Address": true, "clvapit:City": true, "clvapit:Province": true,
	"clvapit:Region": true, "accessCondition:OpeningHoursSpecification": true, "smapit:OnlineContactPoint": true,
	"smapit:WebSite": true, "smapit:Telephone": true, "smapit:Email": true,
	"http://purl.org/net/provenance/ns#DataItem": true,
}

// Kinds are the groups of MiC categories shown on the map.
var Kinds = []string{"museo", "archeologia", "monumento", "culto", "archivio", "altro"}

var kindOf = map[string]string{
	"Museo, Galleria e/o raccolta": "museo",
	"Area Archeologica":            "archeologia", "Parco Archeologico": "archeologia",
	"Chiesa o edificio di culto":                       "culto",
	"Villa o Palazzo di interesse storico o artistico": "monumento", "Architettura Civile": "monumento",
	"Monumento": "monumento", "Architettura Fortificata": "monumento", "Monumento Funerario": "monumento",
	"Monumento di Archeologia Industriale": "monumento",
	"Archivio di Stato":                    "archivio", "Archivio": "archivio", "Biblioteca Statale": "archivio", "Biblioteca": "archivio",
}

// Kind gives the group of a MiC category.
func Kind(category string) string {
	if k := kindOf[category]; k != "" {
		return k
	}
	return "altro"
}

// mainTag is the OSM tag of the categories that have an unambiguous one. A
// church or a palace can be tagged in many correct ways, so nothing is
// expected for those.
var mainTag = map[string][2]string{
	"Museo, Galleria e/o raccolta": {"tourism", "museum"},
	"Area Archeologica":            {"historic", "archaeological_site"},
	"Parco Archeologico":           {"historic", "archaeological_site"},
	"Biblioteca Statale":           {"amenity", "library"},
	"Biblioteca":                   {"amenity", "library"},
	"Archivio di Stato":            {"amenity", "archive"},
	"Archivio":                     {"amenity", "archive"},
}

// Bounds of Italy, to discard typing errors in the coordinates.
const minLon, minLat, maxLon, maxLat = 6.5, 35.2, 18.8, 47.2

// Places at exactly the same position as this many others are considered to
// have only an approximate one.
const sharedPosition = 5

// Parse reads the JSON-LD file. It returns the published places in the order
// of the file.
func Parse(r io.Reader) ([]Place, error) {
	dec := json.NewDecoder(r)
	// {"@graph": [ ... ], "@context": {...}}
	for {
		t, err := dec.Token()
		if err != nil {
			return nil, fmt.Errorf("no @graph in the file: %w", err)
		}
		if s, ok := t.(string); ok && s == "@graph" {
			break
		}
	}
	if t, err := dec.Token(); err != nil || t != json.Delim('[') {
		return nil, fmt.Errorf("@graph is not a list (%v)", err)
	}
	ix := map[string]*node{}
	meta := map[string]*node{} // place @id -> record metadata
	var places []*node
	for dec.More() {
		var n node
		if err := dec.Decode(&n); err != nil {
			return nil, err
		}
		used := false
		for _, t := range n.Type {
			used = used || usedTypes[t]
		}
		switch {
		case !used:
		case n.Topic.first() != "":
			meta[n.Topic.first()] = &n
		default:
			ix[n.ID] = &n
			if n.Type.has(placeType) {
				places = append(places, &n)
			}
		}
	}
	if _, err := dec.Token(); err != nil { // "]": a truncated download fails here
		return nil, err
	}

	var out []Place
	at := map[[2]float64]int{}
	for _, n := range places {
		m := meta[n.ID]
		if m != nil && m.State.first() != "" && m.State.first() != "Pubblicato" {
			continue // drafts
		}
		p, ok := build(ix, n, m)
		if !ok {
			continue
		}
		if p.HasGeom {
			at[[2]float64{p.Lon, p.Lat}]++
		}
		out = append(out, p)
	}
	for i := range out {
		out[i].Approx = out[i].HasGeom && at[[2]float64{out[i].Lon, out[i].Lat}] >= sharedPosition
		if out[i].Approx {
			out[i].Tags["@posizione"] = "approssimata"
		}
	}
	return out, nil
}

func build(ix map[string]*node, n, meta *node) (Place, bool) {
	ref := strings.TrimPrefix(n.Identifier.first(), "DBUnico.")
	name := strings.Join(strings.Fields(n.Name.first()), " ")
	if ref == "" || name == "" {
		return Place{}, false
	}
	category := n.DCType.first()
	p := Place{Ref: ref, Kind: Kind(category), Tags: map[string]any{"name": name, "@tipo": category}}
	set := func(k, v string) {
		if v != "" {
			p.Tags[k] = v
		}
	}
	if t, ok := mainTag[category]; ok {
		set(t[0], t[1])
	}
	get := func(id string) *node {
		if x := ix[id]; x != nil {
			return x
		}
		return &node{}
	}
	lat, err1 := strconv.ParseFloat(n.Lat.first(), 64)
	lon, err2 := strconv.ParseFloat(n.Long.first(), 64)
	if err1 == nil && err2 == nil && lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat {
		p.Lon, p.Lat, p.HasGeom = lon, lat, true
	}

	a := get(get(n.Site.first()).Address.first())
	city := get(a.City.first()).L0Name.first()
	// "via Farini 32/a - Parma": the city has its own field.
	set("@indirizzo", strings.Trim(strings.TrimSuffix(a.Full.first(), city), " -,"))
	set("addr:city", city)
	set("addr:postcode", a.PostCode.first())
	set("@provincia", get(a.Province.first()).L0Name.first())
	set("@regione", get(a.Region.first()).L0Name.first())

	for _, id := range n.Contacts {
		if strings.Contains(id, "/OnlineContactPoint/Biglietteria/") {
			continue // the ticket office, often an external service
		}
		c := get(id)
		for _, w := range c.WebSite {
			if p.Tags["website"] == nil {
				set("website", Website(get(w).URL.first()))
			}
		}
		for _, w := range c.Phone {
			if p.Tags["phone"] == nil {
				set("phone", Phone(get(w).Number.first()))
			}
		}
		for _, w := range c.Email {
			if p.Tags["email"] == nil {
				set("email", Email(get(w).Addr.first()))
			}
		}
	}
	for _, id := range n.Access {
		if i := strings.LastIndex(id, "/"); strings.HasPrefix(id[i+1:], "Orari_di_apertura_") &&
			!strings.HasPrefix(id[i+1:], "Orari_di_apertura_biglietteria") {
			raw := get(id).Desc.first()
			if oh := OpeningHours(raw); oh != "" {
				set("opening_hours", oh)
			} else {
				set("@orari", strings.ReplaceAll(raw, "|", "; "))
			}
		}
	}
	set("@descrizione", n.Desc.first())
	if meta != nil {
		set("@fonte", meta.Source.first())
		if d := meta.Modified.first(); len(d) >= 10 {
			set("@modificato", d[:10])
		}
	}
	return p, true
}

// Website returns a clean http(s) URL, or "" (the field also holds phone
// numbers and notes).
func Website(s string) string {
	s = strings.TrimSpace(s)
	if s == "" || strings.ContainsAny(s, " ;,") {
		return ""
	}
	if !strings.HasPrefix(strings.ToLower(s), "http") {
		s = "http://" + s
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || !strings.Contains(u.Hostname(), ".") ||
		!regexp.MustCompile(`\.[a-zA-Z]{2,}$`).MatchString(u.Hostname()) {
		return ""
	}
	if strings.HasPrefix(u.Hostname(), "ticket") || strings.HasPrefix(u.Hostname(), "bigliett") {
		return "" // a ticket shop, not the site of the place
	}
	return s
}

// Email returns a plain address, or "".
func Email(s string) string {
	s = strings.TrimSpace(strings.TrimPrefix(s, "mailto:"))
	if a, err := mail.ParseAddress(s); err != nil || a.Address != s {
		return ""
	}
	return s
}

var phoneSplit = regexp.MustCompile(`[;,]|\s/\s|\s-\s`)

// Phone returns the first number in the international form (+39 0105577950), or "".
func Phone(s string) string {
	s = strings.TrimSpace(s)
	digits := ""
	for _, r := range phoneSplit.Split(s, 2)[0] {
		if r >= '0' && r <= '9' {
			digits += string(r)
		}
	}
	if strings.HasPrefix(digits, "00") {
		digits = digits[2:]
	}
	// Italian numbers start with 0 (landline), 3 (mobile) or 8 (toll free), so
	// "39" at the start of a long number is the country code.
	if strings.HasPrefix(digits, "39") && len(digits) > 10 {
		digits = digits[2:]
	}
	if len(digits) < 6 || len(digits) > 11 || !strings.ContainsRune("038", rune(digits[0])) {
		return ""
	}
	return "+39 " + digits
}
