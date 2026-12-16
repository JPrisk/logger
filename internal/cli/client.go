package cli

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
)

const localURL = "http://127.0.0.1:8000"

func serverURL(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", errors.New("server must be an origin such as https://time.example.com")
	}
	host := u.Hostname()
	local := strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
	if u.Scheme != "https" && !(u.Scheme == "http" && local) {
		return "", errors.New("use HTTPS for servers outside localhost")
	}
	return u.Scheme + "://" + u.Host, nil
}

type serverError struct {
	status  int
	message string
}

func (e *serverError) Error() string { return fmt.Sprintf("%s (HTTP %d)", e.message, e.status) }

func (a *app) request(method, path string, data any) (*http.Response, error) {
	if a.session.Server == "" {
		if err := a.prepare(false); err != nil {
			return nil, err
		}
	}
	var body io.Reader
	if data != nil {
		payload, err := json.Marshal(data)
		if err != nil {
			return nil, err
		}
		body = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(a.ctx, method, a.session.Server+"/api"+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if strings.HasPrefix(path, "/export.csv?") {
		req.Header.Set("Accept", "text/csv, application/json")
	}
	if data != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if a.session.Token != "" {
		req.Header.Set("Authorization", "Bearer "+a.session.Token)
	}
	res, err := a.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("contacting %s: %w", a.session.Server, err)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		defer res.Body.Close()
		var failure struct {
			Message string              `json:"message"`
			Errors  map[string][]string `json:"errors"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&failure)
		var reasons []string
		for _, messages := range failure.Errors {
			reasons = append(reasons, messages...)
		}
		sort.Strings(reasons)
		msg := failure.Message
		if len(reasons) > 0 {
			msg = strings.Join(reasons, " ")
		}
		if msg == "" || res.StatusCode >= 500 {
			msg = http.StatusText(res.StatusCode)
		}
		if res.StatusCode == 401 && a.session.Token != "" {
			msg = "session expired or revoked, run timelog login"
		}
		if res.StatusCode == 403 && msg == "This action is unauthorized." {
			msg = "your role does not allow this action"
		}
		return nil, &serverError{res.StatusCode, clean(msg)}
	}
	return res, nil
}

func (a *app) call(method, path string, data, result any) error {
	res, err := a.request(method, path, data)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if result == nil {
		_, err = io.Copy(io.Discard, res.Body)
		return err
	}
	kind, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if kind != "application/json" {
		return fmt.Errorf("expected JSON from the API, received %q", kind)
	}
	dec := json.NewDecoder(res.Body)
	if err := dec.Decode(result); err != nil {
		return fmt.Errorf("invalid API response: %w", err)
	}
	if err := dec.Decode(new(any)); !errors.Is(err, io.EOF) {
		return errors.New("unexpected data after API response")
	}
	return nil
}
