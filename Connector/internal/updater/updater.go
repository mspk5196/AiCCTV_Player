// Package updater polls the cloud version endpoint and replaces the running
// binary with a new one when a newer version is published.
// On Linux (Orange Pi / Raspberry Pi) it restarts via systemd after the swap.
// On Windows (testing only) it exits and relies on the service manager to restart.
package updater

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const checkInterval = 6 * time.Hour

// versionResponse mirrors the cloud GET /version payload.
type versionResponse struct {
	Connector string            `json:"connector"`
	Downloads map[string]string `json:"downloads"`
}

// Run starts the auto-update loop in the background. It blocks until ctx is done.
func Run(ctx context.Context, cloudURL, currentVersion string) {
	ticker := time.NewTicker(checkInterval)
	defer ticker.Stop()

	// Check once on startup, then on interval
	checkAndUpdate(ctx, cloudURL, currentVersion)

	for {
		select {
		case <-ticker.C:
			checkAndUpdate(ctx, cloudURL, currentVersion)
		case <-ctx.Done():
			return
		}
	}
}

func checkAndUpdate(ctx context.Context, cloudURL, currentVersion string) {
	url := strings.TrimRight(cloudURL, "/") + "/version"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return
	}
	resp, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		log.Printf("[updater] version check failed: %v", err)
		return
	}
	defer resp.Body.Close()

	var info versionResponse
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		return
	}

	if !isNewer(info.Connector, currentVersion) {
		return
	}

	key := platformKey()
	dlURL := info.Downloads[key]
	if dlURL == "" {
		log.Printf("[updater] no download URL for platform %s", key)
		return
	}

	log.Printf("[updater] new version %s available (current: %s) — downloading", info.Connector, currentVersion)
	if err := applyUpdate(ctx, dlURL); err != nil {
		log.Printf("[updater] update failed: %v", err)
		return
	}
	log.Printf("[updater] update applied — restarting")
	restart()
}

func applyUpdate(ctx context.Context, dlURL string) error {
	exePath, err := os.Executable()
	if err != nil {
		return fmt.Errorf("get exe path: %w", err)
	}
	exePath, _ = filepath.Abs(exePath)

	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, dlURL, nil)
	resp, err := (&http.Client{Timeout: 5 * time.Minute}).Do(req)
	if err != nil {
		return fmt.Errorf("download: %w", err)
	}
	defer resp.Body.Close()

	// Write to a temp file next to the binary, then atomically replace
	tmpPath := exePath + ".new"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0755)
	if err != nil {
		return fmt.Errorf("create temp file: %w", err)
	}
	if _, err := io.Copy(f, resp.Body); err != nil {
		f.Close()
		os.Remove(tmpPath)
		return fmt.Errorf("write binary: %w", err)
	}
	f.Close()

	// Back up current binary then replace
	backupPath := exePath + ".old"
	os.Rename(exePath, backupPath)       //nolint:errcheck
	if err := os.Rename(tmpPath, exePath); err != nil {
		// Restore backup on failure
		os.Rename(backupPath, exePath)   //nolint:errcheck
		return fmt.Errorf("replace binary: %w", err)
	}
	os.Remove(backupPath) //nolint:errcheck
	return nil
}

func restart() {
	switch runtime.GOOS {
	case "linux":
		// On systemd-managed Pi: restart the service unit
		cmd := exec.Command("systemctl", "restart", "mspk-connector")
		if err := cmd.Run(); err != nil {
			// Fallback: exec-replace the current process
			exePath, _ := os.Executable()
			args := os.Args
			env := os.Environ()
			_ = syscallExec(exePath, args, env)
		}
	default:
		// Windows (test vehicle): just exit — SCM auto-restarts the service
		os.Exit(0)
	}
}

// platformKey returns the downloads map key for the current OS/arch.
func platformKey() string {
	goos := runtime.GOOS
	goarch := runtime.GOARCH
	switch {
	case goos == "linux" && goarch == "arm64":
		return "linux-arm64"
	case goos == "linux" && (goarch == "arm" || goarch == "armv7l"):
		return "linux-arm"
	case goos == "windows" && goarch == "amd64":
		return "windows-amd64"
	default:
		return fmt.Sprintf("%s-%s", goos, goarch)
	}
}

// isNewer returns true if candidate is a higher semver than current.
// Simple major.minor.patch comparison — no pre-release handling needed.
func isNewer(candidate, current string) bool {
	cp := parseVer(candidate)
	cu := parseVer(current)
	for i := range cp {
		if i >= len(cu) {
			return true
		}
		if cp[i] > cu[i] {
			return true
		}
		if cp[i] < cu[i] {
			return false
		}
	}
	return false
}

func parseVer(v string) []int {
	v = strings.TrimPrefix(v, "v")
	parts := strings.Split(v, ".")
	out := make([]int, len(parts))
	for i, p := range parts {
		fmt.Sscanf(p, "%d", &out[i])
	}
	return out
}
