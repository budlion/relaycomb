package app.relaycomb.android;

import com.jcraft.jsch.ChannelDirectTCPIP;
import com.jcraft.jsch.HostKey;
import com.jcraft.jsch.HostKeyRepository;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.UserInfo;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/** Reserve the exact loopback origin across SSH reconnects. Never forward to another service. */
final class TeamTunnel implements Closeable {
    static final class Refused extends IOException {
        Refused(String message) { super(message); }
    }

    static final class Pin implements HostKeyRepository {
        private final String expected;
        volatile boolean mismatch;
        Pin(String pin) { expected = pin; }
        @Override public int check(String name, byte[] key) {
            try {
                mismatch = !expected.equals(TeamInvite.encode(MessageDigest.getInstance("SHA-256").digest(key)));
                return mismatch ? CHANGED : OK;
            } catch (NoSuchAlgorithmException e) { throw new AssertionError(e); }
        }
        @Override public void add(HostKey key, UserInfo user) { }
        @Override public void remove(String name, String type) { }
        @Override public void remove(String name, String type, byte[] key) { }
        @Override public String getKnownHostsRepositoryID() { return "Team"; }
        @Override public HostKey[] getHostKey() { return new HostKey[0]; }
        @Override public HostKey[] getHostKey(String host, String type) { return getHostKey(); }
    }

    private static final String LOOP = "127.0.0.1";
    private final ServerSocket listener;
    private final ExecutorService io = Executors.newCachedThreadPool();
    private final Semaphore slots = new Semaphore(16);
    private volatile Session active;
    private volatile Session connecting;

    TeamTunnel(int port) throws IOException {
        listener = new ServerSocket();
        try {
            listener.setReuseAddress(false);
            listener.bind(new InetSocketAddress(LOOP, port));
        } catch (IOException e) {
            listener.close();
            throw new Refused("本机端口不可用，请关闭其他工作台后再试。");
        }
        io.execute(this::accept);
    }

    private void accept() {
        while (!listener.isClosed()) {
            try {
                Socket socket = listener.accept();
                Session current = active;
                if (current == null || !current.isConnected() || !slots.tryAcquire()) {
                    socket.close();
                    continue;
                }
                try {
                    io.execute(() -> bridge(current, socket));
                } catch (java.util.concurrent.RejectedExecutionException closing) {
                    socket.close();
                    return;
                }
            } catch (IOException closed) { return; }
        }
    }

    private static ChannelDirectTCPIP channel(Session ssh, int port) throws JSchException {
        ChannelDirectTCPIP channel = (ChannelDirectTCPIP) ssh.openChannel("direct-tcpip");
        channel.setHost(LOOP);
        channel.setPort(port);
        channel.setOrgIPAddress(LOOP);
        channel.setOrgPort(0);
        return channel;
    }

    private void bridge(Session ssh, Socket socket) {
        ChannelDirectTCPIP stream = null;
        try (Socket client = socket) {
            client.setSoTimeout(30000);
            stream = channel(ssh, listener.getLocalPort());
            InputStream fromHost = stream.getInputStream();
            OutputStream toHost = stream.getOutputStream();
            stream.connect(7000);
            io.execute(() -> {
                try { pump(client.getInputStream(), toHost); }
                catch (IOException ignored) { }
                finally { try { toHost.close(); } catch (IOException ignored) { } }
            });
            pump(fromHost, client.getOutputStream());
        } catch (IOException | JSchException | java.util.concurrent.RejectedExecutionException ignored) {
            // A dropped tunnel fails the in-flight request. Do not replay POSTs.
        } finally {
            if (stream != null) stream.disconnect();
            slots.release();
        }
    }

    private static void pump(InputStream in, OutputStream out) throws IOException {
        byte[] b = new byte[16384];
        for (int n; (n = in.read(b)) != -1;) {
            out.write(b, 0, n);
            out.flush();
        }
    }

    boolean connected() { return active != null && active.isConnected(); }

    String connect(TeamInvite ticket) throws Exception {
        Pin pin = new Pin(ticket.pin);
        Session ssh = new JSch().getSession("team", ticket.host, ticket.ssh);
        connecting = ssh;
        try {
            if (listener.isClosed()) throw new IOException();
            ssh.setHostKeyRepository(pin);
            ssh.setConfig("StrictHostKeyChecking", "yes");
            ssh.setConfig("server_host_key", "ecdsa-sha2-nistp256");
            ssh.setConfig("kex", "ecdh-sha2-nistp256");
            ssh.setConfig("cipher.c2s", "aes128-ctr");
            ssh.setConfig("cipher.s2c", "aes128-ctr");
            ssh.setConfig("PreferredAuthentications", "password");
            ssh.setConfig("MaxAuthTries", "1");
            ssh.setPassword(ticket.code == null ? "resume:" + ticket.secret :
                    "pair:" + ticket.code + ":" + ticket.secret);
            try {
                ssh.connect(ticket.code == null ? 10000 : 70000);
            } catch (JSchException error) {
                if (pin.mismatch) throw new Refused("主机身份已变化。请在 Mac 核对后重新扫码。");
                if (error.getMessage() != null && error.getMessage().contains("Auth fail"))
                    throw new Refused("邀请已失效或未获授权。请在 Mac 重新生成二维码。");
                throw error;
            }
            ssh.setServerAliveInterval(5000);
            ssh.setServerAliveCountMax(2);
            String token = io.submit(() -> {
                ChannelDirectTCPIP grant = channel(ssh, 1);
                try {
                    InputStream in = grant.getInputStream();
                    grant.connect(5000);
                    byte[] bytes = new byte[43];
                    new java.io.DataInputStream(in).readFully(bytes);
                    if (in.read() != '\n') throw new IOException();
                    return TeamInvite.field(new String(bytes, StandardCharsets.US_ASCII));
                } finally { grant.disconnect(); }
            }).get(10, TimeUnit.SECONDS);
            active = ssh;
            if (listener.isClosed()) throw new IOException();
            return token;
        } catch (Exception failed) {
            ssh.disconnect();
            throw failed;
        } finally { connecting = null; }
    }

    @Override public void close() {
        try { listener.close(); } catch (IOException ignored) { }
        Session a = active, b = connecting;
        if (a != null) a.disconnect();
        if (b != null) b.disconnect();
        io.shutdownNow();
    }
}
