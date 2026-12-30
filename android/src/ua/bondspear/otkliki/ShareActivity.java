package ua.bondspear.otkliki;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.Toast;

// «Поделиться» → «Проверить в откликах»: тот же результат уведомлением, если служба выключена.
public class ShareActivity extends Activity {
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        Intent in = getIntent();
        String url = Engine.firstUrl(in == null ? null : in.getStringExtra(Intent.EXTRA_TEXT));
        if (url == null) {
            Toast.makeText(this, "В том, чем поделились, нет адреса", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        Notify.channels(this);
        Store store = Store.get(this);
        final android.content.Context app = getApplicationContext();
        new Thread(() -> {
            store.refreshIfOld(Store.HOUR);
            Store.Result r = store.check(url);
            Notify.result(app, r);
            runOnUiThread(() -> Toast.makeText(app, Notify.texts(r)[0], Toast.LENGTH_SHORT).show());
        }).start();
        finish();
    }
}
