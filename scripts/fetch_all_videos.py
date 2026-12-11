import urllib.request, re, json, sys, time

sys.stdout.reconfigure(encoding='utf-8')

HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
}

def fetch_tab_all(url, max_pages=100):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as resp:
        html = resp.read().decode('utf-8', errors='ignore')
    m = re.search(r'var ytInitialData = (\{.*?\});</script>', html, re.S)
    if not m:
        return []
    data = json.loads(m.group(1))
    api_key = re.search(r'"INNERTUBE_API_KEY":"([^"]+)"', html).group(1)
    client_ver = re.search(r'"clientVersion":"([^"]+)"', html).group(1)

    seen = set()
    all_vids = []

    def extract(obj):
        vids = []
        tok = None
        def walk(node):
            nonlocal tok
            if isinstance(node, dict):
                if 'videoRenderer' in node:
                    vr = node['videoRenderer']
                    vid = vr.get('videoId')
                    title = ''.join(r.get('text','') for r in vr.get('title',{}).get('runs',[]))
                    dur = vr.get('lengthText',{}).get('simpleText','')
                    pub = vr.get('publishedTimeText',{}).get('simpleText','')
                    badges = [b.get('metadataBadgeRenderer',{}).get('label','') for b in vr.get('badges',[])]
                    if vid:
                        vids.append({'id': vid, 'title': title, 'duration': dur, 'published': pub, 'badges': badges})
                    return
                if 'lockupViewModel' in node:
                    lv = node['lockupViewModel']
                    vid = lv.get('contentId')
                    if vid and lv.get('contentType') == 'LOCKUP_CONTENT_TYPE_VIDEO':
                        title = lv.get('metadata',{}).get('lockupMetadataViewModel',{}).get('title',{}).get('content','')
                        rows = lv.get('metadata',{}).get('lockupMetadataViewModel',{}).get('metadata',{}).get('contentMetadataViewModel',{}).get('metadataRows',[])
                        meta_texts = [p.get('text',{}).get('content','') for r in rows for p in r.get('metadataParts',[]) if p.get('text',{}).get('content','')]
                        vids.append({'id': vid, 'title': title, 'meta': ' | '.join(meta_texts)})
                    return
                if 'continuationItemRenderer' in node:
                    t = node['continuationItemRenderer'].get('continuationEndpoint',{}).get('continuationCommand',{}).get('token')
                    if t:
                        tok = t
                    return
                for v in node.values():
                    walk(v)
            elif isinstance(node, list):
                for x in node:
                    walk(x)
        walk(obj)
        return vids, tok

    # Find the selected tab first so we don't pick continuation tokens from other tabs
    selected_tab = data
    for tab in data.get('contents',{}).get('twoColumnBrowseResultsRenderer',{}).get('tabs',[]):
        tr = tab.get('tabRenderer', {})
        if tr.get('selected'):
            selected_tab = tr
            break

    vids, tok = extract(selected_tab)
    for v in vids:
        if v['id'] not in seen:
            seen.add(v['id'])
            all_vids.append(v)

    page = 1
    while tok and page < max_pages:
        page += 1
        body = json.dumps({
            'context': {
                'client': {
                    'clientName': 'WEB',
                    'clientVersion': client_ver,
                    'hl': 'ru',
                    'gl': 'RU',
                }
            },
            'continuation': tok
        }).encode('utf-8')
        creq = urllib.request.Request(
            f'https://www.youtube.com/youtubei/v1/browse?key={api_key}',
            data=body,
            headers={**HEADERS, 'Content-Type': 'application/json'}
        )
        with urllib.request.urlopen(creq, timeout=20) as resp:
            cdata = json.loads(resp.read().decode('utf-8', errors='ignore'))
        vids, tok = extract(cdata)
        new_cnt = 0
        for v in vids:
            if v['id'] not in seen:
                seen.add(v['id'])
                all_vids.append(v)
                new_cnt += 1
        if new_cnt == 0:
            break
    return all_vids

res = {}
for name, url in [
    ('MegaballTV_videos', 'https://www.youtube.com/@MegaballTV/videos'),
    ('MegaballTV_streams', 'https://www.youtube.com/@MegaballTV/streams'),
    ('ElManzho_videos', 'https://www.youtube.com/@%D0%AD%D0%BB%D1%8C%D0%9C%D0%B0%D0%BD%D0%B6%D0%BE-%D1%8A2%D1%85/videos'),
]:
    vids = fetch_tab_all(url)
    res[name] = vids
    print(f'{name}: {len(vids)} videos')
    if vids:
        print('  newest:', vids[0]['id'], vids[0]['title'], vids[0].get('meta',''))
        print('  oldest:', vids[-1]['id'], vids[-1]['title'], vids[-1].get('meta',''))

with open(r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\scratch\all_channel_videos.json', 'w', encoding='utf-8') as f:
    json.dump(res, f, ensure_ascii=False, indent=2)
