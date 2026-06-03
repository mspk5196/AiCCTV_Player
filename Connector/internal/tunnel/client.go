// Package tunnel maintains a persistent outbound WSS connection to the cloud backend.
// The connector authenticates with its device secret via the x-device-secret header.
// On disconnect it reconnects with exponential back-off (max 60s).
package tunnel

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/mspk/connector/internal/mediamtx"
	"github.com/mspk/connector/internal/rtsp"
)

const (
	backoffBase = 2 * time.Second
	backoffMax  = 60 * time.Second
	pingPeriod  = 25 * time.Second
	writeWait   = 10 * time.Second
)

// ConnectorInfo is sent to the cloud on every connect.
type ConnectorInfo struct {
	DeviceID         string        `json:"device_id"`
	Channels         []ChannelInfo `json:"channels"`
	DVRModel         string        `json:"dvr_model,omitempty"`
	ConnectorVersion string        `json:"connector_version"`
}

// ChannelInfo describes a single verified RTSP channel.
type ChannelInfo struct {
	Number int    `json:"number"`
	URL    string `json:"url"`
}

// CloudMessage is a command received from the cloud.
type CloudMessage struct {
	Type      string `json:"type"`
	SessionID string `json:"session_id,omitempty"`
	Channel   int    `json:"channel,omitempty"`
	StartTime string `json:"start_time,omitempty"`
	EndTime   string `json:"end_time,omitempty"`
	Direction string `json:"direction,omitempty"`
}

// Client manages the WSS connection to the cloud.
type Client struct {
	cloudURL     string
	deviceID     string
	deviceSecret string
	info         ConnectorInfo
	mtx          *mediamtx.Manager
	dvrIP        string
	dvrPort      string
	dvrUser      string
	dvrPass      string

	mu   sync.Mutex
	conn *websocket.Conn
}

// New creates a tunnel Client.
func New(cloudURL, deviceID, deviceSecret string, info ConnectorInfo, mtx *mediamtx.Manager, dvrIP, dvrPort, dvrUser, dvrPass string) *Client {
	return &Client{
		cloudURL:     cloudURL,
		deviceID:     deviceID,
		deviceSecret: deviceSecret,
		info:         info,
		mtx:          mtx,
		dvrIP:        dvrIP,
		dvrPort:      dvrPort,
		dvrUser:      dvrUser,
		dvrPass:      dvrPass,
	}
}

// Run connects to the cloud and processes messages, reconnecting on failure.
// It blocks until ctx is cancelled.
func (c *Client) Run(ctx context.Context) {
	backoff := backoffBase
	for {
		if ctx.Err() != nil {
			return
		}
		err := c.connect(ctx)
		if err != nil && ctx.Err() == nil {
			log.Printf("[tunnel] disconnected: %v — reconnecting in %s", err, backoff)
			select {
			case <-time.After(backoff):
			case <-ctx.Done():
				return
			}
			backoff = min(backoff*2, backoffMax)
		} else {
			backoff = backoffBase // reset on clean exit
		}
	}
}

func (c *Client) connect(ctx context.Context) error {
	wsURL := fmt.Sprintf("%s/connector/%s", c.cloudURL, c.deviceID)
	// Replace http(s) scheme with ws(s)
	wsURL = httpToWS(wsURL)

	hdr := http.Header{}
	hdr.Set("x-device-secret", c.deviceSecret)

	dialer := websocket.DefaultDialer
	conn, _, err := dialer.DialContext(ctx, wsURL, hdr)
	if err != nil {
		return fmt.Errorf("dial %s: %w", wsURL, err)
	}
	log.Printf("[tunnel] connected to %s", wsURL)
	defer conn.Close()

	c.mu.Lock()
	c.conn = conn
	c.mu.Unlock()

	// Send registration message immediately
	reg, _ := json.Marshal(map[string]any{
		"type":              "register",
		"device_id":         c.deviceID,
		"channels":          c.info.Channels,
		"dvr_model":         c.info.DVRModel,
		"connector_version": c.info.ConnectorVersion,
	})
	conn.SetWriteDeadline(time.Now().Add(writeWait))
	if err := conn.WriteMessage(websocket.TextMessage, reg); err != nil {
		return err
	}

	// Keepalive ping goroutine
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(pingPeriod)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				conn.SetWriteDeadline(time.Now().Add(writeWait))
				if err := conn.WriteMessage(websocket.PingMessage, nil); err != nil {
					return
				}
			case <-ctx.Done():
				return
			}
		}
	}()

	conn.SetPongHandler(func(string) error {
		conn.SetReadDeadline(time.Now().Add(pingPeriod + writeWait))
		return nil
	})

	// Read loop
	for {
		_, raw, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		var msg CloudMessage
		if err := json.Unmarshal(raw, &msg); err != nil {
			log.Printf("[tunnel] unparseable message: %s", raw)
			continue
		}
		go c.handleMessage(ctx, conn, msg)
	}
}

func (c *Client) handleMessage(ctx context.Context, conn *websocket.Conn, msg CloudMessage) {
	switch msg.Type {
	case "start_stream":
		c.startStream(ctx, conn, msg)
	case "stop_stream":
		if msg.SessionID != "" {
			c.mtx.StopPath(ctx, msg.SessionID)
			log.Printf("[tunnel] stopped stream session=%s", msg.SessionID)
		}
	default:
		log.Printf("[tunnel] unknown message type: %s", msg.Type)
	}
}

func (c *Client) startStream(ctx context.Context, conn *websocket.Conn, msg CloudMessage) {
	var rtspURL string
	if msg.StartTime != "" && msg.EndTime != "" {
		rtspURL = rtsp.PlaybackURL(c.dvrIP, c.dvrPort, c.dvrUser, c.dvrPass, msg.Channel, msg.StartTime, msg.EndTime)
	} else {
		rtspURL = rtsp.LiveURL(c.dvrIP, c.dvrPort, c.dvrUser, c.dvrPass, msg.Channel)
	}

	hlsURL, err := c.mtx.StartPath(ctx, msg.SessionID, rtspURL)
	if err != nil {
		log.Printf("[tunnel] startStream error: %v", err)
		send(conn, map[string]any{"type": "stream_error", "session_id": msg.SessionID, "error": err.Error()})
		return
	}
	log.Printf("[tunnel] stream started session=%s hls=%s", msg.SessionID, hlsURL)
	send(conn, map[string]any{
		"type":       "stream_ready",
		"session_id": msg.SessionID,
		"channel":    msg.Channel,
		"hls_url":    hlsURL,
	})
}

func send(conn *websocket.Conn, v any) {
	data, _ := json.Marshal(v)
	conn.SetWriteDeadline(time.Now().Add(writeWait))
	conn.WriteMessage(websocket.TextMessage, data)
}

func httpToWS(u string) string {
	if len(u) > 5 && u[:5] == "https" {
		return "wss" + u[5:]
	}
	if len(u) > 4 && u[:4] == "http" {
		return "ws" + u[4:]
	}
	return u
}

func min(a, b time.Duration) time.Duration {
	if a < b {
		return a
	}
	return b
}
