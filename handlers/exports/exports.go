package exports

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
	"unicode"

	"go.laravel.com/web"

	"timelog/handlers/entries"
	"timelog/models"
)

func Show(r *web.Request) *web.Response {
	f, err := entries.Filters(r, true)
	if err != nil {
		return web.Fail(err)
	}
	rows := models.Entries(r, models.CurrentUser(r), f)
	name := fmt.Sprintf("timelog-%s-%s.csv", f.Range.From, f.Range.To)
	return web.StreamDownload(name, func(w io.Writer) error {
		out := csv.NewWriter(w)
		if err := out.Write([]string{
			"entry_id", "date", "project_id", "project", "user_id", "user", "email",
			"minutes", "hours", "description", "comments", "closed", "created_at", "updated_at",
		}); err != nil {
			return err
		}
		for e, err := range rows {
			if err != nil {
				return err
			}
			comments := "[]"
			if len(e.Comments) > 0 {
				data, err := json.Marshal(e.Comments)
				if err != nil {
					return err
				}
				comments = string(data)
			}
			if err := out.Write([]string{
				strconv.FormatInt(e.ID, 10), e.Date, strconv.FormatInt(e.ProjectID, 10), cell(e.Project),
				strconv.FormatInt(e.UserID, 10), cell(e.User), cell(e.Email), strconv.Itoa(e.Minutes),
				fmt.Sprintf("%.2f", float64(e.Minutes)/60), cell(e.Description), comments,
				strconv.FormatBool(e.Closed), e.CreatedAt.UTC().Format(time.RFC3339Nano), e.UpdatedAt.UTC().Format(time.RFC3339Nano),
			}); err != nil {
				return err
			}
		}
		out.Flush()
		return out.Error()
	}).WithHeader("Content-Type", "text/csv; charset=utf-8")
}

// Treat untrusted spreadsheet formulas as literal text. CSV quoting alone
// only separates columns.
func cell(s string) string {
	trimmed := strings.TrimLeftFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) || r == '\ufeff' })
	if strings.IndexAny(trimmed, "=+-@＝＋－＠") == 0 {
		return "'" + s
	}
	return s
}
