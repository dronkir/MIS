#!/usr/bin/env bash
# Устанавливает демо-сборку в эмулятор и ждёт первый экран: сборка без ошибок ещё не значит, что приложение открывается.
set -euo pipefail
adb install mobile/android/app/build/outputs/apk/release/app-release.apk
adb shell am start -W -n ru.stomdostup.patient/.MainActivity
for _ in $(seq 20); do
  sleep 3
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || continue
  if adb shell cat /sdcard/ui.xml | grep -q 'Запись на приём'; then
    adb exec-out screencap -p > android.png
    echo 'Первый экран открылся'
    exit 0
  fi
done
adb exec-out screencap -p > android.png
adb logcat -d | grep -iE 'capacitor|chromium|AndroidRuntime' | tail -50
exit 1
