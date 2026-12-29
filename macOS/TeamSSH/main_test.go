package main

import (
	"bufio"
	"encoding/json"
	"golang.org/x/crypto/ssh"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

func testRoom(t *testing.T) (*room, string, <-chan event) {
	t.Helper()
	echo, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { echo.Close() })
	go func() {
		for {
			conn, err := echo.Accept()
			if err != nil {
				return
			}
			go func() { defer conn.Close(); io.Copy(conn, conn) }()
		}
	}()
	src, w := io.Pipe()
	r, err := newRoom(grant{echo.Addr().(*net.TCPAddr).Port, strings.Repeat("a", 43)}, w)
	if err != nil {
		t.Fatal(err)
	}
	events := make(chan event, 16)
	go func() {
		d := json.NewDecoder(src)
		for {
			var e event
			if d.Decode(&e) != nil {
				return
			}
			events <- e
		}
	}()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go r.serve(listener)
	t.Cleanup(func() { r.close(); w.Close() })
	ready := next(t, events, "ready")
	if strings.Contains(ready.QR, r.Token) || !strings.Contains(ready.QR, r.pin+":"+r.code) {
		t.Fatal("unexpected QR")
	}
	return r, listener.Addr().String(), events
}

func next(t *testing.T, events <-chan event, name string) event {
	t.Helper()
	select {
	case e := <-events:
		if e.Event != name {
			t.Fatalf("expected %s got %s", name, e.Event)
		}
		return e
	case <-time.After(3 * time.Second):
		t.Fatal("missing " + name)
	}
	return event{}
}

func TestPairForwardResume(t *testing.T) {
	r, addr, events := testRoom(t)
	key := strings.Repeat("b", 43)
	pair := "pair:" + r.code + ":" + key
	dial := func(pass string) (*ssh.Client, error) {
		return ssh.Dial("tcp4", addr, &ssh.ClientConfig{User: "team", Auth: []ssh.AuthMethod{ssh.Password(pass)}, HostKeyCallback: ssh.FixedHostKey(r.signer.PublicKey()), Timeout: 3 * time.Second})
	}
	if _, err := dial("resume:" + key); err == nil {
		t.Fatal("unauthorized")
	}
	ready := make(chan *ssh.Client, 1)
	go func() { c, _ := dial(pair); ready <- c }()
	next(t, events, "request")
	r.answer(true)
	c := <-ready
	if c == nil {
		t.Fatal("pair failed")
	}
	next(t, events, "connected")
	if _, err := c.NewSession(); err == nil {
		t.Fatal("shell session")
	}
	if _, err := c.Listen("tcp", loopback+":0"); err == nil {
		t.Fatal("reverse forward")
	}
	if _, err := c.Dial("tcp", loopback+":80"); err == nil {
		t.Fatal("unrelated port")
	}
	token, err := c.Dial("tcp", loopback+":1")
	if err != nil {
		t.Fatal(err)
	}
	value, err := bufio.NewReader(token).ReadString('\n')
	if err != nil || value != r.Token+"\n" {
		t.Fatal("token")
	}
	token.Close()
	tcp, err := c.Dial("tcp", net.JoinHostPort(loopback, strconv.Itoa(r.Port)))
	if err != nil {
		t.Fatal(err)
	}
	tcp.Write([]byte("test\n"))
	value, err = bufio.NewReader(tcp).ReadString('\n')
	if err != nil || value != "test\n" {
		t.Fatal("forward")
	}
	tcp.Close()
	c.Close()
	next(t, events, "disconnected")
	if _, err = dial(pair); err == nil {
		t.Fatal("replayed")
	}
	if _, err = dial("resume:" + strings.Repeat("c", 43)); err == nil {
		t.Fatal("wrong device")
	}
	c, err = dial("resume:" + key)
	if err != nil {
		t.Fatal(err)
	}
	next(t, events, "connected")
	r.close()
	if err = c.Wait(); err == nil {
		t.Fatal("expected disconnect")
	}
}
func TestRejectAndExpire(t *testing.T) {
	for _, reject := range []bool{true, false} {
		r, _, events := testRoom(t)
		pass := "pair:" + r.code + ":" + strings.Repeat("b", 43)
		if reject {
			done := make(chan error, 1)
			go func() { done <- r.authorize("127.0.0.1:1111", pass) }()
			next(t, events, "request")
			r.answer(false)
			if <-done == nil {
				t.Fatal("rejection ignored")
			}
		} else {
			r.mu.Lock()
			r.deadline = time.Now().Add(-time.Minute)
			r.mu.Unlock()
			if r.authorize("127.0.0.1:1111", pass) == nil {
				t.Fatal("expired")
			}
		}
	}
}

// Integration entry point for synthetic clients. Only the test executable
// binds loopback, so tests never publish a grant on the physical network.
func TestLoopbackFixture(t *testing.T) {
	if os.Getenv("TEAM_SSH_FIXTURE") != "1" {
		return
	}
	run(net.ParseIP(loopback))
}
