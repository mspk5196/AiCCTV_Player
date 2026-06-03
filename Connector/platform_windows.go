//go:build windows

package main

import (
	"log"

	"github.com/mspk/connector/install"
)

func runInstallPlatform() {
	if err := install.Install(); err != nil {
		log.Fatalf("install failed: %v", err)
	}
}

func runUninstallPlatform() {
	if err := install.Uninstall(); err != nil {
		log.Fatalf("uninstall failed: %v", err)
	}
}
