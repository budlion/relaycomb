package main

import (
	"bytes"
	"encoding/json"
	"net"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// A blocking in-memory listener lets the production grant timer run on a virtual clock.
type grantListener struct{ closed chan struct{} }

func (l grantListener) Accept() (net.Conn, error) { <-l.closed; return nil, net.ErrClosed }
func (l grantListener) Close() error              { close(l.closed); return nil }
func (l grantListener) Addr() net.Addr            { return &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 4444} }

func TestPairedGrantExpiresAfterEightHours(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var output bytes.Buffer
		r := &room{paired: true, stop: make(chan struct{}), output: json.NewEncoder(&output), deadline: time.Now().Add(time.Minute)}
		l := grantListener{make(chan struct{})}
		go r.serve(l)
		synctest.Wait()
		time.Sleep(8*time.Hour - time.Second)
		synctest.Wait()
		select {
		case <-l.closed:
			t.Fatal("grant expired early")
		default:
		}
		time.Sleep(time.Second)
		synctest.Wait()
		select {
		case <-l.closed:
		default:
			t.Fatal("listener still active")
		}
		if !strings.Contains(output.String(), "expired") {
			t.Fatal("missing expiry notification")
		}
	})
}
