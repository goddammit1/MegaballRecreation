import json, sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]

sys.stdout.reconfigure(encoding='utf-8')

with open(root / 'data' / 'hd_catalog.json', encoding='utf-8') as f:
    data = json.load(f)

hd = data['hd_720p_plus']

talk_kw = ['почва', 'жеребь', 'пресс', 'обзор', 'итоги', 'интервью', 'подкаст', 'live - 18+']
nocomment_kw = ['no comment', 'без коммент', 'без комментар']

def is_talk(t):
    tl = t.lower()
    return any(k in tl for k in talk_kw)

def is_nocomment(t):
    tl = t.lower()
    return any(k in tl for k in nocomment_kw)

hd1080_60_matches = [r for r in hd if r['src'] != 'ElManzho' and r['max_h'] >= 1080 and r['fps'] >= 50 and not is_talk(r['title'])]
hd720_60_matches = [r for r in hd if r['src'] != 'ElManzho' and 720 <= r['max_h'] < 1080 and r['fps'] >= 48 and not is_talk(r['title'])]
nocomment_hd = [r for r in hd if is_nocomment(r['title'])]
elmanzho = [r for r in hd if r['src'] == 'ElManzho']

print(f'1080p50/60 matches (no talk shows): {len(hd1080_60_matches)}')
print(f'720p48/60 matches (no talk shows): {len(hd720_60_matches)}')
print(f'No-commentary HD videos: {len(nocomment_hd)}')
for r in sorted(nocomment_hd, key=lambda x: (x['max_h'], x['fps'], x['date']), reverse=True):
    print(f"  {r['date']} | {r['label']:>7} | {r['len']:>4}s | {r['url']} | {r['title']}")

# Build markdown table for artifact
lines = [
    '# Отфильтрованный каталог HD-видео (720p+) по «Мегабол: Футбольные войны»',
    '',
    'Просканировано **508 видео**: все 3 ролика с канала **@ЭльМанжо-ъ2х**, все 255 трансляций и 250 самых свежих видео с канала **@MegaballTV** (остальные ~1 050 более старых роликов 2015–2017 годов на MegaballTV не сканировались, так как в свежих уже набралась огромная база в 1080p60).',
    '',
    '## Сводка по качеству',
    '',
    '| Категория качества | Количество | Для чего лучше всего подходит |',
    '|---|---:|---|',
    f'| **1080p60 / 1080p50** (матчи) | {len(hd1080_60_matches)} | Основные записи для сверки поля, ворот, игроков и мяча |',
    f'| **720p60 / 720p48** (матчи) | {len(hd720_60_matches)} | Дополнительные записи матчей для визуальной сверки |',
    f'| **1080p (25–30 FPS)** — ЭльМанжо | {len(elmanzho)} | Меню, крафт карточек, интерфейс и геймплей от лица игрока |',
    f'| **1080p (25–30 FPS)** — MegaballTV | {len([r for r in hd if r["src"]!="ElManzho" and r["max_h"]>=1080 and r["fps"]<50])} | Чёткая графика, UI матчей, поля и формы |',
    f'| **720p (24–30 FPS)** — MegaballTV | {len([r for r in hd if r["src"]!="ElManzho" and 720<=r["max_h"]<1080 and r["fps"]<48])} | Общий архив матчей |',
    f'| **Всего ≥ 720p** | **421** | Из 508 проверенных (отсеяно 84 ролика в 360p/480p и 3 ошибки 429) |',
    '',
    '---',
    '',
    '## 1. Меню, крафт и вид от игрока — @ЭльМанжо-ъ2х (все в 1080p)',
    '',
    '| Дата | Качество | Длит. | Название | Ссылка |',
    '|---|---|---:|---|---|',
]
for r in sorted(elmanzho, key=lambda x: x['date'], reverse=True):
    m, s = divmod(r['len'], 60)
    lines.append(f"| {r['date']} | `{r['label']}` ({r['max_w']}×{r['max_h']}@{r['fps']}) | {m}:{s:02d} | {r['title']} | [YouTube]({r['url']}) |")

if nocomment_hd:
    lines += [
        '',
        '---',
        '',
        '## 2. HD-матчи без комментаторов (чистый звук игры)',
        '',
        '| Дата | Качество | Длит. | Название | Ссылка |',
        '|---|---|---:|---|---|',
    ]
    for r in sorted(nocomment_hd, key=lambda x: (x['max_h'], x['fps'], x['date']), reverse=True):
        m, s = divmod(r['len'], 60)
        lines.append(f"| {r['date']} | `{r['label']}` | {m}:{s:02d} | {r['title']} | [YouTube]({r['url']}) |")

lines += [
    '',
    '---',
    '',
    f'## 3. Матчи в 1080p60 / 1080p50 — @MegaballTV ({len(hd1080_60_matches)} шт., без подкастов и жеребьёвок)',
    '',
    '> [!TIP]',
    '> Записи в `1080p60` подходят для сверки пропорций поля, игроков, мяча и ворот по отдельным кадрам.',
    '',
    '| Дата | Качество | Длит. | Источник | Название | Ссылка |',
    '|---|---|---:|---|---|---|',
]
for r in sorted(hd1080_60_matches, key=lambda x: x['date'], reverse=True):
    m, s = divmod(r['len'], 60)
    src_lbl = 'Стрим' if 'stream' in r['src'] else 'Видео'
    lines.append(f"| {r['date']} | `{r['label']}` | {m}:{s:02d} | {src_lbl} | {r['title']} | [YouTube]({r['url']}) |")

lines += [
    '',
    '---',
    '',
    f'## 4. Матчи в 720p60 / 720p48 — @MegaballTV ({len(hd720_60_matches)} шт.)',
    '',
    '| Дата | Качество | Длит. | Источник | Название | Ссылка |',
    '|---|---|---:|---|---|---|',
]
for r in sorted(hd720_60_matches, key=lambda x: x['date'], reverse=True):
    m, s = divmod(r['len'], 60)
    src_lbl = 'Стрим' if 'stream' in r['src'] else 'Видео'
    lines.append(f"| {r['date']} | `{r['label']}` | {m}:{s:02d} | {src_lbl} | {r['title']} | [YouTube]({r['url']}) |")

out_md = '\n'.join(lines)
with open(root / 'docs' / 'megaball_hd_catalog.md', 'w', encoding='utf-8') as f:
    f.write(out_md)
print(f'Prepared markdown: {len(lines)} lines')
