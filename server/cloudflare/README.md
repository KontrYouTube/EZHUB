# Развёртывание ClubShell Private через Cloudflare

## Что реально можно разместить бесплатно

Исходный сервер — ASP.NET 10, PostgreSQL 18, постоянный WebSocket агентам и постоянный каталог `/app/data`. Развёртывание Workers + D1 не является переносом этого сервера: Workers не запускают существующий .NET контейнер, D1 использует SQLite и не импортирует PostgreSQL напрямую. Hyperdrive ускоряет подключения к уже работающему PostgreSQL, но не предоставляет сам PostgreSQL. Cloudflare Containers поддерживают произвольный Linux-контейнер, однако требуют Workers Paid (от $5/месяц плюс возможное потребление); отдельно всё равно нужна постоянная БД. Без согласия владельца платные ресурсы не создаются.

Вариант, не меняющий приложение: бесплатный Cloudflare Worker **только со статическими файлами административной панели**, именованный Cloudflare Tunnel до неизменённого ASP.NET сервера и PostgreSQL на отдельном постоянно доступном Linux-хосте (например, домашний ПК/сервер, существующий VPS). Ноутбук администратора больше не нужен. Хост, питание, подключение к Интернету и домен остаются необходимыми; хостинг и домен могут стоить денег. Не используйте Quick Tunnel, временный URL или бесплатный спящий хост для реального клуба.

```
Браузер администратора (Wi-Fi / Интернет)
    -> https://admin.example.invalid (тот же интерфейс admin)
    -> HTTPS API на api.<ваш-домен> через Cloudflare

EZ1—EZ5 (LAN, выход в Интернет)
    -> HTTPS/WSS api.<ваш-домен> (существующий агент)

Cloudflare named Tunnel (исходящее соединение)
    -> cloudflared -> server:8080 (существующий ASP.NET)
    -> db:5432 (закрытая Docker-сеть) + /app/data
```

Поддерживается существующая авторизация приложения; не добавляется новый пароль/роль или независимая БД. Агентам не нужно членство в Tailscale, но существующие сети и Tailscale не удаляются. Сетевой статус показывает подключение к API, а не наличие LAN-кабеля. При обрыве Интернет-соединения существующий клиент обязан сохранить локальный безопасный выход и переподключиться после восстановления сети.

## Подготовка именованного Tunnel (не выполнено автоматически)

1. Выберите отдельный постоянно работающий Linux-хост с Docker Engine и Compose (рекомендуется Compose v2). Размещайте контейнеры в отдельном Compose project. В Cloudflare нужен DNS-зонный домен, которым администратор уже вправе управлять; адрес `workers.dev` панели не заменяет DNS-зону для именованного Tunnel API. Не покупать домен без согласия.
2. В Cloudflare Zero Trust → Networks → Tunnels создайте remotely-managed named Tunnel. Настройте public hostname `api.<домен>` → `http://server:8080` (это имя контейнера, не IP ноутбука). Для этого API включите WebSockets, обходите кэш для всех маршрутов. Не требуйте интерактивного Cloudflare Access login/challenge у агента и WebSocket, иначе текущая авторизация сломается. Сохраняйте существующие ограничения приложения, не предоставляйте открытые порты.
3. Поместите token-файл Tunnel **вне Git**, например `/etc/clubshell-private/tunnel-token`, сохранив его защищённым редактором. Каталог доступен только root, токен доступен пользователю контейнера UID 65532 (в Linux: владелец 65532 и права 0400). Не вставляйте токен в команды, URL или логи. Укажите актуальный официальный digest/tag образа `cloudflare/cloudflared`, который поддерживает `tunnel run --token-file`. Образ в compose намеренно не выбран автоматически.
4. Скопируйте `.env.example` в защищённый файл вне Git, например `/etc/clubshell-private/production.env` (0600), заполните сильные секреты и точные hostname/HTTPS origin. Для существующих агентов сохраняйте прежний enrollment key, JWT и PIN pepper (см. миграцию). Не печатайте `docker compose config` без `--quiet`: он раскроет значения переменных.
5. Запустите **сначала отдельный staging**, не существующий сервер:
   ```sh
   docker compose --env-file /etc/clubshell-private/staging.env -p clubshell-cloudflare-staging -f server/cloudflare/compose.yaml config --quiet
   docker compose --env-file /etc/clubshell-private/staging.env -p clubshell-cloudflare-staging -f server/cloudflare/compose.yaml up -d --build
   ```
   Для staging нужен собственный Tunnel/API hostname и собственные данные. Compose не публикует порты ни PostgreSQL, ни ASP.NET; вход только через Tunnel. `CF-Connecting-IP` доверяется только в этой изолированной топологии, отключите Pseudo IPv4 Overwrite Headers в зоне. Не добавляйте прямой порт сервера.
6. Проверьте `https://api.<домен>/health`, запрет доступа к защищённым маршрутам без токена и корректное WSS-подключение агента. Публичный URL /health сам по себе не подтверждает работоспособность панели.

## Сборка статической панели

Из корня проекта (Node 22.19+ для Wrangler, зависимости проекта установлены, Bash):
```sh
export VITE_ADMIN_API=https://api.<домен>/api/v1
export VITE_COMMERCIAL_CLUB=0
pnpm --filter @clubshell/admin exec vite build --config vite.cloudflare.config.ts
npx --yes wrangler@4.177.0 deploy --dry-run --config apps/admin/wrangler.jsonc
```
Этот конфиг использует ту же админ-панель, без legacy platform.html; собирает `artifacts/cloudflare-admin`. `VITE_ADMIN_API` должен быть HTTPS и оканчиваться ровно на /api/v1. Указывать localhost запрещено. Wrangler dry-run не публикует панель. При наличии разрешения на деплой и правильно выбранного аккаунта повторите команду без `--dry-run`. Проверьте фактический URL Worker; `CORS_ORIGIN` сервера должен точно совпадать с ним, без завершающего /; до этого не считать авторизацию в Интернете рабочей. Статические файлы не содержат серверных секретов; запросы авторизации идут прямо к существующему API. Не публикуйте секреты через VITE_*.

## Миграция существующих данных: только по согласованному окну обслуживания

Перед работой сделайте согласованный бэкап PostgreSQL и `/app/data`; в этом каталоге лежат ключ подписи, PIN pepper, файлы настроек и медиа. Старый Compose проект, образы, диски и секреты оставьте нетронутыми, до подтверждения резервной копии. Не создавайте копию с новым ключом для рабочих агентов. Шаблон команд — выполнять только после определения правильного старого Compose project, защищённых путей и проверки объёма диска:

* Временно остановите старый **сервер**, но не старый PostgreSQL, чтобы прекратить запись. Пути и project задайте явно.
* Выгрузите `pg_dump -Fc --no-owner --no-privileges` в защищённый файл, например `docker compose ... exec -T db pg_dump -U clubshell -d clubshell -Fc --no-owner --no-privileges > "$backup/club.dump"` (Bash; не PowerShell с текстовой перенаправляющей операцией). Проверьте архив `pg_restore -l`.
* Из остановленного контейнера сервера сохраните весь каталог с `docker cp <old-server-container>:/app/data/. "$backup/data/"`; защищённо сохраните конфигурацию и секреты вне Git. Проверьте права и контрольные суммы, сделайте зашифрованную резервную копию отдельно от исходного хоста.
* Запустите только **новый, пустой** db в новом Compose project; после проверки пустоты импортируйте `docker compose ... exec -T db pg_restore --exit-on-error --no-owner --no-privileges -U clubshell -d clubshell < "$backup/club.dump"`. Не используйте --clean по рабочей БД.
* Соберите новый образ, восстановите каталог `/app/data` в новый volume, например `docker compose ... run --rm --no-deps --user 0:0 --entrypoint sh -v "$backup/data:/restore:ro" server -c 'cp -a /restore/. /app/data/ && chown -R app:app /app/data'`. Затем запустите новый сервер, проверьте миграции/здоровье, только затем Tunnel. Используйте сохранённое окружение, не начинайте с Seed Dev.
* Проверки на изолированном стенде: авторизация всех ez1—ez5 и admin, одновременная web/client admin сессия, полномочия, вызов администратора, запрос загрузки, выход, переподключение WSS, поведение при потере связи, сохранение данных после перезапуска.

На EZ5 сначала проведите пилот с физическим администратором и известным способом восстановления Windows. Перенастройте существующий клиент штатным способом на HTTPS endpoint нового API, проверьте его WebSocket и регистрацию без повторного создания аккаунта. Только после проверки расширьте на EZ1—EZ4. Обновление всех ПК одновременно запрещено до успешного пилота. При ошибке остановите новый сервер и верните прежнее подключение; восстановить прежнее состояние можно из сохранённого старого проекта/бэкапа, но после новых записей согласуйте сохранение этих данных. Никогда не запускайте две независимые записи поверх одной БД (у сервера HubLock).

## Статус

Подготовлен конфиг для исходного приложения и статической панели; Cloudflare/домен/Tunnel/внешний хост не менялись, платные продукты не активированы. Реальное размещение API на доступном круглосуточном хосте, перенос БД, настройка hostname и E2E-проверка на EZ1—EZ5 остаются отдельными этапами. Это не заявление о готовом полностью облачном сервере.

Источники Cloudflare:
- [Containers](https://developers.cloudflare.com/containers/), [pricing](https://developers.cloudflare.com/containers/platform/pricing/)
- [D1 import/export](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
- [Hyperdrive](https://developers.cloudflare.com/hyperdrive/reference/faq/)
- [Tunnel](https://developers.cloudflare.com/tunnel/concepts/), [run parameters](https://developers.cloudflare.com/tunnel/reference/run-parameters/)
- [WebSockets](https://developers.cloudflare.com/network/websockets/)
- [HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
- [Static assets](https://developers.cloudflare.com/workers/static-assets/), [billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)
