// RelayTeamSSH runs for one explicitly shared project. stdin is the lifetime
// and approval channel owned by the Mac app. No SSH accounts or shells.
package main

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

const loopback = "127.0.0.1"

var secret = regexp.MustCompile("^[a-zA-Z0-9_-]{43}$")
var denied = errors.New("access denied")

type grant struct {
	Port  int    `json:"port"`
	Token string `json:"token"`
}
type event struct {
	Event   string `json:"event"`
	QR      string `json:"qr,omitempty"`
	Address string `json:"address,omitempty"`
	Message string `json:"message,omitempty"`
}

type room struct {
	grant
	pin, code string
	signer    ssh.Signer
	output    *json.Encoder
	outputMu  sync.Mutex
	stop      chan struct{}
	once      sync.Once
	mu        sync.Mutex
	pending   chan bool
	device    [32]byte
	deadline  time.Time
	paired    bool
	active    net.Conn
}

func (r *room) emit(e event) {
	r.outputMu.Lock()
	defer r.outputMu.Unlock()
	if r.output.Encode(e) != nil {
		r.close()
	}
}
func (r *room) close()              { r.once.Do(func() { close(r.stop) }) }
func (r *room) fail(message string) { r.emit(event{Event: "error", Message: message}); r.close() }

func newRoom(g grant, w io.Writer) (*room, error) {
	if !secret.MatchString(g.Token) || g.Port < 1024 || g.Port > 65535 {
		return nil, denied
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		return nil, err
	}
	hash := sha256.Sum256(signer.PublicKey().Marshal())
	var code [32]byte
	if _, err = rand.Read(code[:]); err != nil {
		return nil, err
	}
	return &room{grant: g, signer: signer, pin: base64.RawURLEncoding.EncodeToString(hash[:]),
		code: base64.RawURLEncoding.EncodeToString(code[:]), output: json.NewEncoder(w), stop: make(chan struct{}),
		deadline: time.Now().Add(time.Minute)}, nil
}

func (r *room) authenticate(meta ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
	if meta.User() != "team" || len(pass) > 100 {
		return nil, denied
	}
	return nil, r.authorize(meta.RemoteAddr().String(), string(pass))
}

func (r *room) authorize(addr, pass string) error {
	fields := strings.Split(pass, ":")
	key := fields[len(fields)-1]
	if !secret.MatchString(key) {
		return denied
	}
	digest := sha256.Sum256([]byte(key))
	r.mu.Lock()
	defer r.mu.Unlock()
	select {
	case <-r.stop:
		return denied
	default:
	}
	if r.paired {
		if len(fields) == 2 && fields[0] == "resume" && subtle.ConstantTimeCompare(r.device[:], digest[:]) == 1 {
			return nil
		}
		return denied
	}
	if r.pending != nil || time.Now().After(r.deadline) || len(fields) != 3 || fields[0] != "pair" ||
		subtle.ConstantTimeCompare([]byte(fields[1]), []byte(r.code)) != 1 {
		return denied
	}
	r.code = ""
	reply := make(chan bool, 1)
	r.pending = reply
	r.mu.Unlock()
	host, _, _ := net.SplitHostPort(addr)
	r.emit(event{Event: "request", Address: host})
	timer := time.NewTimer(time.Minute)
	defer timer.Stop()
	approved := false
	select {
	case approved = <-reply:
	case <-timer.C:
	case <-r.stop:
	}
	r.mu.Lock()
	r.pending = nil
	if !approved {
		r.fail("rejected")
		return denied
	}
	r.paired = true
	r.device = digest
	return nil
}

func (r *room) answer(approved bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	select {
	case r.pending <- approved:
	default:
	}
}

type destination struct {
	Host       string
	Port       uint32
	Origin     string
	OriginPort uint32
}

func (r *room) forward(in ssh.NewChannel) {
	var dst destination
	if in.ChannelType() != "direct-tcpip" || ssh.Unmarshal(in.ExtraData(), &dst) != nil ||
		dst.Host != loopback || (dst.Port != 1 && dst.Port != uint32(r.Port)) {
		in.Reject(ssh.Prohibited, "project only")
		return
	}
	if dst.Port == 1 {
		ch, req, err := in.Accept()
		if err == nil {
			go ssh.DiscardRequests(req)
			defer ch.Close()
			io.WriteString(ch, r.Token+"\n")
		}
		return
	}
	target, err := net.DialTimeout("tcp4", net.JoinHostPort(loopback, strconv.Itoa(r.Port)), 4*time.Second)
	if err != nil {
		in.Reject(ssh.ConnectionFailed, "unavailable")
		return
	}
	defer target.Close()
	ch, req, err := in.Accept()
	if err != nil {
		return
	}
	defer ch.Close()
	go ssh.DiscardRequests(req)
	go func() { io.Copy(target, ch); target.(*net.TCPConn).CloseWrite() }()
	io.Copy(ch, target)
}
func (r *room) session(raw net.Conn) {
	defer raw.Close()
	raw.SetDeadline(time.Now().Add(85 * time.Second))
	config := &ssh.ServerConfig{PasswordCallback: r.authenticate, MaxAuthTries: 2}
	config.AddHostKey(r.signer)
	conn, incoming, requests, err := ssh.NewServerConn(raw, config)
	if err != nil {
		return
	}
	defer conn.Close()
	raw.SetDeadline(time.Time{})
	r.mu.Lock()
	if r.active != nil {
		r.active.Close()
	}
	r.active = raw
	r.emit(event{Event: "connected"})
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.active == raw {
			r.active = nil
			r.emit(event{Event: "disconnected"})
		}
	}()
	go func() {
		for req := range requests {
			if req.WantReply {
				req.Reply(req.Type == "keepalive@openssh.com", nil)
			}
		}
	}()
	slots := make(chan struct{}, 32)
	for in := range incoming {
		select {
		case slots <- struct{}{}:
			go func() { defer func() { <-slots }(); r.forward(in) }()
		default:
			in.Reject(ssh.ResourceShortage, "busy")
		}
	}
}
func (r *room) serve(l net.Listener) {
	var clients sync.Map
	go func() { <-r.stop; l.Close(); clients.Range(func(c, _ any) bool { c.(net.Conn).Close(); return true }) }()
	timeout := time.AfterFunc(time.Until(r.deadline), func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if !r.paired && r.pending == nil {
			r.fail("expired")
		}
	})
	defer timeout.Stop()
	lease := time.AfterFunc(8*time.Hour, func() { r.fail("expired") })
	defer lease.Stop()
	addr := l.Addr().(*net.TCPAddr)
	r.emit(event{Event: "ready", QR: fmt.Sprintf("relaycomb-mobile:1:%s:%d:%d:%s:%s", addr.IP, addr.Port, r.Port, r.pin, r.code)})
	slots := make(chan struct{}, 12)
	for {
		raw, err := l.Accept()
		if err != nil {
			return
		}
		clients.Store(raw, true)
		select {
		case <-r.stop:
			raw.Close()
			return
		case slots <- struct{}{}:
			go func() { defer func() { clients.Delete(raw); <-slots }(); r.session(raw) }()
		default:
			clients.Delete(raw)
			raw.Close()
		}
	}
}

// Bind a single private LAN interface, never a wildcard or public interface.
func lanIP() net.IP {
	interfaces, _ := net.Interfaces()
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 || !strings.HasPrefix(iface.Name, "en") {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, addr := range addrs {
			ip, _, _ := net.ParseCIDR(addr.String())
			if v := ip.To4(); v != nil && v.IsPrivate() {
				return v
			}
		}
	}
	return nil
}
func main() { run(lanIP()) }

func run(ip net.IP) {
	input := bufio.NewScanner(os.Stdin)
	var g grant
	if !input.Scan() || json.Unmarshal(input.Bytes(), &g) != nil {
		return
	}
	r, err := newRoom(g, os.Stdout)
	if err != nil {
		return
	}
	if ip == nil {
		r.fail("network")
		return
	}
	l, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: ip})
	if err != nil {
		r.fail("network")
		return
	}
	go func() {
		defer r.close()
		for input.Scan() {
			var msg struct {
				Approve *bool `json:"approve"`
			}
			if json.Unmarshal(input.Bytes(), &msg) != nil || msg.Approve == nil {
				return
			}
			r.answer(*msg.Approve)
		}
	}()
	r.serve(l)
}
