package app.relaycomb.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Base64;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Device-local encrypted pairing and per-grant journal. */
final class TeamVault {
    private static final String ALIAS = "relaycomb.team.mobile.v1";
    private final SharedPreferences preferences;

    TeamVault(Context context) {
        preferences = context.getSharedPreferences(ALIAS, Context.MODE_PRIVATE);
    }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    synchronized boolean hasPairing() { return preferences.contains("data"); }

    // SharedPreferences updates its memory cache even when the disk write fails.
    // Roll that cache back too, including the encrypted journal for the prior grant.
    static boolean replace(SharedPreferences store, String iv, String data) {
        String oldIv = store.getString("iv", null);
        String oldData = store.getString("data", null);
        String oldJournal = store.getString("journal", null);
        if (store.edit().putString("iv", iv).putString("data", data).remove("journal").commit()) return true;
        store.edit().putString("iv", oldIv).putString("data", oldData)
                .putString("journal", oldJournal).commit();
        return false;
    }

    synchronized boolean forget(TeamInvite expected) {
        TeamInvite saved = load();
        if (expected == null) {
            // Only reset an unreadable record if it is still unreadable at confirmation.
            if (saved != null || !hasPairing()) return false;
        } else if (saved == null || !saved.saved().equals(expected.saved())) return false;
        return replace(preferences, null, null);
    }

    synchronized boolean save(TeamInvite invite) {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] bytes = cipher.doFinal(invite.saved().getBytes(StandardCharsets.US_ASCII));
            return replace(preferences, TeamInvite.encode(cipher.getIV()), TeamInvite.encode(bytes));
        } catch (Exception unavailable) {
            return false;
        }
    }

    synchronized TeamInvite load() {
        String encoded = preferences.getString("data", null);
        if (encoded == null) return null;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            Base64.Decoder decoder = Base64.getUrlDecoder();
            cipher.init(Cipher.DECRYPT_MODE, key(),
                    new GCMParameterSpec(128, decoder.decode(preferences.getString("iv", ""))));
            return TeamInvite.parse(new String(cipher.doFinal(decoder.decode(encoded)),
                    StandardCharsets.US_ASCII), false);
        } catch (Exception unavailable) {
            return null;
        }
    }

    private void verifyGrant(TeamInvite current) {
        TeamInvite saved = load();
        if (saved == null || !saved.saved().equals(current.saved())) throw new IllegalStateException();
    }

    static byte[] binding(TeamInvite grant) {
        return ("team-journal-v1/" + grant.saved()).getBytes(StandardCharsets.US_ASCII);
    }

    static String decrypt(SecretKey key, TeamInvite grant, String sealed) throws Exception {
        String[] parts = sealed.split(":", -1);
        if (parts.length != 2) throw new IllegalArgumentException();
        Base64.Decoder decoder = Base64.getUrlDecoder();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, decoder.decode(parts[0])));
        cipher.updateAAD(binding(grant));
        return new String(cipher.doFinal(decoder.decode(parts[1])), StandardCharsets.UTF_8);
    }

    static String encrypt(SecretKey key, TeamInvite grant, String text) throws Exception {
        byte[] data = text.getBytes(StandardCharsets.UTF_8);
        if (data.length > TeamJournal.LIMIT) throw new IllegalArgumentException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        cipher.updateAAD(binding(grant));
        return TeamInvite.encode(cipher.getIV()) + ":" + TeamInvite.encode(cipher.doFinal(data));
    }

    synchronized String readJournal(TeamInvite grant) throws Exception {
        verifyGrant(grant);
        String text = preferences.getString("journal", null);
        return text == null ? null : decrypt(key(), grant, text);
    }

    synchronized void writeJournal(TeamInvite grant, String text) throws Exception {
        verifyGrant(grant);
        String encrypted = encrypt(key(), grant, text);
        if (!preferences.edit().putString("journal",encrypted).commit()) throw new IllegalStateException();
    }
}
