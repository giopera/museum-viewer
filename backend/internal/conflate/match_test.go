package conflate

import (
	"testing"
	"time"
)

func weights() *Weights {
	w := &Weights{}
	for _, n := range []string{"Museo Stibbert", "Museo civico", "Museo civico archeologico", "Museo diocesano", "Teatro Giotto",
		"Biblioteca comunale", "Chiesa di San Giovanni", "Museo Casa di Giotto", "Museo della miniera", "Villa Mansi"} {
		w.Add(Words(n))
	}
	return w
}

func TestSimilarity(t *testing.T) {
	w := weights()
	cases := []struct {
		a, b, town string
		lo, hi     float64
	}{
		{"Museo \"Stibbert\"", "Museo Stibbert", "Firenze", 1, 1},
		{"Museo dell’Arte Contadina di Marciana", "Museo dell'arte contadina di Marciana", "Marciana", 1, 1},
		{"Museo civico di Pescia", "Museo Civico", "Pescia", 1, 1},
		{"Museo di Benozzo Gozzoli", "BEGO - Museo Bennozzo Gozzoli", "Castelfiorentino", 0.7, 1},
		{"Museo civico", "Museo civico archeologico", "Roma", 0, 0.6},
		{"Museo Stibbert", "Museo della miniera", "Firenze", 0, 0.4},
	}
	for _, c := range cases {
		s, _ := w.Similarity(Words(c.a), Words(c.b), Words(c.town))
		if s < c.lo || s > c.hi+1e-9 {
			t.Errorf("Similarity(%q, %q) = %.2f, want %.2f-%.2f", c.a, c.b, s, c.lo, c.hi)
		}
	}
	if _, specific := w.Similarity(Words("Museo civico di Pescia"), Words("Museo Civico"), Words("Pescia")); specific {
		t.Error("a generic name is not specific")
	}
}

func TestClassify(t *testing.T) {
	l := Limits{Near: 250, Match: 3000, SameKind: 75}
	cases := []struct {
		c              Cand
		noName, approx bool
		want           string
	}{
		{Cand{Sim: 0.6, Fit: 1, Dist: 200}, false, false, "near"},
		{Cand{Sim: 0.6, Fit: 0.5, Dist: 100}, false, false, ""}, // "Museo Casa di Giotto", "Teatro Giotto"
		{Cand{Sim: 0.9, Fit: 0.5, Dist: 100}, false, false, "near"},
		{Cand{Sim: 0.9, Specific: true, Fit: 1, Dist: 2500}, false, false, "name"},
		{Cand{Sim: 1, Fit: 1, Dist: 2500}, false, false, ""}, // "Museo civico" in the next town
		{Cand{Fit: 1, Dist: 60}, true, false, "probable"},
		{Cand{Fit: 1, Dist: 60}, false, false, ""},
		{Cand{Fit: 1, Dist: 20}, false, false, ""}, // another museum next door
		{Cand{Sim: 0.4, Fit: 1, Dist: 60}, false, false, "probable"},
		{Cand{Fit: 1, Dist: 20}, true, true, ""}, // position of the town centre
	}
	for _, c := range cases {
		if got := Classify(c.c, "museo", c.noName, c.approx, l); got != c.want {
			t.Errorf("Classify(%+v) = %q, want %q", c.c, got, c.want)
		}
	}
}

func TestTagCheck(t *testing.T) {
	now := time.Date(2026, 12, 25, 0, 0, 0, 0, time.UTC)
	m := Tags{"name": "Museo Stibbert", "tourism": "museum", "website": "http://www.stibbert.it/", "phone": "+39 055475520",
		"opening_hours": "Mo-We 10:00-14:00; Fr-Su 10:00-18:00", "addr:city": "Firenze", "@tipo": "Museo", "@modificato": "2026-03-01"}
	st, d := TagCheck(m, Tags{"name": "Museo Stibbert", "tourism": "museum", "contact:website": "https://stibbert.it",
		"phone": "+39 055 475520", "opening_hours": "Mo,Tu,We 10:00-14:00; Fr-Su 10:00-18:00; PH off"}, 1, now)
	if st != "ok" || len(d) != 3 || d["website"][2] != "equiv" || d["phone"][2] != "equiv" || d["opening_hours"][2] != "equiv" {
		t.Error("ok", st, d)
	}
	st, d = TagCheck(m, Tags{"name": "Museo Stibbert", "historic": "manor"}, 1, now)
	if st != "missing" || d["tourism"][2] != "missing" || d["website"][2] != "missing" {
		t.Error("missing", st, d)
	}
	st, d = TagCheck(m, Tags{"name": "Altro", "tourism": "attraction", "website": "https://example.org"}, 0, now)
	if st != "conflict" || d["name"][2] != "conflict" || d["tourism"][2] != "conflict" || d["website"][2] != "conflict" {
		t.Error("conflict", st, d)
	}
	// Contacts of old records are shown, not judged.
	m["@modificato"] = "2021-03-01"
	st, d = TagCheck(m, Tags{"name": "Museo Stibbert", "tourism": "museum", "website": "https://example.org"}, 1, now)
	if st != "ok" || d["website"][2] != "old" || d["phone"][2] != "old" {
		t.Error("old", st, d)
	}
}
