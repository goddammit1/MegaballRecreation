"""Build the file:// practice page using the exact game modules and weights."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
GAME = ROOT / 'prototype'
JS = GAME / 'js'
REQUIRE = re.compile(r"""(?P<prefix>\b(?:from|import)\s*)(?P<q>['"])(?P<path>\.[^'"]+)(?P=q)""")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def encode(blob):
    return base64.b64encode(blob).decode('ascii')


def pack(file, target):
    paths = dict(model=JS/'h1/H1.json', decoder=JS/'h1/decoder.json', weights=file, easy=JS/'easy/weights.json')
    h1 = json.loads((JS/'h1/manifest.json').read_text())
    for name in h1['strict']:
        path = ROOT/name[1:] if name.startswith('/') else GAME/name
        assert sha(path) == h1['files'][name], name
    assert sha(paths['model']) == h1['modelSha'] == json.loads(file.read_text())['base']
    entry = HERE/'preview.mjs'
    modules = {}

    def add(path):
        path = path.resolve()
        assert path.is_relative_to(ROOT) and path.suffix in {'.mjs', '.js'}
        if path in modules:
            return
        text = path.read_text('utf-8-sig')
        assert 'node:' not in text and 'import.meta.url' not in text
        modules[path] = text
        for match in REQUIRE.finditer(text):
            add(path.parent / match['path'])

    add(entry)
    names = {path: 'mb-'+str(i) for i, path in enumerate(sorted(modules))}
    imports = {}
    for path, text in modules.items():
        def replace(m):
            name = names[(path.parent / m['path']).resolve()]
            return m['prefix'] + m['q'] + name + m['q']
        script = REQUIRE.sub(replace,text)
        imports[names[path]] = 'data:text/javascript;base64,' + encode(script.encode('utf8'))

    proof = dict(modelSha=sha(paths['model']),decoderSha=sha(paths['decoder']),hardSha=sha(file),
                 easySha=sha(paths['easy']),
                 sources={p.relative_to(ROOT).as_posix():sha(p) for p in modules})
    tags = []
    for key, path in paths.items():
        # Base64 carries the decoder's original CRLF bytes through HTML parsing.
        text = encode(path.read_bytes())
        tags.append(f'<script type="application/octet-stream" id="{key}">{text}</script>')
    tags.append('<script type="application/json" id="proof">'+json.dumps(proof)+'</script>')
    tags.append('<script type="importmap">'+json.dumps({'imports':imports})+'</script>')
    tags.append('<script type="module">import "'+names[entry]+'";</script>')
    page = (HERE / 'preview.html').read_text('utf8')
    page = page.replace('FONT_DATA',encode((GAME/'assets/fonts/Rubik-Variable.ttf').read_bytes()))
    page = page.replace('BALL_DATA',encode((GAME/'assets/menu/brand-ball.svg').read_bytes()))
    page = page.replace('<!--PACK-->','\n'.join(tags))
    target.parent.mkdir(exist_ok=True,parents=True)
    target.write_text(page,'utf8',newline='\n')
    print(target, target.stat().st_size, sha(target))


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('file',nargs='?',type=Path,default=JS/'hard/weights.json')
    cli.add_argument('output',nargs='?',type=Path,default=ROOT/'outputs/hard/Play-Hard.html')
    p = cli.parse_args()
    pack(p.file,p.output)
