package sessions

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"strings"
	"time"

	"go.laravel.com/auth"
	"go.laravel.com/date"
	"go.laravel.com/db"
	"go.laravel.com/hash"
	"go.laravel.com/rate"
	"go.laravel.com/validation"
	"go.laravel.com/validation/rule"
	"go.laravel.com/web"

	"timelog/actions"
	"timelog/internal/api"
	"timelog/models"
)

type login struct {
	Tenant   string `json:"tenant"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (f *login) Rules() validation.Rules {
	return validation.For(f,
		rule.Field(&f.Tenant, rule.Required, rule.Max(50)),
		rule.Field(&f.Email, rule.Required, rule.Email, rule.Max(254)),
		rule.Field(&f.Password, rule.Required, hash.Password),
	)
}

func digest(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

const identityColumns = `u.id, u.tenant_id, u.name, u.email, u.role, u.active, t.slug as tenant`

func User(r *web.Request) (*models.User, error) {
	token := r.BearerToken()
	if token == "" {
		return nil, nil
	}
	u, err := db.SelectOne[models.User](r, `select `+identityColumns+`, k.digest
		from tokens k join users u on u.tenant_id=k.tenant_id and u.id=k.user_id
		join tenants t on t.id=u.tenant_id
		where k.digest=? and k.expires_at>? and u.active`, digest(token), date.Now(r))
	return auth.Found(&u, err)
}

func Store(r *web.Request) *web.Response {
	f, err := r.Validate[login]()
	if err != nil {
		return web.Fail(err)
	}
	tenant, email := strings.ToLower(f.Tenant), strings.ToLower(f.Email)
	key := "login:" + digest(tenant+"|"+email+"|"+r.IP())
	if _, err = rate.Attempt(r, key, rate.PerMinute(5)); err != nil {
		return web.Fail(err)
	}

	u, err := db.SelectOne[models.User](r, `select `+identityColumns+`, u.password
		from users u join tenants t on t.id=u.tenant_id
		where t.slug=? and u.email=? and u.active`, tenant, email)
	if err != nil && !db.IsNotFound(err) {
		return web.Fail(err)
	}
	if !hash.From(r).CheckLogin(f.Password, u.Password) {
		return web.Abortf(http.StatusUnauthorized, "Invalid tenant, email or password.")
	}
	if err := rate.Clear(r, key); err != nil {
		return web.Fail(err)
	}
	session, err := issue(r, u)
	if err != nil {
		return web.Fail(err)
	}
	return web.Created(session)
}

func issue(ctx context.Context, u models.User) (api.Session, error) {
	key := make([]byte, 32)
	rand.Read(key)
	now := date.Now(ctx).UTC()
	session := api.Session{
		Identity: u.Identity(), Token: base64.RawURLEncoding.EncodeToString(key),
		ExpiresAt: now.Add(30 * 24 * time.Hour),
	}
	err := db.Transaction(ctx, func(tx context.Context) error {
		if err := actions.LockTenant(tx, u.TenantID); err != nil {
			return err
		}
		_, err := db.Exec(tx, `delete from tokens where tenant_id=? and user_id=? and expires_at<=?`,
			u.TenantID, u.ID, now)
		if err != nil {
			return err
		}
		// A password reset may have completed while bcrypt was running.
		result, err := db.Exec(tx, `insert into tokens (tenant_id, user_id, digest, expires_at)
			select tenant_id, id, ?, ? from users where tenant_id=? and id=? and active
			and email=? and role=? and password=?`,
			digest(session.Token), session.ExpiresAt, u.TenantID, u.ID, u.Email, u.Role, u.Password)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return web.Errorf(http.StatusUnauthorized, "Account changed. Sign in again.")
		}
		return nil
	})
	return session, err
}

func Show(r *web.Request) *web.Response {
	return web.JSON(models.CurrentUser(r).Identity())
}

func Destroy(r *web.Request) *web.Response {
	u := models.CurrentUser(r)
	_, err := db.Exec(r, "delete from tokens where tenant_id=? and user_id=? and digest=?", u.TenantID, u.ID, u.Digest)
	if err != nil {
		return web.Fail(err)
	}
	return web.NoContent()
}
