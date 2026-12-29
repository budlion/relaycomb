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

/** Only the resume secret and its pinned destination survive process death. */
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

    void forget() { preferences.edit().clear().apply(); }

    boolean save(TeamInvite invite) {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] bytes = cipher.doFinal(invite.saved().getBytes(StandardCharsets.US_ASCII));
            preferences.edit().putString("iv", TeamInvite.encode(cipher.getIV()))
                    .putString("data", TeamInvite.encode(bytes)).apply();
            return true;
        } catch (Exception unavailable) {
            forget();
            return false;
        }
    }

    TeamInvite load() {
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
            forget();
            return null;
        }
    }
}
