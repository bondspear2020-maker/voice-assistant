package ua.bondspear.otkliki;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

// Обновление приложения с GitHub: android/version.json и android/otkliki.apk в ветке main.
final class Updater {
    private Updater() {}
    static final long CHECK_EVERY = 12 * Store.HOUR;

    static final class Latest {
        int code; String name, apk, sha256, notes;
    }

    static int current(Context c) {
        try {
            android.content.pm.PackageInfo i = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return android.os.Build.VERSION.SDK_INT >= 28 ? (int) i.getLongVersionCode() : i.versionCode;
        } catch (PackageManager.NameNotFoundException e) { return 0; }
    }

    static String currentName(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; }
        catch (PackageManager.NameNotFoundException e) { return "?"; }
    }

    static Latest latest() throws Exception {
        JSONObject j = new JSONObject(new String(Store.fetch(Store.BASE + "version.json?t=" + System.currentTimeMillis()), StandardCharsets.UTF_8));
        Latest l = new Latest();
        l.code = j.getInt("versionCode"); l.name = j.getString("versionName");
        l.apk = j.optString("apk", "otkliki.apk"); l.sha256 = j.optString("sha256", ""); l.notes = j.optString("notes", "");
        return l;
    }

    // Раз в 12 часов: если вышла новая версия — уведомление.
    static void checkQuietly(Context c) {
        SharedPreferences p = c.getSharedPreferences("otkliki", Context.MODE_PRIVATE);
        long now = System.currentTimeMillis();
        if (now - p.getLong("lastUpdateCheck", 0) < CHECK_EVERY) return;
        p.edit().putLong("lastUpdateCheck", now).apply();
        try {
            Latest l = latest();
            if (l.code > current(c)) Notify.update(c, l.name);
        } catch (Exception ignored) {}
    }

    // Скачать, проверить отпечаток и отдать Android на установку (он спросит подтверждение).
    static void install(Context c, Latest l) throws Exception {
        byte[] apk = Store.fetch(Store.BASE + l.apk + "?v=" + l.code);
        if (!l.sha256.isEmpty() && !l.sha256.equalsIgnoreCase(Engine.sha256(apk)))
            throw new Exception("файл обновления повреждён (не совпал отпечаток), попробуйте позже");
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        sp.setAppPackageName(c.getPackageName());
        int id = pi.createSession(sp);
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (OutputStream o = s.openWrite("otkliki.apk", 0, apk.length)) {
                o.write(apk);
                s.fsync(o);
            }
            Intent i = new Intent(c, UpdateReceiver.class);
            PendingIntent pend = PendingIntent.getBroadcast(c, id, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
            s.commit(pend.getIntentSender());
        }
    }
}
