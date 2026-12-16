package actions

import (
	"context"
	"net/http"

	"go.laravel.com/date"
	"go.laravel.com/db"
	"go.laravel.com/web"

	"timelog/internal/api"
	"timelog/models"
)

func CreateComment(ctx context.Context, actor *models.User, entryID int64, text string) (api.Comment, error) {
	if _, err := Editable(ctx, actor, entryID); err != nil {
		return api.Comment{}, err
	}
	return insertComment(ctx, actor, entryID, text)
}

func insertComment(ctx context.Context, actor *models.User, entryID int64, text string) (api.Comment, error) {
	now := date.Now(ctx).UTC()
	id, err := db.SelectOne[int64](ctx, `insert into comments
		(tenant_id,entry_id,author_id,body,created_at,updated_at) values (?,?,?,?,?,?) returning id`,
		actor.TenantID, entryID, actor.ID, text, now, now)
	if err != nil {
		return api.Comment{}, err
	}
	return readComment(ctx, actor.TenantID, id)
}

func readComment(ctx context.Context, tenant, id int64) (api.Comment, error) {
	return db.SelectOne[api.Comment](ctx, `select c.id, c.entry_id, c.author_id, c.body,
		coalesce(c.closed_author,u.name) as author, c.created_at, c.updated_at
		from comments c join users u on u.tenant_id=c.tenant_id and u.id=c.author_id
		where c.tenant_id=? and c.id=?`, tenant, id)
}

func ChangeComment(ctx context.Context, actor *models.User, id int64, text *string) (api.Comment, error) {
	comment, err := readComment(ctx, actor.TenantID, id)
	if err != nil {
		return comment, err
	}
	if _, err := Editable(ctx, actor, comment.EntryID); err != nil {
		return comment, err
	}
	if actor.Role != api.Admin && (comment.AuthorID != actor.ID || text == nil) {
		return comment, web.Errorf(http.StatusForbidden, "You cannot change this comment.")
	}
	if text == nil {
		_, err = db.Exec(ctx, "delete from comments where tenant_id=? and id=?", actor.TenantID, id)
		return comment, err
	}
	_, err = db.Exec(ctx, "update comments set body=?, updated_at=? where tenant_id=? and id=?", *text, date.Now(ctx).UTC(), actor.TenantID, id)
	if err != nil {
		return comment, err
	}
	return readComment(ctx, actor.TenantID, id)
}
