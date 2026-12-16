package models

import (
	"context"
	"iter"
	"time"

	"go.laravel.com/db"

	"timelog/internal/api"
	"timelog/internal/period"
)

type EntryFilter struct {
	ID, UserID, ProjectID int64
	Range                 period.Range
}

type entryRow struct {
	api.Entry
	CommentID      *int64
	AuthorID       *int64
	Author         *string
	Body           *string
	CommentCreated *time.Time
	CommentUpdated *time.Time
}

const entriesQuery = `select e.id, e.work_date, e.project_id, e.user_id, e.minutes, e.description,
	e.created_at, e.updated_at, e.closed_project is not null as closed,
	coalesce(e.closed_project, p.name) as project, coalesce(e.closed_user, u.name) as user_name,
	coalesce(e.closed_email, u.email) as email,
	c.id as comment_id, c.author_id, coalesce(c.closed_author, a.name) as author,
	c.body, c.created_at as comment_created, c.updated_at as comment_updated
	from entries e
	join projects p on p.tenant_id=e.tenant_id and p.id=e.project_id
	join users u on u.tenant_id=e.tenant_id and u.id=e.user_id
	left join comments c on c.tenant_id=e.tenant_id and c.entry_id=e.id
	left join users a on a.tenant_id=c.tenant_id and a.id=c.author_id
	where e.tenant_id=?`

// Listing, single-entry lookups and CSV exports all use the same visibility
// rules. Group adjacent rows so a comment never duplicates billed minutes.
func Entries(ctx context.Context, actor *User, f EntryFilter) iter.Seq2[api.Entry, error] {
	query := entriesQuery
	args := []any{actor.TenantID}
	if actor.Role == api.Staff {
		query += ` and e.user_id=? and exists (select 1 from assignments x
			where x.tenant_id=e.tenant_id and x.project_id=e.project_id and x.user_id=e.user_id)`
		args = append(args, actor.ID)
	}
	if f.ID != 0 {
		query += " and e.id=?"
		args = append(args, f.ID)
	}
	if f.ProjectID != 0 {
		query += " and e.project_id=?"
		args = append(args, f.ProjectID)
	}
	if f.UserID != 0 {
		query += " and e.user_id=?"
		args = append(args, f.UserID)
	}
	if f.Range.From != "" {
		query += " and e.work_date between ? and ?"
		args = append(args, f.Range.From, f.Range.To)
	}
	query += " order by e.work_date, e.id, c.id"
	return func(yield func(api.Entry, error) bool) {
		var current api.Entry
		for row, err := range db.Cursor[entryRow](ctx, query, args...) {
			if err != nil {
				yield(api.Entry{}, err)
				return
			}
			if row.ID != current.ID {
				if current.ID != 0 && !yield(current, nil) {
					return
				}
				current = row.Entry
			}
			if row.CommentID != nil {
				current.Comments = append(current.Comments, api.Comment{
					ID: *row.CommentID, EntryID: row.ID, AuthorID: *row.AuthorID,
					Author: *row.Author, Text: *row.Body,
					CreatedAt: *row.CommentCreated, UpdatedAt: *row.CommentUpdated,
				})
			}
		}
		if current.ID != 0 {
			yield(current, nil)
		}
	}
}

func FindEntry(ctx context.Context, actor *User, id int64) (api.Entry, error) {
	if id > 0 {
		for entry, err := range Entries(ctx, actor, EntryFilter{ID: id}) {
			return entry, err
		}
	}
	return api.Entry{}, &db.NotFoundError{}
}
