package app.relaycomb.android;

import static org.junit.Assert.*;

import android.content.SharedPreferences;
import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

import com.jcraft.jsch.HostKeyRepository;
import java.security.MessageDigest;
import org.junit.Test;

public class TeamInviteTest {
    private static final String PIN = TeamInvite.encode(new byte[32]);
    private static final String CODE = "C" + PIN.substring(1);
    private static final String QR = "relaycomb-mobile:1:192.168.20.50:2122:9001:" + PIN + ":" + CODE;

    @Test public void failedReplacementAndRemovalKeepOldPairingAndDraft() {
        Map<String,String> old = Map.of("data","saved","iv","iv1","journal","draft");
        Map<String,String> current = new HashMap<>(old);
        AtomicBoolean fail = new AtomicBoolean(true);
        // Simulate a disk failure after SharedPreferences has changed its cache.
        ClassLoader loader = getClass().getClassLoader();
        var editor = Proxy.newProxyInstance(loader, new Class<?>[]{SharedPreferences.Editor.class},
                (self, method, args) -> {
                    if (method.getName().equals("commit")) return !fail.getAndSet(false);
                    if (method.getName().equals("remove") || args[1] == null) current.remove(args[0]);
                    else current.put((String) args[0], (String) args[1]);
                    return self;
                });
        var store = (SharedPreferences) Proxy.newProxyInstance(loader,new Class<?>[]{SharedPreferences.class},
                (self, method, args) -> method.getName().equals("edit") ? editor : current.get(args[0]));
        assertFalse(TeamVault.replace(store, "iv2", "new"));
        assertEquals(old, current);
        fail.set(true);
        assertFalse(TeamVault.replace(store, null, null));
        assertEquals(old, current);
        assertTrue(TeamVault.replace(store, "iv2", "new"));
        assertEquals(Map.of("data","new","iv","iv2"), current);
        assertTrue(TeamVault.replace(store, null, null));
        assertTrue(current.isEmpty());
    }

    @Test public void storesOnlyResumeCredentials() {
        TeamInvite invite = TeamInvite.parse(QR, true);
        assertNotNull(invite);
        assertEquals(CODE, invite.code);
        assertFalse(invite.saved().contains(CODE));
        assertNotEquals(invite.secret, TeamInvite.parse(QR, true).secret);
        assertNull(TeamInvite.parse(invite.saved(), true));
        assertNull(TeamInvite.parse(QR, false));
        TeamInvite restored = TeamInvite.parse(invite.saved(), false);
        assertNotNull(restored);
        assertEquals(invite.secret, restored.secret);
        assertEquals(PIN, restored.pin);
        assertNull(restored.code);
    }

    @Test public void rejectsMalformedOrNonLanInvites() {
        for (String host : new String[]{"10.0.0.3","172.16.2.1","172.31.20.1"}) {
            assertNotNull(TeamInvite.parse(QR.replace("192.168.20.50", host), true));
        }
        for (String host : new String[]{"localhost","127.0.0.1","192.168.020.50","10.0.0.256",
                "198.51.100.1","172.32.0.1","127.1","10.0.0.1@example.org"}) {
            assertNull(TeamInvite.parse(QR.replace("192.168.20.50", host), true));
        }
        for (String bad : new String[]{QR + "=", QR + ":extra", QR.replace(":1:",":2:"),
                QR.replace("2122","1023"), QR.replace("9001","65536"), QR.replace(PIN,"x"),
                QR.replace(CODE,"x"), QR.substring(0,QR.length()-1)+"B"}) {
            assertNull(TeamInvite.parse(bad, true));
        }
    }

    @Test public void pinsExactWireKey() throws Exception {
        byte[] wire = {1,2,3,4};
        String expected = TeamInvite.encode(MessageDigest.getInstance("SHA-256").digest(wire));
        TeamTunnel.Pin pin = new TeamTunnel.Pin(expected);
        assertEquals(HostKeyRepository.OK, pin.check("team",wire));
        wire[0]++;
        assertEquals(HostKeyRepository.CHANGED, pin.check("team",wire));
        assertTrue(pin.mismatch);
    }

    @Test public void foldReportsRelativeCoordinatesAndClearsOldAxis() {
        String book = FoldGeometry.teamScript(FoldGeometry.compute(410,0,430,800,true,10,100,800,700,2));
        assertTrue(book.contains("x:200,y:0,width:10,height:350,axis:\"vertical\""));
        String table = FoldGeometry.teamScript(FoldGeometry.compute(0,400,800,400,false,0,80,800,720,2));
        assertTrue(table.contains("x:0,y:160,width:400,height:0,axis:\"horizontal\""));
        assertTrue(FoldGeometry.teamScript(null).contains("delete root.dataset.teamFold"));
    }

    @Test public void journalBoundToGrant() throws Exception {
        var generator = javax.crypto.KeyGenerator.getInstance("AES");
        generator.init(256);
        var key = generator.generateKey();
        TeamInvite first = TeamInvite.parse(QR,true);
        String draft = "加密草稿🖋";
        String sealed = TeamVault.encrypt(key,first,draft);
        assertFalse(sealed.contains(draft));
        assertNotEquals(sealed, TeamVault.encrypt(key,first,draft));
        assertEquals(draft, TeamVault.decrypt(key,TeamInvite.parse(first.saved(),false),sealed));
        var otherProject = TeamInvite.parse(first.saved().replace(":9001:",":9002:"),false);
        assertThrows(javax.crypto.AEADBadTagException.class, () -> TeamVault.decrypt(key,otherProject,sealed));
        assertThrows(javax.crypto.AEADBadTagException.class, () -> TeamVault.decrypt(key,TeamInvite.parse(QR,true),sealed));
        assertThrows(IllegalArgumentException.class, () -> TeamVault.encrypt(key,first,"文".repeat(90000)));
    }
}
