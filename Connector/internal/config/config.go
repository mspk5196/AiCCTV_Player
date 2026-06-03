package config

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"

	"gopkg.in/yaml.v3"
)

type Config struct {
	// Cloud backend
	CloudURL string `yaml:"cloud_url"`

	// Device identity — written on first run / after QR pairing
	DeviceID     string `yaml:"device_id"`
	DeviceSecret string `yaml:"device_secret"`

	// DVR credentials
	DVRUser string `yaml:"dvr_user"`
	DVRPass string `yaml:"dvr_pass"`

	// MediaMTX local API
	MediaMTXAPIURL string `yaml:"mediamtx_api_url"`

	// Optional: fix DVR IP instead of relying on ONVIF discovery
	DVRIP string `yaml:"dvr_ip,omitempty"`
}

// configPath resolves connector.yaml next to the executable.
func configPath() string {
	exe, err := os.Executable()
	if err != nil {
		return "connector.yaml"
	}
	return filepath.Join(filepath.Dir(exe), "connector.yaml")
}

// Load reads connector.yaml; missing file returns an empty Config (not an error).
func Load() (*Config, error) {
	path := configPath()
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return &Config{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("reading config: %w", err)
	}
	var cfg Config
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parsing config: %w", err)
	}
	// Apply env overrides
	if v := os.Getenv("CLOUD_URL"); v != "" {
		cfg.CloudURL = v
	}
	if v := os.Getenv("DVR_USER"); v != "" {
		cfg.DVRUser = v
	}
	if v := os.Getenv("DVR_PASS"); v != "" {
		cfg.DVRPass = v
	}
	if v := os.Getenv("MEDIAMTX_API_URL"); v != "" {
		cfg.MediaMTXAPIURL = v
	}
	return &cfg, nil
}

// Save writes the config back to connector.yaml.
func (c *Config) Save() error {
	data, err := yaml.Marshal(c)
	if err != nil {
		return err
	}
	return os.WriteFile(configPath(), data, 0600)
}

// EnsureDeviceID generates a random device ID if one does not exist yet
// and persists it to connector.yaml.
func (c *Config) EnsureDeviceID() error {
	if c.DeviceID != "" {
		return nil
	}
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return err
	}
	c.DeviceID = hex.EncodeToString(b)
	return c.Save()
}

// IsPaired returns true when both DeviceID and DeviceSecret are populated.
func (c *Config) IsPaired() bool {
	return c.DeviceID != "" && c.DeviceSecret != ""
}
