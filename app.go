package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

const ipatoolBin = "/opt/homebrew/bin/ipatool"

type App struct {
	ctx context.Context
}

func NewApp() *App { return &App{} }

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
}

type AuthInfo struct {
	Name          string `json:"name"`
	Email         string `json:"email"`
	Success       bool   `json:"success"`
	Authenticated bool   `json:"authenticated"`
	Error         string `json:"error,omitempty"`
}

type LoginResult struct {
	Success  bool   `json:"success"`
	Needs2FA bool   `json:"needs2FA"`
	Error    string `json:"error,omitempty"`
}

type AppResult struct {
	ID        int64   `json:"id"`
	BundleID  string  `json:"bundleID"`
	Name      string  `json:"name"`
	Version   string  `json:"version"`
	Price     float64 `json:"price"`
}

type SearchResponse struct {
	Count int         `json:"count"`
	Apps  []AppResult `json:"apps"`
}

type Version struct {
	ExternalID     string `json:"externalID"`
	DisplayVersion string `json:"displayVersion"`
	ReleaseDate    string `json:"releaseDate"`
}

type DownloadResult struct {
	Success     bool   `json:"success"`
	OutputPath  string `json:"outputPath,omitempty"`
	BundleID    string `json:"bundleID,omitempty"`
	Name        string `json:"name,omitempty"`
	Version     string `json:"version,omitempty"`
	Error       string `json:"error,omitempty"`
}

func (a *App) runIpatool(args ...string) ([]byte, []byte, error) {
	full := append([]string{"--format", "json", "--non-interactive"}, args...)
	cmd := exec.Command(ipatoolBin, full...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stdout.Bytes(), stderr.Bytes(), err
}

// firstJSON returns the last JSON object on stdout (ipatool emits log lines as JSON,
// with the result line typically last). Falls back to first non-empty line.
func firstJSON(out []byte) []byte {
	lines := bytes.Split(out, []byte("\n"))
	var last []byte
	for _, l := range lines {
		l = bytes.TrimSpace(l)
		if len(l) > 0 && l[0] == '{' {
			last = l
		}
	}
	return last
}

func (a *App) AuthInfo() AuthInfo {
	out, errOut, err := a.runIpatool("auth", "info")
	line := firstJSON(out)
	if line == nil {
		line = firstJSON(errOut)
	}
	if line == nil {
		return AuthInfo{Authenticated: false, Error: errOrEmpty(err)}
	}
	var raw struct {
		Name    string `json:"name"`
		Email   string `json:"email"`
		Success bool   `json:"success"`
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(line, &raw)
	if !raw.Success && err != nil {
		return AuthInfo{Authenticated: false, Error: firstNonEmpty(raw.Error, raw.Message, err.Error())}
	}
	return AuthInfo{
		Name:          raw.Name,
		Email:         raw.Email,
		Success:       raw.Success,
		Authenticated: raw.Success && raw.Email != "",
	}
}

func (a *App) Login(email, password, authCode string) LoginResult {
	if strings.TrimSpace(email) == "" || strings.TrimSpace(password) == "" {
		return LoginResult{Error: "email and password are required"}
	}
	args := []string{"auth", "login", "-e", email, "-p", password}
	if strings.TrimSpace(authCode) != "" {
		args = append(args, "--auth-code", authCode)
	}
	out, errOut, err := a.runIpatool(args...)
	line := firstJSON(out)
	if line == nil {
		line = firstJSON(errOut)
	}
	var raw struct {
		Success bool   `json:"success"`
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	if line != nil {
		_ = json.Unmarshal(line, &raw)
	}
	if err == nil && raw.Success {
		return LoginResult{Success: true}
	}
	msg := firstNonEmpty(raw.Error, raw.Message, errOrEmpty(err))
	if msg == "" {
		msg = "login failed"
	}
	// Only treat the response as "2FA required" if we haven't already supplied
	// a code. Otherwise an error mentioning "auth code" means the code was wrong,
	// not that we need to prompt again.
	if strings.TrimSpace(authCode) == "" && needs2FA(msg) {
		return LoginResult{Needs2FA: true, Error: msg}
	}
	return LoginResult{Error: msg}
}

func needs2FA(msg string) bool {
	s := strings.ToLower(msg)
	// ipatool's specific message is:
	//   "2FA code is required; run the command again and supply a code using the `--auth-code` flag"
	return strings.Contains(s, "2fa code is required") ||
		strings.Contains(s, "auth-code` flag") ||
		(strings.Contains(s, "is required") && (strings.Contains(s, "2fa") || strings.Contains(s, "auth code")))
}

func (a *App) Logout() error {
	_, _, err := a.runIpatool("auth", "revoke")
	return err
}

func (a *App) Search(term string, limit int) (SearchResponse, error) {
	if strings.TrimSpace(term) == "" {
		return SearchResponse{}, errors.New("search term is empty")
	}
	if limit <= 0 {
		limit = 10
	}
	out, errOut, err := a.runIpatool("search", term, "--limit", fmt.Sprintf("%d", limit))
	line := firstJSON(out)
	if line == nil {
		line = firstJSON(errOut)
	}
	if line == nil {
		return SearchResponse{}, fmt.Errorf("no JSON output: %s", errOrEmpty(err))
	}
	var raw struct {
		Count   int         `json:"count"`
		Apps    []AppResult `json:"apps"`
		Error   string      `json:"error"`
		Message string      `json:"message"`
	}
	if jerr := json.Unmarshal(line, &raw); jerr != nil {
		return SearchResponse{}, jerr
	}
	if err != nil && len(raw.Apps) == 0 {
		return SearchResponse{}, errors.New(firstNonEmpty(raw.Error, raw.Message, err.Error()))
	}
	return SearchResponse{Count: raw.Count, Apps: raw.Apps}, nil
}

func (a *App) PickOutputDir() (string, error) {
	return wruntime.OpenDirectoryDialog(a.ctx, wruntime.OpenDialogOptions{
		Title: "Choose download folder",
	})
}

func (a *App) DefaultOutputDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, "Downloads")
}

func (a *App) ListVersions(bundleID string) ([]Version, error) {
	if strings.TrimSpace(bundleID) == "" {
		return nil, errors.New("bundle id is required")
	}
	out, errOut, err := a.runIpatool("list-versions", "-b", bundleID)
	line := firstJSON(out)
	if line == nil {
		line = firstJSON(errOut)
	}
	if line == nil {
		return nil, fmt.Errorf("no JSON output: %s", errOrEmpty(err))
	}
	var raw struct {
		ExternalIDs []string `json:"externalVersionIdentifiers"`
		Error       string   `json:"error"`
		Message     string   `json:"message"`
		Success     bool     `json:"success"`
	}
	if jerr := json.Unmarshal(line, &raw); jerr != nil {
		return nil, jerr
	}
	if !raw.Success && len(raw.ExternalIDs) == 0 {
		return nil, errors.New(firstNonEmpty(raw.Error, raw.Message, errOrEmpty(err)))
	}

	// list-versions returns oldest → newest. Reverse so newest comes first,
	// and cap at 25 so the metadata fetch stays snappy.
	ids := raw.ExternalIDs
	n := len(ids)
	rev := make([]string, n)
	for i, id := range ids {
		rev[n-1-i] = id
	}
	const cap = 25
	if len(rev) > cap {
		rev = rev[:cap]
	}

	versions := make([]Version, len(rev))
	sem := make(chan struct{}, 5)
	var wg sync.WaitGroup
	for i, id := range rev {
		wg.Add(1)
		sem <- struct{}{}
		go func(i int, id string) {
			defer wg.Done()
			defer func() { <-sem }()
			versions[i] = a.getVersionMetadata(bundleID, id)
		}(i, id)
	}
	wg.Wait()
	return versions, nil
}

func (a *App) getVersionMetadata(bundleID, externalID string) Version {
	out, errOut, _ := a.runIpatool("get-version-metadata", "-b", bundleID, "--external-version-id", externalID)
	line := firstJSON(out)
	if line == nil {
		line = firstJSON(errOut)
	}
	v := Version{ExternalID: externalID}
	if line == nil {
		return v
	}
	var raw struct {
		DisplayVersion string `json:"displayVersion"`
		ReleaseDate    string `json:"releaseDate"`
	}
	_ = json.Unmarshal(line, &raw)
	v.DisplayVersion = raw.DisplayVersion
	v.ReleaseDate = raw.ReleaseDate
	return v
}

func (a *App) Download(bundleID, outputDir, externalVersionID string, purchase bool) DownloadResult {
	if strings.TrimSpace(bundleID) == "" {
		return DownloadResult{Error: "bundle id is required"}
	}
	if outputDir == "" {
		outputDir = a.DefaultOutputDir()
	}
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		return DownloadResult{Error: err.Error()}
	}
	suffix := ""
	if v := strings.TrimSpace(externalVersionID); v != "" {
		suffix = "_v" + sanitizeFilename(v)
	}
	outPath := filepath.Join(outputDir, sanitizeFilename(bundleID)+suffix+".ipa")

	expectedSize := lookupAppSize(bundleID) // best-effort; 0 if unknown

	args := []string{"download", "-o", outPath}
	if isAllDigits(bundleID) {
		args = append(args, "-i", bundleID)
	} else {
		args = append(args, "-b", bundleID)
	}
	if v := strings.TrimSpace(externalVersionID); v != "" {
		args = append(args, "--external-version-id", v)
	}
	if purchase {
		args = append(args, "--purchase")
	}

	wruntime.EventsEmit(a.ctx, "download:start", map[string]any{
		"bundleID":    bundleID,
		"output":      outPath,
		"totalBytes":  expectedSize,
	})

	// Poll the output file size in a goroutine and emit progress events.
	var stop atomic.Bool
	doneCh := make(chan struct{})
	go func() {
		defer close(doneCh)
		ticker := time.NewTicker(250 * time.Millisecond)
		defer ticker.Stop()
		for !stop.Load() {
			<-ticker.C
			if stop.Load() {
				return
			}
			size := currentDownloadSize(outPath)
			wruntime.EventsEmit(a.ctx, "download:progress", map[string]any{
				"bundleID":   bundleID,
				"bytes":      size,
				"totalBytes": expectedSize,
			})
		}
	}()

	out, errOut, err := a.runIpatool(args...)
	stop.Store(true)
	<-doneCh

	line := firstJSON(out)
	if line == nil {
		line = firstJSON(errOut)
	}
	var raw struct {
		Success  bool   `json:"success"`
		Output   string `json:"output"`
		BundleID string `json:"bundleID"`
		Name     string `json:"name"`
		Version  string `json:"version"`
		Error    string `json:"error"`
		Message  string `json:"message"`
	}
	if line != nil {
		_ = json.Unmarshal(line, &raw)
	}

	res := DownloadResult{
		Success:    err == nil,
		OutputPath: firstNonEmpty(raw.Output, outPath),
		BundleID:   firstNonEmpty(raw.BundleID, bundleID),
		Name:       raw.Name,
		Version:    raw.Version,
	}
	if err != nil {
		res.Success = false
		res.Error = firstNonEmpty(raw.Error, raw.Message, err.Error())
	}
	if res.Success {
		// Send a final 100% so the bar visibly fills even if polling missed it.
		if fi, statErr := os.Stat(res.OutputPath); statErr == nil {
			final := fi.Size()
			wruntime.EventsEmit(a.ctx, "download:progress", map[string]any{
				"bundleID":   bundleID,
				"bytes":      final,
				"totalBytes": final,
			})
		}
	}
	wruntime.EventsEmit(a.ctx, "download:done", res)
	return res
}

// currentDownloadSize returns the size of the output file or any sibling
// in-progress file (some download flows write to a temp path first).
func currentDownloadSize(outPath string) int64 {
	if fi, err := os.Stat(outPath); err == nil {
		return fi.Size()
	}
	// Fall back to scanning the directory for a file with the same prefix.
	dir := filepath.Dir(outPath)
	base := filepath.Base(outPath)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	var max int64
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !strings.HasPrefix(name, base) {
			continue
		}
		if info, ierr := e.Info(); ierr == nil && info.Size() > max {
			max = info.Size()
		}
	}
	return max
}

func isAllDigits(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// lookupAppSize hits Apple's public iTunes Search lookup endpoint to get the
// IPA's fileSizeBytes. Returns 0 on any failure (best-effort, no auth needed).
// Accepts either a bundle ID or a numeric App ID.
func lookupAppSize(idOrBundle string) int64 {
	param := "bundleId"
	if isAllDigits(idOrBundle) {
		param = "id"
	}
	u := "https://itunes.apple.com/lookup?" + param + "=" + url.QueryEscape(idOrBundle) + "&country=us"
	client := &http.Client{Timeout: 4 * time.Second}
	resp, err := client.Get(u)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return 0
	}
	var data struct {
		Results []struct {
			FileSizeBytes any `json:"fileSizeBytes"`
		} `json:"results"`
	}
	if jerr := json.Unmarshal(body, &data); jerr != nil || len(data.Results) == 0 {
		return 0
	}
	switch v := data.Results[0].FileSizeBytes.(type) {
	case string:
		var n int64
		fmt.Sscanf(v, "%d", &n)
		return n
	case float64:
		return int64(v)
	}
	return 0
}

func sanitizeFilename(s string) string {
	r := strings.NewReplacer("/", "_", ":", "_", " ", "_")
	return r.Replace(s)
}

func errOrEmpty(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func firstNonEmpty(vs ...string) string {
	for _, v := range vs {
		if v != "" {
			return v
		}
	}
	return ""
}
