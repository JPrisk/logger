package actions

import (
	"context"
	"net/http"
	"time"

	"go.laravel.com/date"
	"go.laravel.com/db"
	"go.laravel.com/validation"
	"go.laravel.com/validation/rule"
	"go.laravel.com/web"

	"timelog/internal/api"
	"timelog/models"
)

type NewEntry struct {
	ProjectID   int64  `json:"project_id"`
	UserID      *int64 `json:"user_id"`
	Date        string `json:"date"`
	Minutes     int    `json:"minutes"`
	Description string `json:"description"`
	Comment     string `json:"comment"`
}

func (f *NewEntry) Rules() validation.Rules {
	return validation.For(f,
		rule.Field(&f.ProjectID, rule.Required, rule.Min(1)),
		rule.Field(&f.UserID, rule.Min(1)),
		rule.Field(&f.Date, rule.Required, rule.DateFormat(time.DateOnly)),
		rule.Field(&f.Minutes, rule.Required, rule.Between(1, 1440)),
		rule.Field(&f.Description, rule.Max(2000)),
		rule.Field(&f.Comment, rule.Max(4000)),
	)
}

type EditEntry struct {
	ProjectID   validation.Sometimes[int64]   `json:"project_id"`
	UserID      validation.Sometimes[int64]   `json:"user_id"`
	Date        validation.Sometimes[string]  `json:"date"`
	Minutes     validation.Sometimes[int]     `json:"minutes"`
	Description validation.Sometimes[*string] `json:"description"`
}

func (f *EditEntry) Rules() validation.Rules {
	return validation.For(f,
		rule.Field(&f.ProjectID, rule.Required, rule.Min(1)),
		rule.Field(&f.UserID, rule.Required, rule.Min(1)),
		rule.Field(&f.Date, rule.Required, rule.DateFormat(time.DateOnly)),
		rule.Field(&f.Minutes, rule.Required, rule.Between(1, 1440)),
		rule.Field(&f.Description, rule.Max(2000)),
	)
}

func CreateEntry(ctx context.Context, actor *models.User, f NewEntry) (api.Entry, error) {
	uid := actor.ID
	if f.UserID != nil {
		uid = *f.UserID
	}
	if err := checkTarget(ctx, actor, uid, f.ProjectID); err != nil {
		return api.Entry{}, err
	}
	if err := checkDate(ctx, actor.TenantID, f.Date); err != nil {
		return api.Entry{}, err
	}
	now := date.Now(ctx).UTC()
	id, err := db.SelectOne[int64](ctx, `insert into entries
		(tenant_id,project_id,user_id,work_date,minutes,description,created_at,updated_at)
		values (?,?,?,?,?,?,?,?) returning id`,
		actor.TenantID, f.ProjectID, uid, f.Date, f.Minutes, f.Description, now, now)
	if err != nil {
		return api.Entry{}, err
	}
	if f.Comment != "" {
		if _, err := insertComment(ctx, actor, id, f.Comment); err != nil {
			return api.Entry{}, err
		}
	}
	return models.FindEntry(ctx, actor, id)
}

func UpdateEntry(ctx context.Context, actor *models.User, id int64, f EditEntry) (api.Entry, error) {
	entry, err := Editable(ctx, actor, id)
	if err != nil {
		return entry, err
	}
	if !f.ProjectID.Present && !f.UserID.Present && !f.Date.Present && !f.Minutes.Present && !f.Description.Present {
		return entry, web.Errorf(http.StatusUnprocessableEntity, "Provide at least one field to update.")
	}
	originalUser := entry.UserID
	if f.ProjectID.Present {
		entry.ProjectID = f.ProjectID.Value
	}
	if f.UserID.Present {
		entry.UserID = f.UserID.Value
	}
	// An admin can still correct the project on historical work after an
	// account was disabled. Only a new owner needs to be active.
	if actor.Role == api.Admin && entry.UserID == originalUser && f.ProjectID.Present {
		if _, err := db.SelectOne[int64](ctx, "select id from projects where tenant_id=? and id=?", actor.TenantID, entry.ProjectID); err != nil {
			return entry, err
		}
	} else if f.ProjectID.Present || entry.UserID != originalUser {
		if err := checkTarget(ctx, actor, entry.UserID, entry.ProjectID); err != nil {
			return entry, err
		}
	}
	if f.Date.Present {
		if err := checkDate(ctx, actor.TenantID, f.Date.Value); err != nil {
			return entry, err
		}
		entry.Date = f.Date.Value
	}
	if f.Minutes.Present {
		entry.Minutes = f.Minutes.Value
	}
	if f.Description.Present {
		entry.Description = ""
		if f.Description.Value != nil {
			entry.Description = *f.Description.Value
		}
	}
	_, err = db.Exec(ctx, `update entries set project_id=?,user_id=?,work_date=?,minutes=?,description=?,updated_at=?
		where tenant_id=? and id=?`, entry.ProjectID, entry.UserID, entry.Date, entry.Minutes, entry.Description, date.Now(ctx).UTC(), actor.TenantID, id)
	if err != nil {
		return entry, err
	}
	return models.FindEntry(ctx, actor, id)
}

func Editable(ctx context.Context, actor *models.User, id int64) (api.Entry, error) {
	entry, err := models.FindEntry(ctx, actor, id)
	if err != nil {
		return entry, err
	}
	if entry.Closed {
		return entry, closedMonthError(entry.Date[:7])
	}
	return entry, nil
}

func closedMonthError(month string) error {
	return web.Errorf(http.StatusConflict, "Month %s is closed. Its entries and comments are locked.", month)
}

func checkDate(ctx context.Context, tenantID int64, workDate string) error {
	day, err := time.Parse(time.DateOnly, workDate)
	if err != nil || day.Year() == 0 {
		return web.Errorf(http.StatusUnprocessableEntity, "Date must be a valid YYYY-MM-DD date.")
	}
	month := workDate[:7]
	closed, err := db.SelectOne[bool](ctx, "select exists (select 1 from closed_months where tenant_id=? and month=?)", tenantID, month)
	if err != nil {
		return err
	}
	if closed {
		return closedMonthError(month)
	}
	return nil
}

func checkTarget(ctx context.Context, actor *models.User, uid, pid int64) error {
	if actor.Role == api.Staff {
		if uid != actor.ID {
			return web.Errorf(http.StatusForbidden, "Staff can only log their own time.")
		}
		_, err := db.SelectOne[int64](ctx, `select project_id from assignments
			where tenant_id=? and project_id=? and user_id=?`, actor.TenantID, pid, uid)
		return err
	}
	_, err := db.SelectOne[int64](ctx, `select p.id from projects p join users u on u.tenant_id=p.tenant_id
		where p.tenant_id=? and p.id=? and u.id=? and u.active and u.role<>?`,
		actor.TenantID, pid, uid, api.Reporting)
	return err
}
