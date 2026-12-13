"""Builds WebP light+dark sprites for the Dec 2026 UI and updates the top current-state block in docs/ui-current-state.html."""
import html
import sys
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parents[2]
shots_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else root / 'Client/shots'
frame_dir = root / 'docs/ui-current-20261213'
report = root / 'docs/ui-current-state.html'

STATES = [
    ('CurrentMobileHome', 'Главная · телефон', False, 'Чистая поверхность без плашек у значков, быстрый доступ к Настройкам в шапке и однострочный композер без лишнего хрома в покое.'),
    ('CurrentMobileShop', 'Покупки · плоский список и счётчики', False, 'Плоский предсказуемый список без нежданной группировки, 1-тап счётчики «−/+», быстрый старт «+1» и сворачиваемая секция «Куплено».'),
    ('CurrentMobileDatePicker', 'Срок и повтор · DatePicker', False, 'Единый компактный пикер: 1-тап пресеты, календарная сетка месяца, выбор времени ЧЧ:ММ и нативные пилюли повтора (Due.repeat).'),
    ('CurrentMobileRecord', 'Карточка записи · свойства Notion', False, 'Двухколоночная таблица свойств, системное «Создано», кликабельные подписи, инлайн-степперы и 1-тап «+ Добавить свойство».'),
    ('CurrentDesktopToday', 'Сегодня · просроченные и 1-тап сроки', True, 'Кликабельные сроки прямо в строках, пакетный перенос «Перенести на сегодня» с откатом 8 с и сворачиваемое «Выполнено сегодня».'),
    ('CurrentDesktopTableSummary', 'Таблица · сортировка и «Итого»', True, 'Настоящая таблица со свойствами, меню сортировки/скрытия на каждом столбце, строка «+ Новая запись» и опциональная строка итогов.'),
    ('CurrentDesktopBoard', 'Доска · все типы свойств и добавление в колонку', True, 'Карточки с инлайн-редактированием всех 8 типов свойств, кликабельным сроком, полным меню «⋯» и «+ Новая запись» внутри колонок.'),
    ('CurrentDesktopCalendar', 'Календарь · поповер «+N ещё»', True, 'Семантическая сетка месяца, кликабельный индикатор «+2 ещё» с полным списком дня и быстрым добавлением записи на выбранный день.'),
    ('CurrentDesktopInboxTriage', 'Входящие · пакетный разбор «Разобрать»', True, 'Явный пакетный разбор Входящих по правилам/истории или одним запросом BYOK ИИ с предпросмотром и одним откатом 8 с.'),
    ('CurrentDesktopJournal', 'Журнал · единый композер без дубля', True, 'Legacy AppComposer удалён: справа чистая лента квитанций, слева единый FlowField.')
]

CHECKS = [
    ('ag-1..6', 'Поверхности, композер и контекст (PR #21)', '7/7 Playwright-проверок (ag-1-home-surfaces-light/dark, ag-2..6): чистые темы, активный контекст над карточкой, меню Главной, десктопный follow.', 'pass'),
    ('np-1..13', 'Гибкие страницы, свойства и таблица (PR #22–#23)', '13/13 Playwright-проверок (np-1..13): единая настройка вида, сворачиваемое «Сделано», счётчики, 1-тап системные свойства, OptionPicker, таблица.', 'pass'),
    ('cbn-1..7', 'Ядро, DatePicker/повтор, фильтры, поиск, @Hub, захват, триаж и дистилляция (PR #24)', '7/7 Playwright-проверок (cbn-datepicker-repeat, cbn-board-props, cbn-calendar-overflow, cbn-today-rescue, cbn-filter-sort-summary, cbn-search-hub, cbn-capture-triage-distill).', 'pass'),
    ('mf3-* / sync / ub', 'Регрессии синка, баннера обновлений, вкладок, таблиц, запасов и ИИ-журнала', 'Проверены на локальном dev-сервере; 8 устаревших наборов (writing, v21, v22, round3, accept, props, v23-leftovers, mf3-record-card) сняты с учётом решений PR #21–#24.', 'pass'),
    ('unit + CI', 'Статические проверки и юнит-тесты', 'pnpm lint (0 ошибок), pnpm typecheck (0 ошибок), pnpm test (467/467 тестов в 40 файлах), pnpm build (production + PWA).', 'pass')
]


def make_sprite(name: str, desktop: bool) -> tuple[str, int, int]:
    w = 1440 if desktop else 780
    srcs = [shots_dir / f'{name}-{theme}.png' for theme in ('light', 'dark')]
    if not all(p.is_file() for p in srcs):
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
    out_file = f'{name}.webp'
    sheet.save(frame_dir / out_file, 'WEBP', quality=80, method=6)
    return out_file, w, h


def build_section() -> str:
    cards = []
    for name, title, desktop, note in STATES:
        out_file, w, h = make_sprite(name, desktop)
        cls = 'desk' if desktop else 'phone'
        cards.append(
            f'      <article id="cur-{name}" class="card {cls}" data-tag="better" data-dev="{cls}">'
            f'<header><h3>{html.escape(title)}</h3><span class="tag better">Актуально</span></header>'
            f'<figure><figcaption>Приложение · 13 декабря 2026</figcaption>'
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
        '    <h2>Актуальное состояние · 13 декабря 2026 (PR #21–#24)</h2>',
        '    <p class="lead">Живые кадры текущей рабочей ветки (светлая и тёмная темы переключаются в панели выше) после раундов Notion-минимализма, системы свойств, единого DatePicker с повторением, универсальных видов/итогов, захвата свойств, пакетного разбора «Входящих», дистилляции заметок и удаления legacy AppComposer. Ниже по странице сохранён исторический архив v21–v24 и итерации 3.</p>',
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
    # Also update hero eyebrow & lead note to point clearly to the current Dec 2026 section
    updated = updated.replace(
        '<p class="eyebrow">Cerulean · клиент · 22 октября 2026</p>',
        '<p class="eyebrow">Cerulean · клиент · обновлено 13 декабря 2026 (PR #24)</p>'
    )
    report.write_text(updated, encoding='utf-8')
    print(f'Updated {report} with {len(STATES)} current-state WebP sprites in {frame_dir}')


if __name__ == '__main__':
    main()
