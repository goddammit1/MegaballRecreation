import subprocess, sys, json, re, urllib.request

sys.stdout.reconfigure(encoding='utf-8')

def get_channel_id(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=20) as resp:
        html = resp.read().decode('utf-8', errors='ignore')
    m = re.search(r'"externalId":"(UC[a-zA-Z0-9_-]{22})"', html)
    if not m:
        m = re.search(r'channel_id=(UC[a-zA-Z0-9_-]{22})', html)
    return m.group(1) if m else None

channels = [
    ('MegaballTV', 'https://www.youtube.com/@MegaballTV/videos'),
    ('ElManzho', 'https://www.youtube.com/@%D0%AD%D0%BB%D1%8C%D0%9C%D0%B0%D0%BD%D0%B6%D0%BE-%D1%8A2%D1%85/videos'),
]

out = {}
for name, url in channels:
    cid = get_channel_id(url)
    print(f'{name} channel_id = {cid}')
    if not cid:
        continue
    pl_url = f'https://www.youtube.com/playlist?list=UU{cid[2:]}'
    r = subprocess.run(['yt-dlp', '--flat-playlist', '-J', pl_url], capture_output=True, text=True, encoding='utf-8')
    if r.returncode != 0:
        print(f'  ERROR: {r.stderr[:400]}')
        continue
    data = json.loads(r.stdout)
    entries = data.get('entries', [])
    out[name] = {'channel_id': cid, 'playlist': pl_url, 'entries': entries}
    print(f'  Total uploads: {len(entries)}')
    for e in entries[:10]:
        print(f"    {e.get('id')} | {e.get('duration')}s | {e.get('title')}")

with open(r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\scratch\channels_uu.json', 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False, indent=2)
