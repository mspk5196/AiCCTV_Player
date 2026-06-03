//go:build windows

// Package install registers and manages the connector as a Windows service.
// This is a temporary test vehicle; production deployment targets Orange Pi / Raspberry Pi via systemd.
package install

import (
	"fmt"
	"log"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

const serviceName = "MSPKConnector"
const serviceDesc = "MSPK DVR Cloud Connector — bridges local DVR to MSPK cloud"

// Install registers the binary as a Windows service and starts it.
func Install() error {
	exePath, err := os.Executable()
	if err != nil {
		return fmt.Errorf("get exe path: %w", err)
	}
	exePath, _ = filepath.Abs(exePath)

	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("connect to service manager (run as Administrator): %w", err)
	}
	defer m.Disconnect()

	// Check if already installed
	s, err := m.OpenService(serviceName)
	if err == nil {
		s.Close()
		return fmt.Errorf("service %q already installed", serviceName)
	}

	s, err = m.CreateService(serviceName, exePath,
		mgr.Config{
			StartType:   mgr.StartAutomatic,
			DisplayName: serviceName,
			Description: serviceDesc,
		},
		"run", // args passed to the binary when started as a service
	)
	if err != nil {
		return fmt.Errorf("create service: %w", err)
	}
	defer s.Close()

	if err := s.Start(); err != nil {
		return fmt.Errorf("start service: %w", err)
	}
	log.Printf("[install] service %q installed and started", serviceName)
	return nil
}

// Uninstall stops and removes the Windows service.
func Uninstall() error {
	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()

	s, err := m.OpenService(serviceName)
	if err != nil {
		return fmt.Errorf("service not found: %w", err)
	}
	defer s.Close()

	s.Control(svc.Stop) //nolint:errcheck — best-effort stop
	time.Sleep(2 * time.Second)
	return s.Delete()
}

// RunAsService is called when the binary detects it's running under the SCM.
// It hands control to the Windows service manager.
func RunAsService(runFn func()) {
	err := svc.Run(serviceName, &handler{run: runFn})
	if err != nil {
		log.Fatalf("[service] run error: %v", err)
	}
}

type handler struct{ run func() }

func (h *handler) Execute(_ []string, req <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending}
	go h.run()
	status <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for c := range req {
		switch c.Cmd {
		case svc.Stop, svc.Shutdown:
			status <- svc.Status{State: svc.StopPending}
			return false, 0
		}
	}
	return false, 0
}
