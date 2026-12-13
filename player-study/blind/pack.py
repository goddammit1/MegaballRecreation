from pathlib import Path
Path('Contact-AB.html').write_text(Path('viewer.in').read_text().replace('REPLAY_DATA',Path('replay.json').read_text()))
