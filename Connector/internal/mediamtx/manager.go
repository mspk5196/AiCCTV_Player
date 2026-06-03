// Package mediamtx manages stream paths in a local MediaMTX instance via its
// HTTP API (default: http://127.0.0.1:9997).
// Reference: https://github.com/bluenviron/mediamtx#api
package mediamtx

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

// Manager controls MediaMTX stream paths.
type Manager struct {
	apiURL string // e.g. http://127.0.0.1:9997
	client *http.Client
}

// New creates a Manager pointing at the given MediaMTX API URL.
func New(apiURL string) *Manager {
	if apiURL == "" {
		apiURL = "http://127.0.0.1:9997"
	}
	return &Manager{
		apiURL: apiURL,
		client: &http.Client{Timeout: 5 * time.Second},
	}
}

// pathConfig is the MediaMTX v3 path configuration payload.
type pathConfig struct {
	Source            string `json:"source"`
	SourceOnDemand    bool   `json:"sourceOnDemand"`
	RunOnDemand       string `json:"runOnDemand,omitempty"`
	RunOnDemandRestart string `json:"runOnDemandRestart,omitempty"`
}

// StartPath registers an RTSP source path in MediaMTX and returns the HLS URL
// for that path. The path name should be unique per session (e.g. sessionId).
func (m *Manager) StartPath(ctx context.Context, pathName, rtspSource string) (hlsURL string, err error) {
	cfg := pathConfig{
		Source:         rtspSource,
		SourceOnDemand: false,
	}
	body, _ := json.Marshal(cfg)

	url := fmt.Sprintf("%s/v3/config/paths/add/%s", m.apiURL, pathName)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := m.client.Do(req)
	if err != nil {
		return "", fmt.Errorf("mediamtx add path: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		return "", fmt.Errorf("mediamtx returned %d for path %s", resp.StatusCode, pathName)
	}

	// HLS URL served by MediaMTX on the same host (port 8888 by default)
	hlsURL = fmt.Sprintf("%s/%s/index.m3u8", m.hlsBaseURL(), pathName)
	return hlsURL, nil
}

// StopPath removes a path from MediaMTX, stopping the RTSP pull.
func (m *Manager) StopPath(ctx context.Context, pathName string) error {
	url := fmt.Sprintf("%s/v3/config/paths/delete/%s", m.apiURL, pathName)
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, url, nil)
	if err != nil {
		return err
	}
	resp, err := m.client.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	return nil
}

// Ping checks whether MediaMTX API is reachable.
func (m *Manager) Ping(ctx context.Context) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.apiURL+"/v3/config/global/get", nil)
	if err != nil {
		return false
	}
	resp, err := m.client.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode < 500
}

// hlsBaseURL derives the HLS serving URL from the API URL.
// MediaMTX serves HLS on port 8888 by default.
func (m *Manager) hlsBaseURL() string {
	// Replace the API port (9997) with HLS port (8888) if using the default
	return fmt.Sprintf("%s", replacePort(m.apiURL, "9997", "8888"))
}

func replacePort(url, from, to string) string {
	return fmt.Sprintf("%s", bytesReplaceFirst([]byte(url), []byte(":"+from), []byte(":"+to)))
}

func bytesReplaceFirst(s, old, new []byte) []byte {
	i := bytes.Index(s, old)
	if i < 0 {
		return s
	}
	return append(s[:i:i], append(new, s[i+len(old):]...)...)
}
