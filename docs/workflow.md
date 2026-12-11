# Порядок работы над кодом

- Репозиторий (публичный, только чтение для Claude): https://github.com/maytoni-dsb/photometry-editor
- Claude не пушит в GitHub. Каждая версия передаётся файлом `photometry-editor.bundle` (всегда это имя, внутри — вся история, ветка main). Перед работой Claude забирает текущий main с GitHub (`git fetch`) и строит версию поверх него — тогда pull идёт без слияния.
- Пользователь скачивает bundle в «Загрузки» (Windows, репозиторий в C:\Projects\photometry-editor). **С каждым bundle Claude присылает строку для PowerShell** (с 30.11.2026; основной терминал пользователя):
  - PowerShell: `cd C:\Projects\photometry-editor; git pull --no-edit "$env:USERPROFILE\Downloads\photometry-editor.bundle" main; if ($?) { git push }; if ($?) { Remove-Item "$env:USERPROFILE\Downloads\photometry-editor.bundle" }`
  - cmd (запасной): `cd /d C:\Projects\photometry-editor && git pull --no-edit "%USERPROFILE%\Downloads\photometry-editor.bundle" main && git push && del "%USERPROFILE%\Downloads\photometry-editor.bundle"`
  - bundle удаляется после успешной заливки, чтобы следующий скачался под тем же именем (без «(1)»).
- Локальный просмотр (без ожидания GitHub Pages): Node.js 20+; один раз `npm install`, затем `npm run dev -- --open` в папке репозитория → http://localhost:5173. Сервер можно не останавливать (отдельное окно PowerShell): после pull страница обновится сама; если менялся package.json — `npm install` и перезапуск (Ctrl+C, снова `npm run dev`). Claude сообщает, когда в версии менялись зависимости.
- В новом чате: Claude клонирует репозиторий по ссылке выше и продолжает от него, чтобы новые bundle ложились без конфликтов.
- Реальные файлы библиотеки MAYTONI в репозиторий не кладутся (репозиторий публичный); тесты на них Claude прогоняет у себя (`PHOTOMETRY_LIBRARY=<папка> npm test`). Обзор библиотеки (`claude/test-library-survey.md`: артикулы, дефекты) — только в проекте Claude, в репозиторий его не копировать.
- Документы проекта лежат в `docs/` и обновляются вместе с кодом:
  - `docs/tz.md` — копия ТЗ (главный экземпляр — документ Claude «Онлайн-редактор фотометрических файлов — ТЗ (черновик)», https://claude.ai/artifact/MbszB6EoWtwc7gnvo54G2X); решения по ходу работы вносятся в оба;
  - `docs/decisions.md` — решения и соглашения;
  - `docs/status.md` — состояние проекта;
  - `docs/workflow.md` — этот файл.

## Пакет `@maytoni/polar-chart` (с v0.48, 11.12.2026)

- Полярная КСС в квадрате вынесена в отдельный **публичный** репозиторий https://github.com/maytoni-dsb/polar-chart
  (публичный — иначе GitHub Actions редактора не скачает пакет). Редактор подключает его по тегу версии
  (с v0.49 — `"@maytoni/polar-chart": "github:maytoni-dsb/polar-chart#v1.1.0"`).
- Версии пакета Claude передаёт файлом `polar-chart.bundle` (ветка main и теги), локальная папка — `C:\Projects\polar-chart`.
  - Первый раз (пустой репозиторий на GitHub уже создан): `cd C:\Projects; git clone "$env:USERPROFILE\Downloads\polar-chart.bundle" polar-chart; if ($?) { cd polar-chart; git remote set-url origin https://github.com/maytoni-dsb/polar-chart.git; git push -u origin main --tags }; if ($?) { Remove-Item "$env:USERPROFILE\Downloads\polar-chart.bundle" }`
  - Дальше: `cd C:\Projects\polar-chart; git pull --no-edit "$env:USERPROFILE\Downloads\polar-chart.bundle" main; if ($?) { git fetch "$env:USERPROFILE\Downloads\polar-chart.bundle" "refs/tags/*:refs/tags/*" }; if ($?) { git push --follow-tags; git push --tags }; if ($?) { Remove-Item "$env:USERPROFILE\Downloads\polar-chart.bundle" }`
- Порядок: сначала пакет (с тегом), потом bundle редактора — иначе сборка редактора на GitHub не найдёт версию пакета.
- Изменить вид графика — только в пакете (новая версия, эталоны, CHANGELOG), затем сменить версию в редакторе.
