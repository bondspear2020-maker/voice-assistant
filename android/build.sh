#!/usr/bin/env bash
# Сборка APK «Отклики» без Gradle: aapt2 + javac + d8 + zipalign + apksigner.
# Нужны: ANDROID_HOME (platforms;android-34, build-tools;34.0.0), JDK 17+, node.
# Ключ подписи в репозитории не хранится: OTKLIKI_KEYSTORE=<файл .jks> OTKLIKI_KEYPASS=<пароль> ./build.sh
# Версия берётся из version.json; после сборки в нём обновляется sha256 файла otkliki.apk.
set -euo pipefail
cd "$(dirname "$0")"
: "${ANDROID_HOME:?укажите ANDROID_HOME}"
: "${OTKLIKI_KEYSTORE:?укажите OTKLIKI_KEYSTORE — файл ключа подписи}"
: "${OTKLIKI_KEYPASS:?укажите OTKLIKI_KEYPASS — пароль ключа}"
BT="$ANDROID_HOME/build-tools/34.0.0"
JAR="$ANDROID_HOME/platforms/android-34/android.jar"
VC=$(node -p "require('./version.json').versionCode")
VN=$(node -p "require('./version.json').versionName")
OUT=build
rm -rf "$OUT"; mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"

"$BT/aapt2" compile --dir res -o "$OUT/res.zip"
"$BT/aapt2" link -o "$OUT/base.apk" -I "$JAR" --manifest AndroidManifest.xml --java "$OUT/gen" \
  --version-code "$VC" --version-name "$VN" --min-sdk-version 26 --target-sdk-version 34 "$OUT/res.zip"
javac -encoding UTF-8 -source 11 -target 11 -Xlint:-options -classpath "$JAR" -d "$OUT/classes" \
  $(find src "$OUT/gen" -name '*.java')
"$BT/d8" --release --min-api 26 --lib "$JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
cp "$OUT/base.apk" "$OUT/unsigned.apk"
(cd "$OUT/dex" && zip -q -X ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
"$BT/apksigner" sign --ks "$OTKLIKI_KEYSTORE" --ks-pass "pass:$OTKLIKI_KEYPASS" --ks-key-alias otkliki --v4-signing-enabled false --out otkliki.apk "$OUT/aligned.apk"
"$BT/apksigner" verify otkliki.apk
node -e "const f='version.json',v=require('./'+f);v.sha256=require('crypto').createHash('sha256').update(require('fs').readFileSync('otkliki.apk')).digest('hex');require('fs').writeFileSync(f,JSON.stringify(v,null,2)+'\n')"
rm -rf "$OUT"
echo "Готово: otkliki.apk, версия $VN ($VC)"
