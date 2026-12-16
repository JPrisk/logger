// Package api contains the wire format shared by the server and the CLI.
// It deliberately has no framework or database dependencies.
package api

import "time"

const (
	Admin     = "admin"
	Reporting = "reporting"
	Staff     = "staff"
)

type User struct {
	ID     int64  `json:"id"`
	Name   string `json:"name"`
	Email  string `json:"email"`
	Role   string `json:"role"`
	Active bool   `json:"active"`
}

type Identity struct {
	Tenant string `json:"tenant"`
	User   User   `json:"user"`
}

type Session struct {
	Identity
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expires_at"`
}

type Project struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

type Entry struct {
	ID          int64     `json:"id"`
	Date        string    `json:"date" db:"work_date"`
	ProjectID   int64     `json:"project_id"`
	Project     string    `json:"project"`
	UserID      int64     `json:"user_id"`
	User        string    `json:"user" db:"user_name"`
	Email       string    `json:"email"`
	Minutes     int       `json:"minutes"`
	Description string    `json:"description"`
	Closed      bool      `json:"closed"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
	Comments    []Comment `json:"comments,omitempty" db:"-"`
}

type Comment struct {
	ID        int64     `json:"id"`
	EntryID   int64     `json:"entry_id"`
	AuthorID  int64     `json:"author_id"`
	Author    string    `json:"author"`
	Text      string    `json:"text" db:"body"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

type Month struct {
	Month      string    `json:"month"`
	ClosedByID int64     `json:"closed_by_id"`
	ClosedBy   string    `json:"closed_by"`
	ClosedAt   time.Time `json:"closed_at"`
	Entries    int64     `json:"entries"`
	Minutes    int64     `json:"minutes"`
}
