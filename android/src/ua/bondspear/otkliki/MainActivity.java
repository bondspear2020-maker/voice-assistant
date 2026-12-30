package ua.bondspear.otkliki;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

// Окно приложения: состояние, ключ, ручная проверка адреса, обновления.
public class MainActivity extends Activity {
    static final String ACTION_UPDATE = "ua.bondspear.otkliki.UPDATE";

    private Store store;
    private TextView status, result, updateInfo;
    private EditText keyField, urlField;
    private Updater.Latest latest;
    private Button updateBtn;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        store = Store.get(this);
        Notify.channels(this);
        setTitle("Отклики");
        build();
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 1);
        new Thread(() -> { store.refreshIfOld(Store.HOUR); runOnUiThread(this::refreshStatus); }).start();
        checkUpdate(ACTION_UPDATE.equals(getIntent().getAction()));
    }

    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        if (ACTION_UPDATE.equals(i.getAction())) checkUpdate(true);
    }

    @Override protected void onResume() { super.onResume(); refreshStatus(); }

    private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density); }

    private TextView text(LinearLayout box, String s, int size, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s); t.setTextSize(size); t.setTextIsSelectable(true);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, dp(10), 0, dp(4));
        box.addView(t);
        return t;
    }

    private Button button(LinearLayout box, String s, View.OnClickListener l) {
        Button btn = new Button(this);
        btn.setText(s); btn.setAllCaps(false); btn.setOnClickListener(l);
        box.addView(btn);
        return btn;
    }

    private void build() {
        ScrollView sv = new ScrollView(this);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(18), dp(8), dp(18), dp(24));
        sv.addView(box);

        status = text(box, "", 15, false);
        status.setLineSpacing(dp(3), 1f);

        text(box, "1. Проверка в браузере", 17, true);
        text(box, "Когда вы открываете вакансию с Djinni, Work.ua, robota.ua, Jooble или DOU, приходит уведомление: есть ли она в ваших откликах. Для этого включите «Отклики» в специальных возможностях Android (один раз).", 14, false);
        button(box, "Включить проверку в браузере", v -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        button(box, "Разрешить уведомления", v -> startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())));

        text(box, "2. Ключ из таблицы", 17, true);
        text(box, "Список откликов на GitHub зашифрован. Ключ лежит в вашей таблице «Отклики на вакансии», лист «Ключ приложения».", 14, false);
        keyField = new EditText(this);
        keyField.setHint("Ключ"); keyField.setSingleLine(true);
        keyField.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        keyField.setText(store.secret());
        box.addView(keyField);
        button(box, "Сохранить ключ", v -> { store.setSecret(keyField.getText().toString()); refreshStatus(); });

        text(box, "3. Список откликов", 17, true);
        button(box, "Обновить список сейчас", v -> {
            status.setText("Загружаю список…");
            new Thread(() -> {
                String msg;
                try { msg = "Загружено вакансий: " + store.refresh(); } catch (Exception e) { msg = "Не удалось загрузить: " + e.getMessage(); }
                final String m = msg;
                runOnUiThread(() -> { refreshStatus(); result.setText(m); });
            }).start();
        });

        text(box, "Проверить адрес вручную", 17, true);
        urlField = new EditText(this);
        urlField.setHint("https://www.work.ua/jobs/…"); urlField.setSingleLine(true);
        urlField.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        box.addView(urlField);
        button(box, "Проверить", v -> {
            Store.Result r = store.check(urlField.getText().toString());
            String[] t = Notify.texts(r);
            result.setText(t[0] + "\n" + t[1]);
        });
        result = text(box, "", 15, false);

        text(box, "Обновления приложения", 17, true);
        updateInfo = text(box, "Версия " + Updater.currentName(this), 14, false);
        updateBtn = button(box, "Проверить обновление", v -> {
            if (latest != null && latest.code > Updater.current(this)) installUpdate();
            else checkUpdate(false);
        });

        setContentView(sv);
    }

    private boolean serviceOn() {
        String list = Settings.Secure.getString(getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        String me = new ComponentName(this, CheckerService.class).flattenToString();
        return list != null && (list.contains(me) || list.contains(getPackageName() + "/.CheckerService"));
    }

    private void refreshStatus() {
        if (status == null) return;
        StringBuilder sb = new StringBuilder();
        sb.append(serviceOn() ? "✅ Проверка в браузере включена" : "⚠️ Проверка в браузере выключена").append('\n');
        boolean notes = getSystemService(NotificationManager.class).areNotificationsEnabled();
        sb.append(notes ? "✅ Уведомления разрешены" : "⚠️ Уведомления запрещены").append('\n');
        Boolean ok = store.secretOk();
        if (store.secret().isEmpty()) sb.append("⚠️ Ключ не введён");
        else if (ok == null) sb.append("… Ключ введён, жду список");
        else sb.append(ok ? "✅ Ключ подходит" : "❌ Ключ не подходит к списку");
        sb.append('\n');
        if (store.loaded()) {
            sb.append("✅ В списке вакансий: ").append(store.count());
            String upd = store.updated();
            if (upd.length() >= 16) sb.append(", обновлён ").append(Notify.date(upd.substring(0, 10))).append(' ').append(upd.substring(11, 16)).append(" UTC");
            long lf = store.lastFetch();
            if (lf > 0) sb.append("\nСкачан: ").append(new SimpleDateFormat("dd.MM HH:mm", Locale.ROOT).format(new Date(lf)));
        } else sb.append("⚠️ Список ещё не загружен");
        status.setText(sb.toString());
    }

    private void checkUpdate(boolean installIfNew) {
        if (updateInfo == null) return;
        updateInfo.setText("Версия " + Updater.currentName(this) + " · проверяю обновления…");
        new Thread(() -> {
            try {
                Updater.Latest l = Updater.latest();
                runOnUiThread(() -> {
                    latest = l;
                    if (l.code > Updater.current(this)) {
                        updateInfo.setText("Версия " + Updater.currentName(this) + " · доступна " + l.name + (l.notes.isEmpty() ? "" : "\n" + l.notes));
                        updateBtn.setText("Обновить до " + l.name);
                        if (installIfNew) installUpdate();
                    } else {
                        updateInfo.setText("Версия " + Updater.currentName(this) + " · это последняя");
                        updateBtn.setText("Проверить обновление");
                    }
                });
            } catch (Exception e) {
                runOnUiThread(() -> updateInfo.setText("Версия " + Updater.currentName(this) + " · не удалось проверить: " + e.getMessage()));
            }
        }).start();
    }

    private void installUpdate() {
        if (!getPackageManager().canRequestPackageInstalls()) {
            updateInfo.setText("Разрешите «Отклики» устанавливать приложения, затем нажмите «Обновить» ещё раз.");
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            return;
        }
        final Updater.Latest l = latest;
        updateInfo.setText("Скачиваю версию " + l.name + "…");
        new Thread(() -> {
            try {
                Updater.install(this, l);
                runOnUiThread(() -> updateInfo.setText("Подтвердите установку версии " + l.name + "."));
            } catch (Exception e) {
                runOnUiThread(() -> updateInfo.setText("Обновление не удалось: " + e.getMessage()));
            }
        }).start();
    }
}
