package mic

import (
	"strings"
	"testing"
)

const sample = `{"@graph": [
 {"@id": "a/1", "@type": "clvapit:Address", "clvapit:fullAddress": "via Farini 32/a - Parma", "clvapit:postCode": "43121",
  "clvapit:hasCity": {"@id": "City/Parma"}, "clvapit:hasProvince": {"@id": "Province/Parma"}},
 {"@id": "City/Parma", "@type": ["clvapit:City", "clvapit:Feature"], "l0:name": "Parma"},
 {"@id": "Province/Parma", "@type": ["clvapit:Feature", "clvapit:Province"], "l0:name": "Parma"},
 {"@id": "s/1", "@type": "cis:Site", "cis:siteAddress": {"@id": "a/1"}},
 {"@id": "p/1", "@type": "cis:CulturalInstituteOrSite", "l0:identifier": "DBUnico.1", "dc:type": "Museo, Galleria e/o raccolta",
  "cis:institutionalCISName": {"@language": "it", "@value": "APE  Parma Museo"}, "geo:lat": "44.80", "geo:long": "10.32",
  "cis:hasSite": {"@id": "s/1"}, "smapit:hasOnlineContactPoint": [{"@id": "x/OnlineContactPoint/Biglietteria/9"}, {"@id": "x/OnlineContactPoint/9"}],
  "accessCondition:hasAccessCondition": [{"@id": "x/Booking/None"}, {"@id": "x/Orari_di_apertura_1"}, {"@id": "x/Orari_di_apertura_biglietteria_1"}]},
 {"@id": "x/OnlineContactPoint/9", "@type": "smapit:OnlineContactPoint", "smapit:hasWebSite": {"@id": "w/1"}, "smapit:hasTelephone": {"@id": "t/1"}},
 {"@id": "w/1", "@type": "smapit:WebSite", "smapit:URL": "www.apeparmamuseo.it"},
 {"@id": "t/1", "@type": "smapit:Telephone", "smapit:telephoneNumber": "0521/2034; 0521 203413"},
 {"@id": "x/Orari_di_apertura_1", "@type": "accessCondition:OpeningHoursSpecification", "l0:description": {"@value": "Sabato (10:30,17:30)|Domenica (10:30,17:30)"}},
 {"@id": "p/1.rdf", "@type": "http://purl.org/net/provenance/ns#DataItem", "foaf:primaryTopic": {"@id": "p/1"}, "owl:versionInfo": "Pubblicato", "dcterms:modified": {"@value": "2026-01-02 10:00:00"}},
 {"@id": "p/2", "@type": "cis:CulturalInstituteOrSite", "l0:identifier": "DBUnico.2", "dc:type": "Altro", "cis:institutionalCISName": "Bozza"},
 {"@id": "p/2.rdf", "@type": "http://purl.org/net/provenance/ns#DataItem", "foaf:primaryTopic": {"@id": "p/2"}, "owl:versionInfo": "Bozza"},
 {"@id": "p/3", "@type": "cis:CulturalInstituteOrSite", "l0:identifier": "DBUnico.3", "dc:type": "Archivio di Stato", "cis:institutionalCISName": "Archivio", "geo:lat": "-0.0006", "geo:long": "0.01"}
], "@context": {}}`

func TestParse(t *testing.T) {
	places, err := Parse(strings.NewReader(sample))
	if err != nil || len(places) != 2 {
		t.Fatal(places, err)
	}
	p := places[0]
	want := map[string]any{"name": "APE Parma Museo", "tourism": "museum", "@tipo": "Museo, Galleria e/o raccolta", "@indirizzo": "via Farini 32/a",
		"addr:city": "Parma", "addr:postcode": "43121", "@provincia": "Parma", "website": "http://www.apeparmamuseo.it",
		"phone": "+39 05212034", "opening_hours": "Sa,Su 10:30-17:30", "@modificato": "2026-01-02"}
	if p.Ref != "1" || p.Kind != "museo" || !p.HasGeom || p.Lon != 10.32 || len(p.Tags) != len(want) {
		t.Errorf("%+v", p)
	}
	for k, v := range want {
		if p.Tags[k] != v {
			t.Errorf("%s = %v, want %v", k, p.Tags[k], v)
		}
	}
	if places[1].HasGeom || places[1].Kind != "archivio" {
		t.Errorf("position outside Italy: %+v", places[1])
	}
	if _, err := Parse(strings.NewReader(sample[:len(sample)/2])); err == nil {
		t.Error("a truncated file must be refused")
	}
}

func TestCleaning(t *testing.T) {
	for in, want := range map[string]string{"+39 0105577950": "+39 0105577950", "0039 010 5577950": "+39 0105577950",
		"-329 0254513": "+39 3290254513", "390918431606": "+39 0918431606", "n.d.": "", "": ""} {
		if got := Phone(in); got != want {
			t.Errorf("Phone(%q) = %q, want %q", in, got, want)
		}
	}
	for in, want := range map[string]string{"3317468896": "", "http://www.a.it": "http://www.a.it", "www.a.it": "http://www.a.it", "a b.it": ""} {
		if got := Website(in); got != want {
			t.Errorf("Website(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestOpeningHours(t *testing.T) {
	for in, want := range map[string]string{
		"Lunedì (10:00-13:30,14:00-17:30)|Martedì (9:00 - 12:00,15:00 - 18:00)": "Mo 10:00-13:30,14:00-17:30; Tu 09:00-12:00,15:00-18:00",
		"Mercoledì (10:30,18:30)|Giovedì (10:30,18:30)|Venerdì (10:30,18:30)":   "We-Fr 10:30-18:30",
		"Lunedì (su prenotazione)": "", "": "", "Lunedì (18:00,10:00)": "",
	} {
		if got := OpeningHours(in); got != want {
			t.Errorf("OpeningHours(%q) = %q, want %q", in, got, want)
		}
	}
	for in, want := range map[string]string{"Mo,Tu,We 10:00-18:00": "Mo-We 10:00-18:00", "10:00-18:00; Mo off": "Tu-Su 10:00-18:00",
		"Sa-Mo 09:00-12:00, 15:00-18:00": "Mo 09:00-12:00,15:00-18:00; Sa,Su 09:00-12:00,15:00-18:00", "Apr-Oct: 10:00-18:00": "", "24/7": ""} {
		if got, _ := NormalizeHours(in); got != want {
			t.Errorf("NormalizeHours(%q) = %q, want %q", in, got, want)
		}
	}
}
