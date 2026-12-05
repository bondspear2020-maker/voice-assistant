# Голосовой помощник

Голосовой помощник для Windows на Electron и Claude: голосовые команды (Vosk офлайн или WhisPaste), озвучка ElevenLabs, Gmail, напоминания, погода, YouTube и Twitch, «Что посмотреть?».

## Обновления

Каждая версия — релиз `vX.Y.Z` с файлами:

- `app-X.Y.Z.tar.gz` — код программы (`package.json` и `src/` без модели речи);
- `app-X.Y.Z.json` — описание: версия, Electron, библиотеки, размер и sha256 архива;
- `VoiceAssistant-Setup-X_Y_Z.zip` — полный установщик (для нового компьютера или когда меняется Electron/библиотеки).

Программа проверяет последний релиз при запуске и раз в 6 часов, скачивает код в `%APPDATA%\VoiceAssistant\updates\X.Y.Z\` и запускает его вместо установленного (см. `src/runtime.js`, `src/updater.js`). Если новая версия не запустилась дважды подряд — откат к прежней.

Выпуск версии: поднять `version` в `package.json`, добавить запись в `src/changelog.js`, затем

```
node tools/release.js dist
gh release create vX.Y.Z dist/app-X.Y.Z.tar.gz dist/app-X.Y.Z.json --title X.Y.Z --notes-file dist/notes-X.Y.Z.md
```

В репозитории нет `node_modules` и модели речи `src/models/vosk-model-small-ru-0.4.tar.gz` — они входят в полный установщик.
