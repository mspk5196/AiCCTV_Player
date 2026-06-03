package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/mspk/connector/internal/config"
	"github.com/mspk/connector/internal/discovery"
	"github.com/mspk/connector/internal/mediamtx"
	rtspprobe "github.com/mspk/connector/internal/rtsp"
	"github.com/mspk/connector/internal/tunnel"
	"github.com/mspk/connector/internal/updater"
)

const version = "0.1.0"

func main() {
	pairFlag := flag.Bool("pair", false, "Run QR pairing wizard and exit")
	installFlag := flag.Bool("install", false, "Install as Windows service (Windows only, run as Administrator)")
	uninstallFlag := flag.Bool("uninstall", false, "Uninstall Windows service")
	flag.Parse()

	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("config: %v", err)
	}

	if *installFlag {
		runInstall()
		return
	}
	if *uninstallFlag {
		runUninstall()
		return
	}
	if *pairFlag {
		if err := runPairing(cfg); err != nil {
			log.Fatalf("pairing failed: %v", err)
		}
		return
	}

	// Normal run
	if !cfg.IsPaired() {
		log.Fatal("Not paired. Run with --pair to pair this device with the cloud.")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	run(ctx, cfg)
}

// run is the main operational loop: discover DVR → probe RTSP → connect tunnel.
func run(ctx context.Context, cfg *config.Config) {
	log.Printf("[main] MSPK Connector v%s starting", version)

	// Ensure a stable device ID
	if err := cfg.EnsureDeviceID(); err != nil {
		log.Fatalf("device ID: %v", err)
	}

	// ── DVR Discovery ─────────────────────────────────────────────────────────
	dvrIP := cfg.DVRIP
	if dvrIP == "" {
		log.Println("[main] Scanning LAN for DVRs via ONVIF WS-Discovery...")
		discCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		devices, err := discovery.Discover(discCtx)
		cancel()
		if err != nil {
			log.Printf("[main] ONVIF discovery error: %v", err)
		}
		if len(devices) == 0 {
			log.Fatal("[main] No DVRs found. Set dvr_ip in connector.yaml to skip discovery.")
		}
		dvrIP = devices[0].IP
		log.Printf("[main] Discovered DVR at %s (model=%s channels=%d)", dvrIP, devices[0].Model, devices[0].Channels)
	} else {
		log.Printf("[main] Using configured DVR IP: %s", dvrIP)
	}

	// ── RTSP Probe ────────────────────────────────────────────────────────────
	dvrPort := "554"
	log.Println("[main] Probing RTSP channels...")
	channels := rtspprobe.ProbeChannels(ctx, dvrIP, dvrPort, cfg.DVRUser, cfg.DVRPass, 16)
	var liveChannels []tunnel.ChannelInfo
	for _, ch := range channels {
		if ch.Reachable {
			liveChannels = append(liveChannels, tunnel.ChannelInfo{Number: ch.Number, URL: ch.URL})
			log.Printf("[main]   channel %d OK: %s", ch.Number, ch.URL)
		}
	}
	if len(liveChannels) == 0 {
		log.Println("[main] WARNING: No RTSP channels responded. Check DVR credentials.")
	}

	// ── MediaMTX ──────────────────────────────────────────────────────────────
	mtxManager := mediamtx.New(cfg.MediaMTXAPIURL)
	if !mtxManager.Ping(ctx) {
		log.Println("[main] WARNING: MediaMTX API not reachable. Streams will fail until MediaMTX is running.")
	} else {
		log.Println("[main] MediaMTX API reachable")
	}

	// ── Cloud Tunnel ──────────────────────────────────────────────────────────
	info := tunnel.ConnectorInfo{
		DeviceID:         cfg.DeviceID,
		Channels:         liveChannels,
		ConnectorVersion: version,
	}
	client := tunnel.New(
		cfg.CloudURL,
		cfg.DeviceID,
		cfg.DeviceSecret,
		info,
		mtxManager,
		dvrIP, dvrPort,
		cfg.DVRUser, cfg.DVRPass,
	)
	// Start auto-updater in background — checks every 6 hours
	go updater.Run(ctx, cfg.CloudURL, version)

	log.Printf("[main] Connecting to cloud: %s", cfg.CloudURL)
	client.Run(ctx)
	log.Println("[main] Connector stopped")
}

// ── QR Pairing ───────────────────────────────────────────────────────────────

func runPairing(cfg *config.Config) error {
	if cfg.CloudURL == "" {
		fmt.Print("Enter cloud backend URL (e.g. https://api.yourdomain.com): ")
		scanner := bufio.NewScanner(os.Stdin)
		scanner.Scan()
		cfg.CloudURL = strings.TrimSpace(scanner.Text())
	}

	fmt.Print("Enter pairing token from the mobile app QR code: ")
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Scan()
	token := strings.TrimSpace(scanner.Text())

	// If the user pasted JSON from the QR payload, parse it
	if strings.HasPrefix(token, "{") {
		var payload struct {
			Token    string `json:"token"`
			CloudURL string `json:"cloud_url"`
		}
		if err := json.Unmarshal([]byte(token), &payload); err == nil {
			token = payload.Token
			if payload.CloudURL != "" {
				cfg.CloudURL = payload.CloudURL
			}
		}
	}

	fmt.Println("Registering device with cloud...")
	resp, err := consumeQR(cfg.CloudURL, token)
	if err != nil {
		return fmt.Errorf("QR consume: %w", err)
	}
	cfg.DeviceID = resp.DeviceID
	cfg.DeviceSecret = resp.DeviceSecret
	if err := cfg.Save(); err != nil {
		return fmt.Errorf("save config: %w", err)
	}
	fmt.Printf("\nPairing successful!\n  Device ID: %s\n  Config saved to connector.yaml\n", cfg.DeviceID)
	fmt.Println("\nNow open the mobile app and scan the QR to claim this device.")
	return nil
}

type consumeResponse struct {
	DeviceID     string `json:"device_id"`
	DeviceSecret string `json:"device_secret"`
}

func consumeQR(cloudURL, token string) (*consumeResponse, error) {
	body, _ := json.Marshal(map[string]string{"token": token, "connector_version": version})
	url := strings.TrimRight(cloudURL, "/") + "/qr/consume"
	resp, err := http.Post(url, "application/json", bytes.NewReader(body)) //nolint:gosec
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("server returned %d: %s", resp.StatusCode, raw)
	}
	var result consumeResponse
	if err := json.Unmarshal(raw, &result); err != nil {
		return nil, fmt.Errorf("parse response: %w", err)
	}
	return &result, nil
}

// ── Windows service stubs (no-ops on non-Windows, real on Windows) ──────────

func runInstall() {
	runInstallPlatform()
}

func runUninstall() {
	runUninstallPlatform()
}
