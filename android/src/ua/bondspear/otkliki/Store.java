package ua.bondspear.otkliki;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

// Список откликов с GitHub, ключ владельца и сверка адреса.
public final class Store {
    public static final String BASE = "https://raw.githubusercontent.com/bondspear2020-maker/voice-assistant/main/android/";
    static final long HOUR = 3600_000L;

    private static Store inst;
    public static synchronized Store get(Context c) {
        if (inst == null) { inst = new Store(c.getApplicationContext()); inst.load(); }
        return inst;
    }

    final Context ctx;
    final SharedPreferences prefs;
    private List<Engine.Pat> patterns = Engine.defaults();
    private Map<String, String> items = new HashMap<>();
    private String updated = "", check = "";
    private int count = 0;

    private Store(Context c) { ctx = c; prefs = c.getSharedPreferences("otkliki", Context.MODE_PRIVATE); }

    File file() { return new File(ctx.getFilesDir(), "jobs.json"); }

    public synchronized void load() {
        try { parse(new String(read(new FileInputStream(file())), StandardCharsets.UTF_8)); }
        catch (Exception ignored) { /* списка ещё нет */ }
    }

    private void parse(String text) throws Exception {
        JSONObject j = new JSONObject(text);
        JSONObject it = j.getJSONObject("items");
        Map<String, String> m = new HashMap<>();
        for (Iterator<String> k = it.keys(); k.hasNext(); ) { String h = k.next(); m.put(h, it.getString(h)); }
        List<Engine.Pat> p = Engine.defaults();
        JSONArray pa = j.optJSONArray("patterns");
        if (pa != null && pa.length() > 0) {
            p.clear();
            for (int i = 0; i < pa.length(); i++) {
                JSONObject o = pa.getJSONObject(i);
                p.add(new Engine.Pat(o.getString("site"), o.optString("name", o.getString("site")), o.getString("re")));
            }
        }
        items = m; patterns = p;
        updated = j.optString("updated", ""); check = j.optString("check", ""); count = j.optInt("count", m.size());
    }

    public synchronized List<Engine.Pat> patterns() { return patterns; }
    public synchronized int count() { return count; }
    public synchronized String updated() { return updated; }
    public synchronized boolean loaded() { return !check.isEmpty(); }
    public long lastFetch() { return prefs.getLong("lastFetch", 0); }

    public String secret() { return prefs.getString("secret", ""); }
    public void setSecret(String s) { prefs.edit().putString("secret", s == null ? "" : s.trim()).apply(); }
    // null — ключ не задан, true/false — подходит ли к списку.
    public synchronized Boolean secretOk() {
        String s = secret();
        if (s.isEmpty()) return null;
        if (check.isEmpty()) return null;
        return Engine.checkOf(s).equals(check);
    }

    // Скачать свежий список. Возвращает число вакансий.
    public int refresh() throws Exception {
        byte[] data = fetch(BASE + "jobs.json?t=" + System.currentTimeMillis());
        String text = new String(data, StandardCharsets.UTF_8);
        synchronized (this) {
            parse(text);
            try (FileOutputStream o = new FileOutputStream(file())) { o.write(data); }
            prefs.edit().putLong("lastFetch", System.currentTimeMillis()).apply();
            return count;
        }
    }

    public void refreshIfOld(long maxAge) {
        if (System.currentTimeMillis() - lastFetch() < maxAge && loaded()) return;
        try { refresh(); } catch (Exception ignored) { /* нет сети — сверим по старому списку */ }
    }

    public static final class Result {
        public Engine.Hit hit;        // null — адрес не похож на вакансию
        public boolean found;
        public JSONObject info;       // c — компания, t — вакансия, s — статус, d — дата, r — готовность
        public String problem;        // нет ключа, нет списка и т. п.
    }

    public synchronized Result check(String url) {
        Result r = new Result();
        r.hit = Engine.match(url, patterns);
        if (r.hit == null) return r;
        Boolean ok = secretOk();
        if (!loaded()) { r.problem = "Список откликов ещё не загружен. Откройте приложение «Отклики» и нажмите «Обновить список»."; return r; }
        if (ok == null) { r.problem = "Введите ключ в приложении «Отклики» — без него список не прочитать."; return r; }
        if (!ok) { r.problem = "Ключ в приложении «Отклики» не подходит к списку. Проверьте его в таблице."; return r; }
        String enc = items.get(Engine.hashKey(secret(), r.hit.key));
        if (enc != null) {
            r.found = true;
            try { r.info = new JSONObject(Engine.decrypt(secret(), r.hit.key, enc)); } catch (Exception ignored) { r.info = new JSONObject(); }
        }
        return r;
    }

    static byte[] fetch(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000); c.setReadTimeout(60000);
        c.setRequestProperty("Cache-Control", "no-cache");
        try {
            int code = c.getResponseCode();
            if (code != 200) throw new Exception("GitHub ответил " + code);
            return read(c.getInputStream());
        } finally { c.disconnect(); }
    }

    static byte[] read(InputStream in) throws Exception {
        try (InputStream i = in) {
            ByteArrayOutputStream o = new ByteArrayOutputStream();
            byte[] b = new byte[16384]; int n;
            while ((n = i.read(b)) > 0) o.write(b, 0, n);
            return o.toByteArray();
        }
    }
}
