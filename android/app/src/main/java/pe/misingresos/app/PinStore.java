package pe.misingresos.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/** PIN de apertura. Solo guarda un hash con sal; estas preferencias no entran en la copia de Google. */
final class PinStore {
    private static final int ITERATIONS = 100_000;
    private static final int FREE_ATTEMPTS = 5;
    private static final long MAX_WAIT_MS = 15 * 60_000L;

    private final SharedPreferences prefs;

    PinStore(Context context) {
        prefs = context.getSharedPreferences("security_prefs", Context.MODE_PRIVATE);
    }

    boolean isEnabled() {
        return prefs.contains("hash");
    }

    /** 0 = correcto, -1 = incorrecto, mayor que 0 = segundos que hay que esperar. */
    synchronized int check(String pin) {
        long wait = waitMs();
        if (wait > 0) return (int) ((wait + 999) / 1000);
        byte[] salt = Base64.decode(prefs.getString("salt", ""), Base64.NO_WRAP);
        byte[] expected = Base64.decode(prefs.getString("hash", ""), Base64.NO_WRAP);
        if (MessageDigest.isEqual(expected, hash(pin, salt))) {
            prefs.edit().remove("fails").remove("until").commit();
            return 0;
        }
        int fails = prefs.getInt("fails", 0) + 1;
        SharedPreferences.Editor editor = prefs.edit().putInt("fails", fails);
        if (fails >= FREE_ATTEMPTS) {
            long delay = Math.min(MAX_WAIT_MS, 30_000L << Math.min(fails - FREE_ATTEMPTS, 10));
            editor.putLong("until", System.currentTimeMillis() + delay);
        }
        editor.commit();
        wait = waitMs();
        return wait > 0 ? (int) ((wait + 999) / 1000) : -1;
    }

    synchronized boolean set(String current, String pin) {
        if (pin == null || !pin.matches("\\d{4}")) return false;
        if (isEnabled() && check(current) != 0) return false;
        byte[] salt = new byte[16];
        new SecureRandom().nextBytes(salt);
        return prefs.edit().clear()
                .putString("salt", Base64.encodeToString(salt, Base64.NO_WRAP))
                .putString("hash", Base64.encodeToString(hash(pin, salt), Base64.NO_WRAP))
                .commit();
    }

    synchronized void clear() {
        prefs.edit().clear().commit();
    }

    private long waitMs() {
        long left = prefs.getLong("until", 0) - System.currentTimeMillis();
        return Math.min(left, MAX_WAIT_MS);
    }

    private static byte[] hash(String pin, byte[] salt) {
        try {
            PBEKeySpec spec = new PBEKeySpec((pin == null ? "" : pin).toCharArray(), salt, ITERATIONS, 256);
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA1").generateSecret(spec).getEncoded();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }
}
