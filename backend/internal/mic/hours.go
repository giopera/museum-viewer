package mic

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
)

var dayNames = map[string]int{"lunedì": 0, "martedì": 1, "mercoledì": 2, "giovedì": 3, "venerdì": 4, "sabato": 5, "domenica": 6}
var osmDays = []string{"Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"}

var (
	dayEntry = regexp.MustCompile(`^(\S+) \(([^()]*)\)$`)
	oneRange = regexp.MustCompile(`^(\d{1,2})[:.](\d{2}),(\d{1,2})[:.](\d{2})$`)
	dashed   = regexp.MustCompile(`^(\d{1,2})[:.](\d{2})\s*-\s*(\d{1,2})[:.](\d{2})$`)
	osmRule  = regexp.MustCompile(`^((?:(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?,?)+)?\s*(off|closed|\d{1,2}:\d{2}-\d{1,2}:\d{2}(?:,\s?\d{1,2}:\d{2}-\d{1,2}:\d{2})*)$`)
)

func span(m []string) string {
	h := func(hh, mm string) string { return fmt.Sprintf("%02s:%s", hh, mm) }
	a, b := h(m[1], m[2]), h(m[3], m[4])
	if a > "24:00" || b > "24:00" || a >= b {
		return ""
	}
	return a + "-" + b
}

// OpeningHours turns "Lunedì (10:00,18:00)|Martedì (10:00-13:00,15:00-18:00)"
// into the OSM syntax ("Mo 10:00-18:00; Tu 10:00-13:00,15:00-18:00"). It
// returns "" when a day has anything else ("su prenotazione").
func OpeningHours(s string) string {
	var week [7]string
	n := 0
	for _, part := range strings.Split(s, "|") {
		m := dayEntry.FindStringSubmatch(strings.TrimSpace(part))
		if m == nil {
			return ""
		}
		day, ok := dayNames[strings.ToLower(m[1])]
		if !ok || week[day] != "" {
			return ""
		}
		var spans []string
		if r := oneRange.FindStringSubmatch(strings.ReplaceAll(m[2], " ", "")); r != nil {
			spans = []string{span(r)}
		} else {
			for _, x := range strings.Split(m[2], ",") {
				r := dashed.FindStringSubmatch(strings.TrimSpace(x))
				if r == nil {
					return ""
				}
				spans = append(spans, span(r))
			}
		}
		for _, x := range spans {
			if x == "" {
				return ""
			}
		}
		sort.Strings(spans)
		week[day] = strings.Join(spans, ",")
		n++
	}
	if n == 0 {
		return ""
	}
	return formatWeek(week)
}

func formatWeek(week [7]string) string {
	var rules []string
	for i := 0; i < 7; i++ {
		if week[i] == "" {
			continue
		}
		j := i
		for j < 6 && week[j+1] == week[i] {
			j++
		}
		days := osmDays[i]
		if j > i+1 {
			days += "-" + osmDays[j]
		} else if j == i+1 {
			days += "," + osmDays[j]
		}
		rules = append(rules, days+" "+week[i])
		i = j
	}
	return strings.Join(rules, "; ")
}

// NormalizeHours rewrites a plain weekly opening_hours value in one form, so
// that two values can be compared. ok is false for anything richer (seasons,
// holidays, comments).
func NormalizeHours(s string) (norm string, ok bool) {
	var week [7]string
	s = strings.NewReplacer("; PH off", "", ";PH off", "", ", ", ",").Replace(strings.TrimSpace(s))
	for _, rule := range strings.Split(s, ";") {
		rule = strings.TrimSpace(rule)
		if rule == "" {
			continue
		}
		m := osmRule.FindStringSubmatch(rule)
		if m == nil {
			return "", false
		}
		value := m[2]
		if value == "off" || value == "closed" {
			value = ""
		}
		if m[1] == "" {
			for i := range week {
				week[i] = value
			}
			continue
		}
		for _, d := range strings.Split(strings.Trim(m[1], ", "), ",") {
			a, b, ranged := strings.Cut(d, "-")
			i := index(osmDays, a)
			week[i] = value
			if ranged {
				for j := index(osmDays, b); i != j; {
					i = (i + 1) % 7
					week[i] = value
				}
			}
		}
	}
	norm = formatWeek(week)
	return norm, norm != ""
}

func index(list []string, s string) int {
	for i, x := range list {
		if x == s {
			return i
		}
	}
	return 0
}
