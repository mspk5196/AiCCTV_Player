# MSPK Connector build targets

BINARY  = mspk-connector
VERSION = 0.1.0

.PHONY: build windows linux-arm64 linux-arm install-pi

# Local dev build (current OS/arch)
build:
	go build -ldflags="-s -w" -o $(BINARY) .

# Windows amd64 — testing vehicle
windows:
	GOOS=windows GOARCH=amd64 go build -ldflags="-s -w" -o $(BINARY).exe .

# Orange Pi / Raspberry Pi 4 — production target (64-bit ARM)
linux-arm64:
	GOOS=linux GOARCH=arm64 go build -ldflags="-s -w" -o $(BINARY)-linux-arm64 .

# Raspberry Pi Zero 2 W / older Pi — 32-bit ARM
linux-arm:
	GOOS=linux GOARCH=arm GOARM=7 go build -ldflags="-s -w" -o $(BINARY)-linux-arm .

# Copy binary + service file to a Pi via SSH (set PI_HOST=user@pi-hostname)
install-pi: linux-arm64
	scp $(BINARY)-linux-arm64 $(PI_HOST):/usr/local/bin/$(BINARY)
	scp install/connector.service $(PI_HOST):/etc/systemd/system/$(BINARY).service
	ssh $(PI_HOST) "sudo mkdir -p /etc/mspk-connector && sudo systemctl daemon-reload && sudo systemctl enable $(BINARY) && sudo systemctl start $(BINARY)"
	@echo "Installed and started on $(PI_HOST)"
