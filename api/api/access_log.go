package api

import (
	"fmt"
	"io"
	"os"
	"sync"

	"github.com/gofiber/fiber/v2"
	"github.com/gofiber/fiber/v2/middleware/logger"
)

// accessLogOutput is where the server's access log is written; tests swap it.
var accessLogOutput io.Writer = os.Stdout

// accessLogQuietPaths are polled endpoints whose 2xx responses are not
// access-logged. Matched exactly, so routes added below them stay logged.
var accessLogQuietPaths = map[string]struct{}{
	"/health/live":          {},
	"/health/ready":         {},
	"/api/v1/announcements": {},
}

// newAccessLogger returns the HTTP access-log middleware writing to out.
// The skip decision needs the final status, so it lives in Done: Fiber v2
// evaluates Next before the handler runs, when the status is still the default 200.
func newAccessLogger(out io.Writer) fiber.Handler {
	var mu sync.Mutex
	return logger.New(logger.Config{
		Output: io.Discard,
		Done: func(c *fiber.Ctx, logString []byte) {
			if isQuietAccessLog(c) {
				return
			}
			mu.Lock()
			defer mu.Unlock()
			if _, err := out.Write(logString); err != nil {
				_, _ = fmt.Fprintf(os.Stderr, "Failed to write access log: %v\n", err)
			}
		},
	})
}

func isQuietAccessLog(c *fiber.Ctx) bool {
	status := c.Response().StatusCode()
	if status < fiber.StatusOK || status >= fiber.StatusMultipleChoices {
		return false
	}
	_, quiet := accessLogQuietPaths[c.Path()]
	return quiet
}
