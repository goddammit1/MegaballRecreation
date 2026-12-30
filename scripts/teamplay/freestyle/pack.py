"""Bundle the 3v3 test and its frozen checkpoints as one offline HTML file."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[3]
GAME = ROOT / "prototype"
F1 = GAME / "js/freestyle"
OUT = ROOT / "outputs/freestyle/Play-F1.html"
IMPORT = re.compile(r"""(?P<prefix>\b(?:from|import)\s*)(?P<q>['"])(?P<path>\.[^'"]+)(?P=q)""")
ENGINE = ("factory", "policy", "style", "options")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def b64(data):
    return base64.b64encode(data).decode("ascii")


def locate(name):
    path = (ROOT / name[1:] if name.startswith("/") else GAME / name).resolve()
    if not path.is_relative_to(ROOT):
        raise ValueError(f"Outside the project: {name}")
    return path


def validate(seal, space=False):
    h1 = json.loads((GAME / "js/h1/manifest.json").read_bytes())
    for name in h1["strict"]:
        if sha(locate(name)) != h1["files"][name]:
            raise ValueError(f"Wrong H1 dependency {name}")
    model = F1/"space" if space else F1
    prefix = "./js/freestyle/space/" if space else "./js/freestyle/"
    weights = model / "weights.json"
    if json.loads(weights.read_bytes())["base"] != h1["modelSha"]:
        raise ValueError("Wrong baseline")
    sources = {"./js/freestyle/" + file + ".mjs": sha(F1 / (file+".mjs")) for file in ENGINE}
    manifest = dict(base=h1["modelSha"], weights=sha(weights), gallery=sha(model/"gallery.json"),
                    sources=sources)
    names = ["./js/h1/manifest.json", *h1["files"], "./js/easy/weights.json",
             "./js/hard/weights.json", prefix+"manifest.json",
             prefix+"weights.json", prefix+"gallery.json", *sources]
    medium = model / "weights_medium.json"
    if medium.exists():
        if json.loads(medium.read_bytes())["base"] != h1["modelSha"]:
            raise ValueError("Wrong medium baseline")
        manifest["mediumWeights"] = sha(medium)
        names.append(prefix + "weights_medium.json")
    path = model / "manifest.json"
    if seal:
        path.write_text(json.dumps(manifest, indent=2)+"\n", encoding="utf-8", newline="\n")
    if json.loads(path.read_bytes()) != manifest:
        raise ValueError("The bundle changed. Check the files before using --seal")
    return {name: b64(locate(name).read_bytes()) for name in names}


def modules(entry):
    source = {}

    def add(path):
        path = path.resolve()
        if path in source:
            return
        if not path.is_relative_to(ROOT) or path.suffix not in (".mjs", ".js"):
            raise ValueError(f"Unexpected module {path}")
        script = path.read_text("utf-8-sig")
        if "node:" in script or "import.meta.url" in script:
            raise ValueError(f"Not a standalone module {path}")
        source[path] = script
        for match in IMPORT.finditer(script):
            add(path.parent / match["path"])

    add(entry)
    names = {path: "f1-"+str(i) for i, path in enumerate(sorted(source))}
    imports = {}
    for path, script in source.items():
        def replace(m):
            name = names[(path.parent / m["path"]).resolve()]
            return m["prefix"] + m["q"] + name + m["q"]
        imports[names[path]] = "data:text/javascript;base64," + b64(IMPORT.sub(replace, script).encode())
    return json.dumps({"imports": imports}), names[entry]


def pack(out=None, seal=False, space=False):
    out = out or (OUT.with_name("Play-F1-Space.html") if space else OUT)
    assets = json.dumps(validate(seal, space), separators=(",", ":"))
    imports, name = modules(F1 / "play.mjs")
    tags = (f'<script type="application/json" id="assets">{assets}</script>\n'
            f'<script type="importmap">{imports}</script>\n'
            f'<script type="module">import "{name}"</script>')
    html = (GAME/"freestyle.html").read_text("utf-8")
    if space:
        html = html.replace('<html lang="ru">','<html lang="ru" data-model="space">')
    css = (F1/"play.css").read_text("utf-8")
    for font in ["Rubik-Variable.ttf", "Rubik-Italic-Variable.ttf"]:
        css = css.replace("../../assets/fonts/"+font,
                          "data:font/ttf;base64,"+b64((GAME/"assets/fonts"/font).read_bytes()))
    ball = "data:image/svg+xml;base64,"+b64((GAME/"assets/menu/brand-ball.svg").read_bytes())
    html = html.replace("./assets/menu/brand-ball.svg", ball)
    html = html.replace('<link rel="stylesheet" href="./js/freestyle/play.css">', "<style>"+css+"</style>")
    html = html.replace('<script type="module" src="./js/freestyle/play.mjs"></script>', tags)
    if 'src="./' in html or 'href="./' in html or "url(../" in html or tags not in html:
        raise ValueError("External dependencies in offline page")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8", newline="\n")
    print(out, out.stat().st_size, sha(out))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out", type=Path)
    cli.add_argument("--space", action="store_true", help="Build the separate F1 Space playtest")
    cli.add_argument("--seal", action="store_true", help="Update the F1 manifest after an intentional change")
    pack(**vars(cli.parse_args()))
