"""Builds WebP light+dark sprites for the Dec 2026 UI (PR #21–#38) and updates docs/ui-current-state.html."""
import html
import re
import sys
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parents[2]
shots_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else root / 'Client/shots'
frame_dir = root / 'docs/ui-current-20261213'
report = root / 'docs/ui-current-state.html'

STATES = [
    ('CurrentMobileHome', 'Главная · телефон', False, 'Чистая поверхность без плашек у значков, 14 px плотность строк, прямой доступ к Настройкам в шапке и однострочный композер без лишнего хрома в покое.'),
    ('CurrentMobileShop', 'Покупки · плоский список и единый InlineStepper', False, 'Плоский предсказуемый список без нежданной группировки, единый CheckBox, унифицированный InlineStepper с вертикальной зоной касания 44 px и сворачиваемая секция «Куплено».'),
    ('CurrentMobileTemplates', 'Галерея «Шаблоны» · живое превью на телефоне', False, 'Единая галерея из 8 встроенных и пользовательских шаблонов страниц с переключаемыми видами и живым превью на токенах темы.'),
    ('CurrentMobilePageSettings', 'Настройки страницы · хаб по актуальности', False, 'Компактный drill-down хаб без скролла: срез данных (фильтр, группировка, поля) сверху, макет и параметры страницы глубже — на 15 px / 14 px ритме.'),
    ('CurrentMobileDatePicker', 'Срок и повтор · DatePicker', False, 'Единый компактный пикер: 1-тап пресеты, календарная сетка месяца, выбор времени ЧЧ:ММ и нативные пилюли повтора (Due.repeat) с 44 px мобильными зонами касания.'),
    ('CurrentMobileRecord', 'Карточка записи · свойства и rich-блоки', False, 'Двухколоночная таблица свойств (системное «Создано», единый CheckBox, InlineStepper) с 44 px ритмом строк и заметка с выноской, сворачиваемым блоком и блоком кода с копированием.'),
    ('CurrentMobileSyncShare', 'Синхронизация S3 · QR и пароль AES-256', False, 'Перенос подключения на другое устройство: локальный QR-код, компактная строка и #sync=-ссылка с опциональным шифрованием PBKDF2-SHA256 + AES-256-GCM (вымышленный тестовый ключ).'),
    ('CurrentDesktopToday', 'Сегодня · просроченные и 1-тап сроки', True, 'Кликабельные сроки прямо в строках, пакетный перенос «Перенести на сегодня» с откатом 8 с и сворачиваемое «Выполнено сегодня».'),
    ('CurrentDesktopTemplates', 'Галерея «Шаблоны» · десктопное модальное окно', True, 'Двухколоночная Notion-галерея: левый рельс «Мои шаблоны» + встроенные шаблоны и живое интерактивное превью видов справа.'),
    ('CurrentDesktopTableSummary', 'Таблица · сортировка, InlineStepper и «Итого»', True, 'Настоящая таблица со свойствами, единым CheckBox и инлайн-счётчиком без скачков ширины, меню столбцов, строкой «+ Новая запись» и итогом.'),
    ('CurrentDesktopBoard', 'Доска · Kanban DnD и все типы свойств', True, 'Перетаскивание карточек между колонками с нулевым прыжком высоты, инлайн-редактирование всех 8 типов свойств и «+ Новая запись» внутри колонок.'),
    ('CurrentDesktopCalendar', 'Календарь · поповер «+N ещё»', True, 'Семантическая сетка месяца, кликабельный индикатор «+2 ещё» с полным списком дня и быстрым добавлением записи на выбранный день.'),
    ('CurrentDesktopInboxTriage', 'Входящие · пакетный разбор «Разобрать»', True, 'Явный пакетный разбор Входящих с выровненными по 752 px шапкой, строками и нижней панелью подтверждения, превью и одним откатом 8 с.')
]

CHECKS = [
    ('ag-1..8', 'Поверхности, композер и автоскрытие шапки (PR #21, #28, #38)', 'Чистые темы, единый контекст, автоскрытие мобильной шапки при скролле, сквозной скролл горизонтальных лент и выверенные зоны касания 44 px без пересечений.', 'pass'),
    ('np-*', 'Гибкие страницы, свойства, CounterSteps + InlineStepper и таблица (PR #22–#38)', 'Единая настройка, сворачиваемое «Сделано», нейтральные запасы, общий InlineStepper, инлайн-создание вариантов, видимость меток на карточке записи, меню столбцов и «+ Новая запись» (np-10, np-11, np-13).', 'pass'),
    ('cbn-*', 'DatePicker/повтор, Kanban DnD, календарь, rich-блоки, поиск и шаблоны (PR #24–#38)', 'Единая галерея «Шаблоны» с живым превью, DatePicker + повтор, свойства доски, мобильный календарь, поиск и редактор заметок (cbn-datepicker-repeat, cbn-board-props, cbn-calendar-month, cbn-search-hub).', 'pass'),
    ('s3 + pwa', 'Синхронизация S3 (QR/AES-256-GCM) и PWA-обновления (PR #26–#38)', 'Перенос подключения через QR/#sync=/AES-GCM (s3-17-share), защита от гонок расшифровки/камеры, многоуровневый системный Back, бюджет 12 с для проверки обновлений.', 'pass'),
    ('unit + invariants', 'Статический гейт, инварианты и модульный store (PR #33–#38)', 'pnpm lint (0 ошибок), pnpm typecheck (0 ошибок), pnpm test (891/891 тестов в 54 файлах), включая test/invariants.test.ts (компиляция всех .vue шаблонов через @vue/compiler-sfc, чистый domain/, токены и единая граница db/).', 'pass')
]


def make_sprite(name: str, desktop: bool) -> tuple[str, int, int]:
    w = 1440 if desktop else 780
    out_file = f'{name}.webp'
    out_path = frame_dir / out_file
    srcs = [shots_dir / f'{name}-{theme}.png' for theme in ('light', 'dark')]
    if not all(p.is_file() for p in srcs):
        if out_path.is_file():
            with Image.open(out_path) as existing:
                return out_file, existing.width, existing.height // 2
        raise FileNotFoundError(f'Missing light/dark pair for {name} in {shots_dir}')
    ims = []
    for src in srcs:
        im = Image.open(src).convert('RGB')
        if im.width != w:
            im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
        ims.append(im)
    h = ims[0].height
    sheet = Image.new('RGB', (w, h * 2))
    for i, im in enumerate(ims):
        sheet.paste(im if im.height == h else im.resize((w, h), Image.LANCZOS), (0, h * i))
    frame_dir.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, 'WEBP', quality=80, method=6)
    return out_file, w, h


def build_section() -> str:
    cards = []
    for name, title, desktop, note in STATES:
        out_file, w, h = make_sprite(name, desktop)
        cls = 'desk' if desktop else 'phone'
        cards.append(
            f'      <article id="cur-{name}" class="card {cls}" data-tag="better" data-dev="{cls}">'
            f'<header><h3>{html.escape(title)}</h3><span class="tag better">Актуально</span></header>'
            f'<figure><figcaption>Приложение · 21 декабря 2026</figcaption>'
            f'<span class="sp" style="aspect-ratio: {w} / {h}"><img src="ui-current-20261213/{out_file}" alt="{html.escape(title)}" loading="lazy" width="{w}" height="{h * 2}"></span></figure>'
            f'<p>{html.escape(note)}</p></article>'
        )
    rows = []
    for cid, item, note, _res in CHECKS:
        rows.append(
            f'      <tr><td class="num">{html.escape(cid)}</td>'
            f'<td><b>{html.escape(item)}</b></td>'
            f'<td><span class="tag better">Да</span></td>'
            f'<td>{html.escape(note)}</td></tr>'
        )
    return '\n'.join([
        '<!-- current-2026-12:start -->',
        '<section class="block" id="current-2026-12">',
        '  <div class="wrap">',
        '    <h2>Актуальное состояние · 21 декабря 2026 (PR #21–#38)</h2>',
        '    <p class="lead">Живые кадры актуального клиента (светлая и тёмная темы переключаются в панели выше): сквозная полировка UI и граничных сценариев по всему приложению (редактор заметок, карточка записи, доска, календарь, таблица, композер, поиск, оверлеи, синхронизация S3/QR и настройки), единая галерея «Шаблоны» с живым превью, унифицированный InlineStepper, хаб «Настройки страницы» и семантические токены без визуального шума. Ниже сохранён исторический архив v21–v24 и итерации 3.</p>',
        '    <div class="checks"><table><thead><tr><th scope="col">Набор</th><th scope="col">Область</th><th scope="col">Итог</th><th scope="col">Подтверждение</th></tr></thead><tbody>',
        *rows,
        '    </tbody></table></div>',
        '  </div>',
        '</section>',
        '<section class="group" id="current-2026-12-frames">',
        '  <h2>Ключевые экраны текущей версии</h2>',
        '  <div class="cards">',
        *cards,
        '  </div>',
        '</section>',
        '<!-- current-2026-12:end -->'
    ])


def main():
    text = report.read_text(encoding='utf-8')
    block = build_section()
    start = '<!-- current-2026-12:start -->'
    end = '<!-- current-2026-12:end -->'
    if start in text and end in text:
        before, rest = text.split(start, 1)
        _, after = rest.split(end, 1)
        updated = before + block + after
    else:
        anchor = '<section class="block">\n  <div class="wrap prose">\n    <h2>Что сделано — исторический отчёт</h2>'
        if anchor not in text:
            raise ValueError('Could not find insertion anchor in docs/ui-current-state.html')
        updated = text.replace(anchor, block + '\n\n' + anchor, 1)
    updated = re.sub(
        r'<p class="eyebrow">Cerulean · клиент · [^<]+</p>',
        '<p class="eyebrow">Cerulean · клиент · обновлено 21 декабря 2026 (PR #38)</p>',
        updated,
        count=1
    )
    report.write_text(updated, encoding='utf-8')
    print(f'Updated {report} with {len(STATES)} current-state WebP sprites in {frame_dir}')


if __name__ == '__main__':
    main()
