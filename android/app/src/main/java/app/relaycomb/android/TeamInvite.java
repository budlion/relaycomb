package app.relaycomb.android;

import java.security.SecureRandom;
import java.util.Base64;

/** QR carries a single-use pairing code, never a project bearer. */
final class TeamInvite {
    final String host, pin, code, secret;
    final int ssh, project;

    private TeamInvite(String[] f, boolean pairing) {
        host = f[2];
        ssh = port(f[3]);
        project = port(f[4]);
        pin = field(f[5]);
        code = pairing ? field(f[6]) : null;
        if (pairing) {
            byte[] random = new byte[32];
            new SecureRandom().nextBytes(random);
            secret = encode(random);
        } else {
            secret = field(f[6]);
        }
    }

    private static int port(String s) {
        if (!s.matches("[1-9][0-9]{3,4}")) throw new IllegalArgumentException();
        int p = Integer.parseInt(s);
        if (p < 1024 || p > 65535) throw new IllegalArgumentException();
        return p;
    }

    static String encode(byte[] data) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(data);
    }

    static String field(String s) {
        if (s.length() != 43 || !encode(Base64.getUrlDecoder().decode(s)).equals(s)) {
            throw new IllegalArgumentException();
        }
        return s;
    }

    static TeamInvite parse(String value, boolean pairing) {
        if (value == null || value.length() > 180) return null;
        String[] f = value.trim().split(":", -1);
        if (f.length != 7 || !f[0].equals(pairing ? "relaycomb-mobile" : "saved") || !f[1].equals("1")) return null;
        String[] ip = f[2].split("[.]", -1);
        if (ip.length != 4) return null;
        for (String part : ip) {
            if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255) return null;
        }
        int first = Integer.parseInt(ip[0]);
        int second = Integer.parseInt(ip[1]);
        if (!(first == 10 || first == 172 && second >= 16 && second <= 31
                || first == 192 && second == 168)) return null;
        try { return new TeamInvite(f, pairing); }
        catch (IllegalArgumentException invalid) { return null; }
    }

    String saved() { return "saved:1:" + host + ":" + ssh + ":" + project + ":" + pin + ":" + secret; }
}
