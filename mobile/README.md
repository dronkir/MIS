# Приложение пациента (iPhone и Android)

Оболочка на Capacitor вокруг экранов из `web/` (ADR-0009). Своих экранов и правил записи здесь нет.

```bash
pnpm --filter @minimis/mobile dev           # в браузере, http://localhost:5174
pnpm --filter @minimis/mobile android:apk   # демо-сборка для Android; нужны JDK 21 и Android SDK 36
pnpm --filter @minimis/mobile run sync      # перенести экраны в оба проекта, затем открыть ios/App в Xcode на Mac
```

Без Mac сборку для iPhone проверяет GitHub (`.github/workflows/mobile.yml`), там же лежат демо-APK и снимки экрана.

## Что внутри

| Файл | Зачем |
|---|---|
| `src/main.tsx`, `src/Shell.tsx` | Запуск, полоса «Демо-режим», просьба обновиться |
| `src/vault.ts` | Сеанс, ПИН-код и счётчик ошибок в защищённом хранилище. После переустановки их нет, даже если их сохранил iPhone |
| `src/device.ts` | Всё, что зависит от телефона: ПИН, биометрия, кнопка «Назад». Уведомлений пока нет: нужны учётные записи клиники в Google и Apple |
| `server.ts` | Проверка адреса сервера и список адресов, к которым приложению можно обращаться |
| `assets/` | Исходники иконки и заставки. После замены: `npx @capacitor/assets@3 generate --android --ios` |

## Подключение к серверу

1. Нужны работающий облачный шлюз с доменом и HTTPS (ADR-0004) и SMS-провайдер.
2. На сервере `CABINET_ORIGINS` дополнить адресами `https://localhost,capacitor://localhost`.
3. Собрать с адресом шлюза: `MINIMIS_SERVER=https://адрес pnpm --filter @minimis/mobile run sync`. Без адреса получится демо.

Адрес вшит в приложение: смена домена означает новую версию в магазине, поэтому домен нужен постоянный.

## До публикации

- **Имя приложения для магазинов** `ru.minimis.patient` временное, после первой публикации его не изменить. Заменить на имя от домена клиники в `capacitor.config.ts`, `android/app/build.gradle`, `android/app/src/main` (папка пакета и `strings.xml`), `ios/App/App.xcodeproj` и `mobile.yml`.
- **Сборка для теста в Google Play**, на демо-данных: `APP_BUILD=2 pnpm --filter @minimis/mobile android:test` с теми же переменными ключа. Загружать `android/app/build/outputs/bundle/release/app-release.aab`. `APP_BUILD` каждый раз больше прошлого. Только для внутреннего тестирования, не для пациентов.
- **Сборка для магазина**: `MINIMIS_SERVER=https://… APP_BUILD=2 pnpm --filter @minimis/mobile android:release`. Без адреса сервера она не пройдёт. Ключ подписи задают `ANDROID_KEYSTORE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Ключ хранить в двух местах: потерянный лишает возможности обновлять приложение.
- **Версия** меняется в `package.json` и в проекте iOS (`MARKETING_VERSION`), совпадение проверяет тест.
- **Логотип** в `assets/` вырезан из картинки 763×250 и увеличен. Нужен исходник в SVG.
