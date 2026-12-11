import subprocess, sys, json

sys.stdout.reconfigure(encoding='utf-8')
urls = [
    ('MegaballTV', 'https://www.youtube.com/@MegaballTV/videos'),
    ('MegaballTV_streams', 'https://www.youtube.com/@MegaballTV/streams'),
    ('ElManzho', 'https://www.youtube.com/@%D0%AD%D0%BB%D1%8C%D0%9C%D0%B0%D0%BD%D0%B6%D0%BE-%D1%8A2%D1%85/videos'),
    ('ElManzho_streams', 'https://www.youtube.com/@%D0%AD%D0%BB%D1%8C%D0%9C%D0%B0%D0%BD%D0%B6%D0%BE-%D1%8A2%D1%85/streams'),
]
out = {}
for name, url in urls:
    r = subprocess.run(['yt-dlp', '--flat-playlist', '-J', url], capture_output=True, text=True, encoding='utf-8')
    if r.returncode != 0:
        print(f'=== {name}: ERROR ({r.returncode}) ===')
        print(r.stderr[:400])
        continue
    data = json.loads(r.stdout)
    entries = data.get('entries', [])
    out[name] = entries
    print(f'=== {name}: {len(entries)} videos ===')
    for e in entries[:15]:
        print(f"  {e.get('id')} | {e.get('duration')}s | {e.get('title')}")

with open(r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\scratch\channels.json', 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False, indent=2)
