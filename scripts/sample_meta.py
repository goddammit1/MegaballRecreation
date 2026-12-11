import urllib.request, json, sys, re, time

sys.stdout.reconfigure(encoding='utf-8')

with open(r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\scratch\all_channel_videos.json', encoding='utf-8') as f:
    ch = json.load(f)

HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
}

# Grab API key & clientVersion from watch page once
req = urllib.request.Request('https://www.youtube.com/watch?v=jllTLYTwJUk', headers=HEADERS)
html = urllib.request.urlopen(req, timeout=20).read().decode('utf-8', errors='ignore')
api_key = re.search(r'"INNERTUBE_API_KEY":"([^"]+)"', html).group(1)
client_ver = re.search(r'"clientVersion":"([^"]+)"', html).group(1)

def get_player_meta(vid):
    body = json.dumps({
        'context': {
            'client': {
                'clientName': 'WEB',
                'clientVersion': client_ver,
                'hl': 'ru',
                'gl': 'RU',
            }
        },
        'videoId': vid
    }).encode('utf-8')
    req = urllib.request.Request(
        f'https://www.youtube.com/youtubei/v1/player?key={api_key}',
        data=body,
        headers={**HEADERS, 'Content-Type': 'application/json'}
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read().decode('utf-8', errors='ignore'))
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
        'status': data.get('playabilityStatus', {}).get('status', ''),
    }

vids = ch['MegaballTV_videos']
strms = ch['MegaballTV_streams']
# Sample 15 evenly spaced videos + 10 evenly spaced streams
sample_v = [vids[i]['id'] for i in range(0, len(vids), max(1, len(vids)//15))]
sample_s = [strms[i]['id'] for i in range(0, len(strms), max(1, len(strms)//10))]

t0 = time.time()
print('=== SAMPLE VIDEOS ===')
for vid in sample_v:
    m = get_player_meta(vid)
    print(f"  {m['date']} | {m['label']:>7} ({m['max_w']}x{m['max_h']}@{m['fps']}) | {m['len']:>4}s | {m['id']} | {m['title'][:65]}")
print('=== SAMPLE STREAMS ===')
for vid in sample_s:
    m = get_player_meta(vid)
    print(f"  {m['date']} | {m['label']:>7} ({m['max_w']}x{m['max_h']}@{m['fps']}) | {m['len']:>4}s | {m['id']} | {m['title'][:65]}")
print(f'Done {len(sample_v)+len(sample_s)} checks in {time.time()-t0:.1f}s')
