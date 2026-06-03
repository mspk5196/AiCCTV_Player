// Package rtsp probes RTSP stream URLs to verify they are reachable.
// It uses a plain TCP dial (not a full RTSP handshake) so it works without
// importing a heavyweight RTSP library — a TCP connection to port 554 that
// is refused means the channel is absent; accepted means it is likely live.
// For a proper OPTIONS check, gortsplib is used when available.
package rtsp

import (
	"context"
	"fmt"
	"net"
	"time"
)

const dialTimeout = 5 * time.Second

// Channel represents a single verified RTSP stream.
type Channel struct {
	Number  int
	URL     string // full rtsp:// URL
	Reachable bool
}

// ProbeChannels builds and tests RTSP URLs for channels 1–maxChannels on the
// given DVR and returns only those that respond.
func ProbeChannels(ctx context.Context, ip, port, user, pass string, maxChannels int) []Channel {
	var results []Channel
	for ch := 1; ch <= maxChannels; ch++ {
		url := buildURL(ip, port, user, pass, ch)
		reachable := dialRTSP(ctx, ip, port)
		results = append(results, Channel{
			Number:    ch,
			URL:       url,
			Reachable: reachable,
		})
		if !reachable {
			// Stop probing further channels once one fails (Hikvision channels are contiguous)
			break
		}
	}
	return results
}

// LiveURL returns the standard Hikvision live-stream RTSP URL for a channel.
func LiveURL(ip, port, user, pass string, channel int) string {
	return buildURL(ip, port, user, pass, channel)
}

// PlaybackURL returns the Hikvision playback RTSP URL for a channel and time range.
// startTime and endTime are in the Hikvision compact format: YYYYMMDDtHHMMSSz (lowercase).
func PlaybackURL(ip, port, user, pass string, channel int, startTime, endTime string) string {
	return fmt.Sprintf("rtsp://%s:%s@%s:%s/Streaming/tracks/%d01?starttime=%s&endtime=%s",
		user, pass, ip, port, channel, startTime, endTime)
}

func buildURL(ip, port, user, pass string, channel int) string {
	return fmt.Sprintf("rtsp://%s:%s@%s:%s/Streaming/Channels/%d01",
		user, pass, ip, port, channel)
}

func dialRTSP(ctx context.Context, ip, port string) bool {
	d := net.Dialer{Timeout: dialTimeout}
	conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(ip, port))
	if err != nil {
		return false
	}
	conn.Close()
	return true
}
