import sys, os
sys.path.insert(0, r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\scratch\pylib')
import yt_dlp

out_dir = r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\scratch\video'
os.makedirs(out_dir, exist_ok=True)

ydl_opts = {
    'cookiefile': r'C:\Users\goddammit\Downloads\www.youtube.com_cookies.txt',
    'format': 'bv[height=1080][fps>=50][vcodec^=avc1]/bv[height=1080][fps>=50][ext=mp4]/bv[height=1080][fps>=50]/bv[height>=720]',
    'outtmpl': os.path.join(out_dir, '%(id)s.%(ext)s'),
    'noplaylist': True,
    'quiet': False,
    'js_runtimes': {'node': {}},
    'remote_components': ['ejs:github'],
}

with yt_dlp.YoutubeDL(ydl_opts) as ydl:
    info = ydl.extract_info('https://www.youtube.com/watch?v=Yn3ZQafecNY', download=True)
    fn = ydl.prepare_filename(info)
    print('DOWNLOADED_FILE:', fn)
    print('META:', info.get('width'), 'x', info.get('height'), '@', info.get('fps'), 'vcodec:', info.get('vcodec'), 'duration:', info.get('duration'))
