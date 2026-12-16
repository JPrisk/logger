package comments

import (
	"context"

	"go.laravel.com/validation"
	"go.laravel.com/validation/rule"
	"go.laravel.com/web"

	"timelog/actions"
	"timelog/internal/api"
	"timelog/models"
)

type form struct {
	Text string `json:"text"`
}

func (f *form) Rules() validation.Rules {
	return validation.For(f, rule.Field(&f.Text, rule.Required, rule.Max(4000)))
}

func Store(r *web.Request) *web.Response {
	id, err := r.PathInt("entry")
	if err != nil {
		return web.Fail(err)
	}
	f, err := r.Validate[form]()
	if err != nil {
		return web.Fail(err)
	}
	comment, err := actions.Write(r, func(ctx context.Context, actor *models.User) (api.Comment, error) {
		return actions.CreateComment(ctx, actor, id, f.Text)
	})
	if err != nil {
		return web.Fail(err)
	}
	return web.Created(comment)
}

func Update(r *web.Request) *web.Response {
	f, err := r.Validate[form]()
	if err != nil {
		return web.Fail(err)
	}
	return change(r, &f.Text)
}

func Destroy(r *web.Request) *web.Response { return change(r, nil) }

func change(r *web.Request, text *string) *web.Response {
	id, err := r.PathInt("comment")
	if err != nil {
		return web.Fail(err)
	}
	comment, err := actions.Write(r, func(ctx context.Context, actor *models.User) (api.Comment, error) {
		return actions.ChangeComment(ctx, actor, id, text)
	})
	if err != nil {
		return web.Fail(err)
	}
	if text == nil {
		return web.NoContent()
	}
	return web.JSON(comment)
}
