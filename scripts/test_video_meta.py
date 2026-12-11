import urllib.request, re, json, sys

sys.stdout.reconfigure(encoding='utf-8')

def inspect_video(vid):
    url = f'https://www.youtube.com/watch?v={vid}'
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
    })
    with urllib.request.urlopen(req, timeout=20) as resp:
        html = resp.read().decode('utf-8', errors='ignore')
    m = re.search(r'var ytInitialPlayerResponse = (\{.*?\});var ', html, re.S)
    if not m:
        m = re.search(r'var ytInitialPlayerResponse = (\{.*?\});</script>', html, re.S)
    if not m:
        return {'id': vid, 'error': 'no playerResponse'}
    data = json.loads(m.group(1))
    vd = data.get('videoDetails', {})
    mf = data.get('microformat', {}).get('playerMicroformatRenderer', {})
    sd = data.get('streamingData', {})
    fmts = sd.get('adaptiveFormats', []) + sd.get('formats', [])
    vfmts = []
    for f in fmts:
        if f.get('width') and f.get('height'):
            vfmts.append((f.get('height', 0), f.get('width', 0), f.get('fps', 0), f.get('qualityLabel', '')))
    vfmts = sorted(set(vfmts), reverse=True)
    return {
        'id': vid,
        'title': vd.get('title'),
        'lengthSeconds': int(vd.get('lengthSeconds', 0)),
        'uploadDate': mf.get('uploadDate'),
        'max_height': vfmts[0][0] if vfmts else 0,
        'max_width': vfmts[0][1] if vfmts else 0,
        'max_fps': vfmts[0][2] if vfmts else 0,
        'max_label': vfmts[0][3] if vfmts else '',
        'top_formats': vfmts[:4],
    }

for vid in ['jllTLYTwJUk', 'Ky-ac7U9Jf0', 'gWQGfvGPWBA', '1b5aJt0Be88']:
    print(inspect_video(vid))
