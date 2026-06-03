//go:build !linux

package updater

import "os"

func syscallExec(path string, args, env []string) error {
	os.Exit(0)
	return nil
}
