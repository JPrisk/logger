package entries

import (
	"context"
	"net/http"
	"net/url"
	"strconv"

	"go.laravel.com/db"
	"go.laravel.com/web"

	"timelog/actions"
	"timelog/internal/api"
	"timelog/internal/period"
	"timelog/models"
)

func Index(r *web.Request) *web.Response {
	f, err := Filters(r, false)
	if err != nil {
		return web.Fail(err)
	}
	return web.StreamJSON(models.Entries(r, models.CurrentUser(r), f))
}

// Reject ambiguous or mistyped filters instead of silently widening a report.
func Filters(r *web.Request, requirePeriod bool) (models.EntryFilter, error) {
	var f models.EntryFilter
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return f, web.Errorf(http.StatusUnprocessableEntity, "Invalid query string.")
	}
	for name, values := range q {
		if len(values) != 1 || values[0] == "" {
			return f, web.Errorf(http.StatusUnprocessableEntity, "Provide one value for %s.", name)
		}
		switch name {
		case "from", "to", "week", "month":
		case "project_id", "user_id":
			id, err := strconv.ParseInt(values[0], 10, 64)
			if err != nil || id <= 0 {
				return f, web.Errorf(http.StatusUnprocessableEntity, "Invalid %s.", name)
			}
			if name == "project_id" {
				f.ProjectID = id
			} else {
				f.UserID = id
			}
		default:
			return f, web.Errorf(http.StatusUnprocessableEntity, "Unsupported filter %q.", name)
		}
	}
	dates := period.Filter{Week: q.Get("week"), Month: q.Get("month"), From: q.Get("from"), To: q.Get("to")}
	if requirePeriod || dates != (period.Filter{}) {
		f.Range, err = dates.Bounds()
		if err != nil {
			return f, web.Errorf(http.StatusUnprocessableEntity, "%s", err)
		}
	}
	return f, nil
}

func Show(r *web.Request) *web.Response {
	id, err := r.PathInt("entry")
	if err != nil {
		return web.Fail(err)
	}
	entry, err := models.FindEntry(r, models.CurrentUser(r), id)
	if err != nil {
		return web.Fail(err)
	}
	return web.JSON(entry)
}

func Store(r *web.Request) *web.Response {
	f, err := r.Validate[actions.NewEntry]()
	if err != nil {
		return web.Fail(err)
	}
	entry, err := actions.Write(r, func(ctx context.Context, actor *models.User) (api.Entry, error) {
		return actions.CreateEntry(ctx, actor, f)
	})
	if err != nil {
		return web.Fail(err)
	}
	return web.Created(entry)
}

func Update(r *web.Request) *web.Response {
	id, err := r.PathInt("entry")
	if err != nil {
		return web.Fail(err)
	}
	f, err := r.Validate[actions.EditEntry]()
	if err != nil {
		return web.Fail(err)
	}
	entry, err := actions.Write(r, func(ctx context.Context, actor *models.User) (api.Entry, error) {
		return actions.UpdateEntry(ctx, actor, id, f)
	})
	if err != nil {
		return web.Fail(err)
	}
	return web.JSON(entry)
}

func Destroy(r *web.Request) *web.Response {
	id, err := r.PathInt("entry")
	if err != nil {
		return web.Fail(err)
	}
	_, err = actions.Write(r, func(ctx context.Context, actor *models.User) (struct{}, error) {
		if _, err := actions.Editable(ctx, actor, id); err != nil {
			return struct{}{}, err
		}
		_, err := db.Exec(ctx, "delete from entries where tenant_id=? and id=?", actor.TenantID, id)
		return struct{}{}, err
	})
	if err != nil {
		return web.Fail(err)
	}
	return web.NoContent()
}
