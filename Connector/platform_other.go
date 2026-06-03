//go:build !windows

package main

import "log"

func runInstallPlatform() {
	log.Println("Service install is only supported on Windows. On Linux, use the provided systemd unit file.")
}

func runUninstallPlatform() {
	log.Println("Service uninstall is only supported on Windows.")
}
