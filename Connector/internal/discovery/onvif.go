// Package discovery implements ONVIF WS-Discovery to locate DVRs on the LAN.
// It sends a UDP multicast probe to 239.255.255.250:3702 and collects ProbeMatch
// responses. For Hikvision devices it also queries the ISAPI endpoint to confirm
// the device is a DVR and read the channel count.
package discovery

import (
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

const (
	wsDiscoveryAddr = "239.255.255.250:3702"
	probeTimeout    = 4 * time.Second
)

// Device holds the discovered DVR information.
type Device struct {
	IP       string
	XAddrs   []string // ONVIF service URLs
	Model    string
	Channels int
}

// probeXML is a minimal WS-Discovery Probe message.
const probeXML = `<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"
            xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing"
            xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery">
  <s:Header>
    <a:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</a:Action>
    <a:MessageID>uuid:probe-mspk-connector</a:MessageID>
    <a:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To>
  </s:Header>
  <s:Body>
    <d:Probe>
      <d:Types>dn:NetworkVideoTransmitter</d:Types>
    </d:Probe>
  </s:Body>
</s:Envelope>`

type probeMatch struct {
	XMLName xml.Name `xml:"Envelope"`
	Body    struct {
		ProbeMatches struct {
			Matches []struct {
				XAddrs string `xml:"XAddrs"`
			} `xml:"ProbeMatch"`
		} `xml:"ProbeMatches"`
	} `xml:"Body"`
}

// Discover sends a WS-Discovery probe and returns all responding devices.
func Discover(ctx context.Context) ([]Device, error) {
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{Port: 0})
	if err != nil {
		return nil, fmt.Errorf("udp listen: %w", err)
	}
	defer conn.Close()

	dst, _ := net.ResolveUDPAddr("udp4", wsDiscoveryAddr)
	if _, err := conn.WriteToUDP([]byte(probeXML), dst); err != nil {
		return nil, fmt.Errorf("probe send: %w", err)
	}

	deadline := time.Now().Add(probeTimeout)
	conn.SetReadDeadline(deadline)

	seen := map[string]bool{}
	var devices []Device

	buf := make([]byte, 8192)
	for {
		n, remote, err := conn.ReadFromUDP(buf)
		if err != nil {
			break // timeout or context done
		}
		ip := remote.IP.String()
		if seen[ip] {
			continue
		}
		seen[ip] = true

		var match probeMatch
		if err := xml.Unmarshal(buf[:n], &match); err != nil {
			continue
		}
		var xaddrs []string
		for _, m := range match.Body.ProbeMatches.Matches {
			for _, x := range strings.Fields(m.XAddrs) {
				xaddrs = append(xaddrs, x)
			}
		}
		dev := Device{IP: ip, XAddrs: xaddrs}
		enrichFromISAPI(ctx, &dev)
		devices = append(devices, dev)
	}
	return devices, nil
}

// enrichFromISAPI queries the Hikvision ISAPI endpoint to get model and channel count.
// Silently skips on any error (device may not be Hikvision).
func enrichFromISAPI(ctx context.Context, dev *Device) {
	url := fmt.Sprintf("http://%s/ISAPI/System/deviceInfo", dev.IP)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return
	}
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusUnauthorized {
		return
	}

	// Even a 401 confirms it's a Hikvision device; parse model if 200.
	if resp.StatusCode == http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		var info struct {
			Model string `xml:"model"`
		}
		xml.Unmarshal(body, &info)
		if info.Model != "" {
			dev.Model = info.Model
		}
	}

	// Probe channel count via ISAPI streaming channels list (requires auth, so we
	// just count 401 responses per channel up to 16 as a presence signal).
	dev.Channels = probeChannelCount(dev.IP)
}

// probeChannelCount sends HEAD requests for channels 1–16 and returns how many
// respond (even with 401 — the path exists on the device).
func probeChannelCount(ip string) int {
	client := &http.Client{Timeout: 2 * time.Second}
	count := 0
	for ch := 1; ch <= 16; ch++ {
		url := fmt.Sprintf("http://%s/ISAPI/Streaming/channels/%d01", ip, ch)
		resp, err := client.Head(url)
		if err != nil {
			break
		}
		resp.Body.Close()
		if resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusUnauthorized {
			count++
		} else {
			break
		}
	}
	return count
}
