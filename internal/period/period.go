// Package period interprets date-only ranges without converting work dates
// between time zones. All ranges include both endpoints.
package period

import (
	"errors"
	"fmt"
	"time"
)

const MonthLayout = "2006-01"

type Filter struct {
	Week  string `json:"week"`
	Month string `json:"month"`
	From  string `json:"from"`
	To    string `json:"to"`
}

type Range struct {
	From string
	To   string
}

func parse(value, layout string) (time.Time, error) {
	d, err := time.Parse(layout, value)
	if err != nil || d.Year() == 0 {
		example := "YYYY-MM-DD"
		if layout == MonthLayout {
			example = "YYYY-MM"
		}
		return time.Time{}, fmt.Errorf("invalid date %q, expected %s", value, example)
	}
	return d, nil
}

func (f Filter) Bounds() (Range, error) {
	switch {
	case f.Week != "" && f.Month == "" && f.From == "" && f.To == "":
		day, err := parse(f.Week, time.DateOnly)
		if err != nil {
			return Range{}, err
		}
		daysSinceMonday := (int(day.Weekday()) + 6) % 7
		monday := day.AddDate(0, 0, -daysSinceMonday)
		sunday := monday.AddDate(0, 0, 6)
		if sunday.Year() > 9999 {
			return Range{}, errors.New("week ends outside the supported calendar")
		}
		return Range{monday.Format(time.DateOnly), sunday.Format(time.DateOnly)}, nil
	case f.Month != "" && f.Week == "" && f.From == "" && f.To == "":
		first, err := parse(f.Month, MonthLayout)
		if err != nil {
			return Range{}, err
		}
		return Range{first.Format(time.DateOnly), first.AddDate(0, 1, -1).Format(time.DateOnly)}, nil
	case f.Week == "" && f.Month == "" && f.From != "" && f.To != "":
		for _, d := range []string{f.From, f.To} {
			if _, err := parse(d, time.DateOnly); err != nil {
				return Range{}, err
			}
		}
		if f.From > f.To {
			return Range{}, errors.New("from must be on or before to")
		}
		return Range{f.From, f.To}, nil
	default:
		return Range{}, errors.New("select one week (YYYY-MM-DD), month (YYYY-MM), or both from and to (YYYY-MM-DD)")
	}
}
