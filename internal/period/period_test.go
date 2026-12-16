package period

import "testing"

func TestCalendarBoundaries(t *testing.T) {
	for _, tc := range []struct {
		f        Filter
		from, to string
	}{
		{Filter{Week: "2026-12-28"}, "2026-12-28", "2027-01-03"},
		{Filter{Week: "2027-01-03"}, "2026-12-28", "2027-01-03"},
		{Filter{Month: "2024-02"}, "2024-02-01", "2024-02-29"},
		{Filter{Month: "2026-02"}, "2026-02-01", "2026-02-28"},
		{Filter{Month: "2026-12"}, "2026-12-01", "2026-12-31"},
		{Filter{From: "2026-12-31", To: "2027-01-01"}, "2026-12-31", "2027-01-01"},
	} {
		got, err := tc.f.Bounds()
		if err != nil || got != (Range{tc.from, tc.to}) {
			t.Errorf("%+v got %+v, %v", tc.f, got, err)
		}
	}
	for _, f := range []Filter{
		{}, {Week: "2026-02-29"}, {Week: "9999-12-31"}, {Month: "2026-5"}, {Month: "0000-01"},
		{From: "2026-02-11"}, {From: "2026-02-11", To: "2026-02-10"},
		{Week: "2026-01-01", Month: "2026-01"}, {Month: "2026-01", From: "2026-01-01", To: "2026-01-31"},
	} {
		if _, err := f.Bounds(); err == nil {
			t.Errorf("accepted invalid period %+v", f)
		}
	}
}
