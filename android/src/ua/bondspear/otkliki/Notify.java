package ua.bondspear.otkliki;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import org.json.JSONObject;

// Уведомления: результат сверки и новая версия приложения.
final class Notify {
    private Notify() {}
    static final String CH_CHECK = "check", CH_UPDATE = "update";

    static void channels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CH_CHECK, "Проверка вакансий", NotificationManager.IMPORTANCE_HIGH));
        nm.createNotificationChannel(new NotificationChannel(CH_UPDATE, "Обновления приложения", NotificationManager.IMPORTANCE_DEFAULT));
    }

    static String date(String iso) {
        // 2026-12-22 → 22.12.2026
        if (iso != null && iso.matches("\\d{4}-\\d{2}-\\d{2}.*")) return iso.substring(8, 10) + "." + iso.substring(5, 7) + "." + iso.substring(0, 4);
        return iso == null ? "" : iso;
    }

    // Заголовок и текст для результата (их же показывает окно приложения).
    static String[] texts(Store.Result r) {
        if (r.hit == null) return new String[] { "Это не вакансия", "Адрес не похож на страницу вакансии с Djinni, Work.ua, robota.ua, Jooble или DOU." };
        if (r.problem != null) return new String[] { "Отклики: не могу проверить", r.problem };
        if (!r.found) return new String[] { "Нет в откликах", r.hit.siteName + ", вакансия " + r.hit.id + ": вы на неё ещё не откликались." };
        JSONObject i = r.info == null ? new JSONObject() : r.info;
        String head = i.optString("c", "");
        String t = i.optString("t", "");
        StringBuilder sb = new StringBuilder();
        if (!t.isEmpty()) sb.append(t).append('\n');
        if (!i.optString("s").isEmpty()) sb.append("Статус: ").append(i.optString("s"));
        if (!i.optString("d").isEmpty()) sb.append(sb.length() > 0 && sb.charAt(sb.length() - 1) != '\n' ? " · " : "").append("отклик ").append(date(i.optString("d")));
        if (i.has("r")) sb.append(" · готовность ").append(i.optInt("r")).append('%');
        return new String[] { "✅ Есть в откликах" + (head.isEmpty() ? "" : ": " + head), sb.toString().trim() };
    }

    static void result(Context c, Store.Result r) {
        String[] t = texts(r);
        Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(c, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(c, CH_CHECK)
            .setSmallIcon(R.drawable.ic_note)
            .setColor(r.found ? 0xFF1F9D55 : 0xFF888888)
            .setContentTitle(t[0]).setContentText(t[1])
            .setStyle(new Notification.BigTextStyle().bigText(t[1]))
            .setContentIntent(pi).setAutoCancel(true)
            .setTimeoutAfter(5 * 60_000L)
            .build();
        try { c.getSystemService(NotificationManager.class).notify(1000, n); } catch (SecurityException ignored) { /* уведомления запрещены */ }
    }

    static void update(Context c, String version) {
        Intent open = new Intent(c, MainActivity.class).setAction(MainActivity.ACTION_UPDATE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(c, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(c, CH_UPDATE)
            .setSmallIcon(R.drawable.ic_note)
            .setContentTitle("Отклики: новая версия " + version)
            .setContentText("Нажмите, чтобы обновить приложение.")
            .setContentIntent(pi).setAutoCancel(true)
            .build();
        try { c.getSystemService(NotificationManager.class).notify(2000, n); } catch (SecurityException ignored) {}
    }
}
