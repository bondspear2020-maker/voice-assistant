package ua.bondspear.otkliki;

import android.accessibilityservice.AccessibilityService;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

// Служба специальных возможностей: смотрит адресную строку браузера и сверяет адрес вакансии.
public class CheckerService extends AccessibilityService {
    // Адресные строки известных браузеров.
    static final String[] URL_IDS = {
        "url_bar", "location_bar_edit_text", "mozac_browser_toolbar_url_view", "url_field",
        "bro_omnibar_address_title_text", "search_box_text", "address_bar_edit_text"
    };
    static final long REPEAT = 10 * 60_000L;   // одну вакансию не проверяем чаще раза в 10 минут

    private final Map<String, Long> seen = new HashMap<>();
    private Store store;

    @Override protected void onServiceConnected() {
        store = Store.get(this);
        Notify.channels(this);
        new Thread(() -> store.refreshIfOld(Store.HOUR)).start();
    }

    @Override public void onAccessibilityEvent(AccessibilityEvent e) {
        if (e == null || e.getPackageName() == null || store == null) return;
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return;
        String url = findUrl(root, e.getPackageName().toString());
        if (url == null) return;
        Engine.Hit hit = Engine.match(url, store.patterns());
        if (hit == null) return;
        long now = System.currentTimeMillis();
        Long last = seen.get(hit.key);
        if (last != null && now - last < REPEAT) return;
        seen.put(hit.key, now);
        if (seen.size() > 300) seen.clear();
        final String u = url;
        new Thread(() -> {
            store.refreshIfOld(Store.HOUR);
            Notify.result(this, store.check(u));
            Updater.checkQuietly(this);
        }).start();
    }

    // Текст адресной строки. Пока вы печатаете в ней (строка в фокусе), не проверяем.
    static String findUrl(AccessibilityNodeInfo root, String pkg) {
        for (String id : URL_IDS) {
            List<AccessibilityNodeInfo> l = root.findAccessibilityNodeInfosByViewId(pkg + ":id/" + id);
            if (l == null) continue;
            for (AccessibilityNodeInfo n : l) {
                if (n.isFocused()) return null;
                CharSequence t = n.getText();
                if (t != null && t.length() > 4) return t.toString();
            }
        }
        // Запасной поиск: поле, у которого в имени есть url / address / location / omnibox.
        ArrayDeque<AccessibilityNodeInfo> q = new ArrayDeque<>();
        q.add(root);
        int seenNodes = 0;
        while (!q.isEmpty() && seenNodes++ < 400) {
            AccessibilityNodeInfo n = q.poll();
            if (n == null) continue;
            String id = n.getViewIdResourceName();
            if (id != null && id.matches("(?i).*(url|address|location|omnibox).*") && !n.isFocused()) {
                CharSequence t = n.getText();
                if (t != null && t.length() > 4) return t.toString();
            }
            for (int i = 0; i < n.getChildCount(); i++) q.add(n.getChild(i));
        }
        return null;
    }

    @Override public void onInterrupt() {}
}
