import urllib.request, json, sys, re, time, gzip
from concurrent.futures import ThreadPoolExecutor

sys.stdout.reconfigure(encoding='utf-8')

with open(r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\scratch\all_channel_videos.json', encoding='utf-8') as f:
    ch = json.load(f)

HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
    'Accept-Encoding': 'gzip',
}

def get_watch_meta(item):
    src, vid = item
    url = f'https://www.youtube.com/watch?v={vid}'
    for attempt in range(2):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = resp.read()
                if resp.headers.get('Content-Encoding') == 'gzip':
                    raw = gzip.decompress(raw)
                html = raw.decode('utf-8', errors='ignore')
            m = re.search(r'var ytInitialPlayerResponse = (\{.*?\});(?:var |</script>)', html, re.S)
            if not m:
                return {'src': src, 'id': vid, 'error': 'no_resp', 'max_h': 0, 'max_w': 0, 'fps': 0, 'label': '', 'len': 0, 'date': '', 'title': ''}
            data = json.loads(m.group(1))
            vd = data.get('videoDetails', {})
            mf = data.get('microformat', {}).get('playerMicroformatRenderer', {})
            sd = data.get('streamingData', {})
            fmts = sd.get('adaptiveFormats', []) + sd.get('formats', [])
            vfmts = [(f.get('height', 0), f.get('width', 0), f.get('fps', 0), f.get('qualityLabel', '')) for f in fmts if f.get('width') and f.get('height')]
            vfmts = sorted(set(vfmts), reverse=True)
            return {
                'src': src,
                'id': vid,
                'url': f'https://www.youtube.com/watch?v={vid}',
                'title': vd.get('title', ''),
                'len': int(vd.get('lengthSeconds', 0) or 0),
                'date': (mf.get('uploadDate') or '')[:10],
                'views': int(vd.get('viewCount', 0) or 0),
                'max_h': vfmts[0][0] if vfmts else 0,
                'max_w': vfmts[0][1] if vfmts else 0,
                'fps': vfmts[0][2] if vfmts else 0,
                'label': vfmts[0][3] if vfmts else '',
            }
        except Exception as e:
            if attempt == 1:
                return {'src': src, 'id': vid, 'error': str(e), 'max_h': 0, 'max_w': 0, 'fps': 0, 'label': '', 'len': 0, 'date': '', 'title': ''}
            time.sleep(1.5)

tasks = []
for v in ch['ElManzho_videos']:
    tasks.append(('ElManzho', v['id']))
for v in ch['MegaballTV_streams']:
    tasks.append(('MegaballTV_stream', v['id']))
for v in ch['MegaballTV_videos'][:250]:
    tasks.append(('MegaballTV_video', v['id']))

t0 = time.time()
with ThreadPoolExecutor(max_workers=6) as ex:
    results = list(ex.map(get_watch_meta, tasks))
elapsed = time.time() - t0

# Stats
from collections import Counter
by_src_label = Counter((r['src'], r['label'] or r.get('error','err')) for r in results)
print(f'Scanned {len(results)} videos in {elapsed:.1f}s')
print('\n=== Quality distribution ===')
for (src, lbl), cnt in sorted(by_src_label.items()):
    print(f'  {src:20s} | {lbl:12s} : {cnt}')

hd = [r for r in results if r['max_h'] >= 720]
hd60 = [r for r in hd if r['fps'] >= 50]
hd1080_60 = [r for r in hd if r['max_h'] >= 1080 and r['fps'] >= 50]
hd1080 = [r for r in hd if r['max_h'] >= 1080 and r['fps'] < 50]
hd720_60 = [r for r in hd if 720 <= r['max_h'] < 1080 and r['fps'] >= 50]

print(f'\nTotal >=720p: {len(hd)} / {len(results)}')
print(f'  1080p60: {len(hd1080_60)}')
print(f'  1080p (<=30fps): {len(hd1080)}')
print(f'  720p60: {len(hd720_60)}')
print(f'  720p (<=30fps): {len(hd) - len(hd1080_60) - len(hd1080) - len(hd720_60)}')

print('\n=== ElManzho (all) ===')
for r in results:
    if r['src'] == 'ElManzho':
        print(f"  {r['date']} | {r['label']:>7} | {r['len']:>4}s | {r['url']} | {r['title']}")

print('\n=== Top 25 MegaballTV 1080p60 ===')
for r in sorted(hd1080_60, key=lambda x: x['date'], reverse=True)[:25]:
    print(f"  {r['date']} | {r['label']:>7} | {r['len']:>4}s | {r['url']} | {r['title']}")

print('\n=== Top 15 MegaballTV 720p60 ===')
for r in sorted(hd720_60, key=lambda x: x['date'], reverse=True)[:15]:
    print(f"  {r['date']} | {r['label']:>7} | {r['len']:>4}s | {r['url']} | {r['title']}")

print('\n=== Top 15 MegaballTV 1080p (<=30fps) ===')
for r in sorted(hd1080, key=lambda x: x['date'], reverse=True)[:15]:
    if r['src'] != 'ElManzho':
        print(f"  {r['date']} | {r['label']:>7} | {r['len']:>4}s | {r['url']} | {r['title']}")

with open(r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\scratch\hd_catalog.json', 'w', encoding='utf-8') as f:
    json.dump({'all_scanned': results, 'hd_720p_plus': hd}, f, ensure_ascii=False, indent=2)
