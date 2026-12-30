package ua.bondspear.otkliki;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

// Сверка без Android: адрес → ключ вакансии → отпечаток; расшифровка подробностей.
// Делает то же самое, что tools/android-jobs.js в репозитории (там же собирается список).
public final class Engine {
    private Engine() {}

    public static final class Pat {
        public final String site, name;
        public final Pattern re;
        public Pat(String site, String name, String re) { this.site = site; this.name = name; this.re = Pattern.compile(re); }
    }

    public static final class Hit {
        public final String key, siteName, id;
        Hit(String key, String siteName, String id) { this.key = key; this.siteName = siteName; this.id = id; }
    }

    // Шаблоны по умолчанию: такие же приходят и в списке с GitHub (там их можно менять без новой версии).
    public static List<Pat> defaults() {
        return new ArrayList<>(Arrays.asList(
            new Pat("djinni", "Djinni", "^djinni\\.co/jobs/(\\d+)"),
            new Pat("workua", "Work.ua", "^work\\.ua/(?:[a-z]{2}/)?jobs/(\\d+)"),
            new Pat("robota", "robota.ua", "^robota\\.ua/(?:[a-z]{2}/)?company\\d+/vacancy(\\d+)"),
            new Pat("jooble", "Jooble", "^(?:[a-z]{2}\\.)?jooble\\.org/(?:[a-z]{2}/)?jdp/(-?\\d+)"),
            new Pat("dou", "DOU", "^jobs\\.dou\\.ua/companies/[^/]+/vacancies/(\\d+)")));
    }

    public static String normalize(String url) {
        if (url == null) return "";
        String u = url.trim().toLowerCase(Locale.ROOT);
        u = u.replaceFirst("^[a-z]+://", "");
        u = u.replaceFirst("^(www\\.|m\\.)", "");
        return u;
    }

    public static Hit match(String url, List<Pat> pats) {
        String u = normalize(url);
        if (u.isEmpty() || u.contains(" ")) return null;
        for (Pat p : pats) {
            Matcher m = p.re.matcher(u);
            if (m.find()) return new Hit(p.site + ":" + m.group(1), p.name, m.group(1));
        }
        return null;
    }

    static byte[] mac(String secret, String s) {
        try {
            Mac m = Mac.getInstance("HmacSHA256");
            m.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return m.doFinal(s.getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) { throw new RuntimeException(e); }
    }

    static String hex(byte[] b, int chars) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format(Locale.ROOT, "%02x", x));
        return sb.substring(0, chars);
    }

    public static String hashKey(String secret, String key) { return hex(mac(secret, "job|" + key), 32); }
    public static String checkOf(String secret) { return hex(mac(secret, "check"), 16); }

    // Подробности вакансии (JSON-текст) или исключение, если ключ не тот.
    public static String decrypt(String secret, String key, String b64) throws Exception {
        byte[] buf = Base64.getDecoder().decode(b64);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(mac(secret, "enc|" + key), "AES"), new GCMParameterSpec(128, buf, 0, 12));
        return new String(c.doFinal(buf, 12, buf.length - 12), StandardCharsets.UTF_8);
    }

    public static String sha256(byte[] data) {
        try { return hex(MessageDigest.getInstance("SHA-256").digest(data), 64); }
        catch (Exception e) { throw new RuntimeException(e); }
    }

    // Первый адрес в тексте (для «Поделиться»: там бывает «Заголовок https://…»).
    public static String firstUrl(String text) {
        if (text == null) return null;
        Matcher m = Pattern.compile("(https?://\\S+|(?:www\\.)?[a-z0-9.-]+\\.[a-z]{2,}/\\S*)", Pattern.CASE_INSENSITIVE).matcher(text);
        return m.find() ? m.group(1) : null;
    }
}
