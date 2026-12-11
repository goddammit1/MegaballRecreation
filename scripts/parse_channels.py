import urllib.request, re, json, sys, subprocess

sys.stdout.reconfigure(encoding='utf-8')

def fetch_initial_data(url):
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
    })
    with urllib.request.urlopen(req, timeout=20) as resp:
        html = resp.read().decode('utf-8', errors='ignore')
    m = re.search(r'var ytInitialData = (\{.*?\});</script>', html, re.S)
    if not m:
        return None, None
    api_key_m = re.search(r'"INNERTUBE_API_KEY":"([^"]+)"', html)
    ctx_m = re.search(r'"INNERTUBE_CONTEXT":(\{.*?\}),"INNERTUBE_CONTEXT_CLIENT_NAME"', html)
    return json.loads(m.group(1)), (api_key_m.group(1) if api_key_m else None)

def extract_videos_and_token(obj):
    videos = []
    tokens = []
    def walk(node):
        if isinstance(node, dict):
            if 'videoRenderer' in node:
                vr = node['videoRenderer']
                vid = vr.get('videoId')
                title = ''.join(r.get('text','') for r in vr.get('title',{}).get('runs',[]))
                dur = vr.get('lengthText',{}).get('simpleText','')
                pub = vr.get('publishedTimeText',{}).get('simpleText','')
                if vid:
                    videos.append({'id': vid, 'title': title, 'duration': dur, 'published': pub})
                return
            if 'lockupViewModel' in node:
                lv = node['lockupViewModel']
                vid = lv.get('contentId')
                title = lv.get('metadata',{}).get('lockupMetadataViewModel',{}).get('title',{}).get('content','')
                # extract metadata rows
                rows = lv.get('metadata',{}).get('lockupMetadataViewModel',{}).get('metadata',{}).get('contentMetadataViewModel',{}).get('metadataRows',[])
                meta_texts = []
                for row in rows:
                    for part in row.get('metadataParts',[]):
                        t = part.get('text',{}).get('content','')
                        if t: meta_texts.append(t)
                # extract badge/duration
                dur = ''
                overlays = lv.get('contentImage',{}).get('thumbnailViewModel',{}).get('overlays',[])
                for ov in overlays:
                    for b in ov.get('thumbnailOverlayBadgeViewModel',{}).get('thumbnailBadges',[]):
                        t = b.get('thumbnailBadgeViewModel',{}).get('text','')
                        if t: dur = t
                if vid and lv.get('contentType') == 'LOCKUP_CONTENT_TYPE_VIDEO':
                    videos.append({'id': vid, 'title': title, 'duration': dur, 'meta': ' | '.join(meta_texts)})
                return
            if 'continuationCommand' in node:
                tok = node['continuationCommand'].get('token')
                if tok:
                    tokens.append(tok)
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for x in node:
                walk(x)
    walk(obj)
    return videos, tokens

for name, url in [
    ('MegaballTV', 'https://www.youtube.com/@MegaballTV/videos'),
    ('ElManzho', 'https://www.youtube.com/@%D0%AD%D0%BB%D1%8C%D0%9C%D0%B0%D0%BD%D0%B6%D0%BE-%D1%8A2%D1%85/videos'),
]:
    data, api_key = fetch_initial_data(url)
    vids, toks = extract_videos_and_token(data)
    print(f'=== {name}: page1={len(vids)} videos, tokens={len(toks)} ===')
    for v in vids[:10]:
        print(' ', v)
    if vids:
        test_id = vids[0]['id']
        r = subprocess.run(['yt-dlp', '--list-formats', f'https://www.youtube.com/watch?v={test_id}'], capture_output=True, text=True, encoding='utf-8')
        print(f'  Test yt-dlp on {test_id}: rc={r.returncode}')
        for line in r.stdout.splitlines():
            if 'mp4' in line or 'webm' in line:
                print('   ', line[:100])
        if r.returncode != 0:
            print('  ERR:', r.stderr[:300])
