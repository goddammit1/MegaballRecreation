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

def get_watch_meta(vid):
    url = f'https://www.youtube.com/watch?v={vid}'
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw = resp.read()
        if resp.headers.get('Content-Encoding') == 'gzip':
            raw = gzip.decompress(raw)
        html = raw.decode('utf-8', errors='ignore')
    m = re.search(r'var ytInitialPlayerResponse = (\{.*?\});(?:var |</script>)', html, re.S)
    if not m:
        return {'id': vid, 'error': 'no_resp', 'max_h': 0, 'max_w': 0, 'fps': 0, 'label': '', 'len': 0, 'date': '', 'title': ''}
    data = json.loads(m.group(1))
    vd = data.get('videoDetails', {})
    mf = data.get('microformat', {}).get('playerMicroformatRenderer', {})
    sd = data.get('streamingData', {})
    fmts = sd.get('adaptiveFormats', []) + sd.get('formats', [])
    vfmts = [(f.get('height', 0), f.get('width', 0), f.get('fps', 0), f.get('qualityLabel', '')) for f in fmts if f.get('width') and f.get('height')]
    vfmts = sorted(set(vfmts), reverse=True)
    return {
        'id': vid,
        'title': vd.get('title', ''),
        'len': int(vd.get('lengthSeconds', 0) or 0),
        'date': (mf.get('uploadDate') or '')[:10],
        'max_h': vfmts[0][0] if vfmts else 0,
        'max_w': vfmts[0][1] if vfmts else 0,
        'fps': vfmts[0][2] if vfmts else 0,
        'label': vfmts[0][3] if vfmts else '',
    }

vids = ch['MegaballTV_videos']
strms = ch['MegaballTV_streams']
sample_v = [vids[i]['id'] for i in range(0, len(vids), max(1, len(vids)//15))]
sample_s = [strms[i]['id'] for i in range(0, len(strms), max(1, len(strms)//10))]

t0 = time.time()
with ThreadPoolExecutor(max_workers=8) as ex:
    res_v = list(ex.map(get_watch_meta, sample_v))
    res_s = list(ex.map(get_watch_meta, sample_s))

print('=== SAMPLE VIDEOS ===')
for m in res_v:
    print(f"  {m['date']} | {m['label']:>7} ({m['max_w']}x{m['max_h']}@{m['fps']}) | {m['len']:>4}s | {m['id']} | {m['title'][:65]}")
print('=== SAMPLE STREAMS ===')
for m in res_s:
    print(f"  {m['date']} | {m['label']:>7} ({m['max_w']}x{m['max_h']}@{m['fps']}) | {m['len']:>4}s | {m['id']} | {m['title'][:65]}")
print(f'Done {len(res_v)+len(res_s)} checks in {time.time()-t0:.1f}s')
