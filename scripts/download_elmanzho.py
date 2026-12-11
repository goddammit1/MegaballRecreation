import sys, os
sys.path.insert(0, r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\scratch\pylib')
import yt_dlp

out_dir = r'C:\Users\goddammit\Desktop\MegaballRecreation\references\video'
os.makedirs(out_dir, exist_ok=True)

urls = [
    'https://www.youtube.com/watch?v=Ky-ac7U9Jf0',
    'https://www.youtube.com/watch?v=1b5aJt0Be88',
    'https://www.youtube.com/watch?v=gWQGfvGPWBA',
]

ydl_opts = {
    'cookiefile': r'C:\Users\goddammit\Downloads\www.youtube.com_cookies.txt',
    'format': 'bv[height=1080][vcodec^=avc1]/bv[height=1080][ext=mp4]/bv[height=1080]/bv[height>=720]',
    'outtmpl': os.path.join(out_dir, '%(id)s.%(ext)s'),
    'noplaylist': True,
    'quiet': False,
    'js_runtimes': {'node': {}},
    'remote_components': ['ejs:github'],
}

with yt_dlp.YoutubeDL(ydl_opts) as ydl:
    for u in urls:
        info = ydl.extract_info(u, download=True)
        print('DOWNLOADED:', info.get('id'), info.get('width'), 'x', info.get('height'), '@', info.get('fps'), info.get('ext'), '|', info.get('title'))
