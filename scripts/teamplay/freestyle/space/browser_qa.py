"""Headless checks for the self-contained file and the local HTTP build."""
import argparse
import contextlib
import http.server
import json
from pathlib import Path
import subprocess
import threading
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[4]
GAME = ROOT/"prototype"
OUT = ROOT/"outputs/freestyle/Play-F1-Space.html"
SCRATCH = ROOT/"scratch/h1_freestyle/space/checks"
MODEL = GAME/"js/freestyle/space"


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def translate_path(self, path):
        name = urlparse(path).path
        if name == "/lab/physics.js":
            return str(ROOT/"lab/physics.js")
        return super().translate_path(name)


@contextlib.contextmanager
def serve():
    def handle(*args, **kwargs):
        return Handler(*args, **kwargs, directory=str(GAME))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handle) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/freestyle.html"
        finally:
            server.shutdown()
            thread.join()


def check(browser, url, offline):
    page = browser.new_page(viewport={"width": 1366, "height": 768}, accept_downloads=True)
    page.set_default_timeout(45000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)[:250]))
    page.on("console", lambda m: errors.append(m.text[:250]) if m.type in ("error", "warning") else None)
    if offline:
        page.on("request", lambda q: errors.append(q.url[:110]) if q.url.startswith("http") else None)
    page.goto(url + "?automation=1&variant=space&seed=7654321")
    page.wait_for_function("() => !!window.f1Test || document.querySelector('#status').textContent.includes('Не удалось')")
    assert page.evaluate("!!window.f1Test"), page.locator("#status").text_content()
    assert page.title().endswith("F1 Space")
    assert page.locator("#blue").input_value() == "F1" and page.locator("#red").input_value() == "H1"
    assert page.locator("#blue option").count() == 4 and page.is_visible("#reel")
    page.evaluate("document.fonts.ready")
    page.click("#play")
    clips = json.loads((MODEL/"gallery.json").read_bytes())
    for k, item in enumerate(clips):
        assert page.inner_text("#caption") == item["title"]
        page.eval_on_selector("#seek", "(s,n)=>{s.value=n;s.dispatchEvent(new Event('input'))}",
                              round(1000*item["hit"]/(len(item["frames"])-1)))
        if offline:
            page.locator("#reel").screenshot(path=SCRATCH/f"clip-{k}.png")
        if "other" in item:
            page.click("#switch")
            assert page.inner_text("#source") == item["other"]["source"]
            if offline:
                page.locator("#reel").screenshot(path=SCRATCH/f"clip-{k}-alt.png")
            page.click("#switch")
            assert page.inner_text("#source") == item["source"]
        page.click("#next")
    page.select_option("#clips", str(len(clips)-1))
    assert page.inner_text("#caption") == clips[-1]["title"]
    page.select_option("#clips", "0")
    page.click("#prev")
    page.click("#next")
    page.click("#zoom")
    page.click("#zoom")
    page.click("#speed")
    assert page.inner_text("#speed") == "1×"
    for w, h in [(412, 904), (896, 540), (1280, 720), (1920, 1080), (1366, 768)]:
        page.set_viewport_size(dict(width=w, height=h))
        size = page.eval_on_selector("#menu", "(e)=>[e.scrollWidth,e.clientWidth,e.scrollHeight,e.clientHeight]")
        assert size[0] <= size[1]+1, size
        if offline and w in (1366, 412):
            page.screenshot(path=SCRATCH/f"menu-{w}.png")
    page.click("#start")
    # Drive the existing game step on its own thread of execution, bypassing
    # only the real-time wall clock. Keyboard input still uses DOM listeners.
    page.evaluate("() => {let g=f1Test();while(g.match.phase==='countdown')g.step();}")
    page.keyboard.down("d")
    page.keyboard.down("Shift")
    page.keyboard.press("Space")
    page.keyboard.down("e")
    page.evaluate("() => {let g=f1Test();for (let i=0;i<30;i++)g.step();}")
    assert page.evaluate("f1Test().match.arena.players[0].charge") >= .44
    for key in ["e", "d", "Shift"]:
        page.keyboard.up(key)
    page.keyboard.press("Escape")
    assert page.evaluate("f1Test().state") == "pause"
    assert not page.is_visible("#save")
    page.click("#resume")
    page.keyboard.press("r")
    assert page.evaluate("f1Test().match.phase") == "countdown"
    page.click("#pause")
    page.click("#setup")
    page.click('label:has(input[value="watch"])')
    page.click('label:has(input[value="300"])')
    page.select_option("#red", "F1")
    page.select_option("#blue", "hard")
    page.click("#start")
    assert page.evaluate("f1Test().match.remaining") == 18000
    assert page.evaluate("f1Test().match.botSources()") == ["hard"]*3+["F1"]*3
    page.click("#pause")
    page.click("#setup")
    if offline:
        page.select_option("#red", "H1")
        page.select_option("#blue", "F1")
        page.click('label:has(input[value="120"])')
        page.click(".record")
        page.click("#start")
        page.evaluate("() => {let g=f1Test();for (let i=0;i<270;i++)g.step();}")
        page.screenshot(path=SCRATCH/"live.png")
        page.keyboard.press("Escape")
        page.click("#resume")
        result = page.evaluate("""() => {
          const g=f1Test();let n=0;
          while(g.match.phase!=='finished' && n++<14000)g.step();
          return [f1Test().state, g.match.recorder.record.final.liveTicks, g.match.score];
        }""")
        assert result[:2] == ["finished", 7200], result
        print("Full game", result)
        with page.expect_download() as save:
            page.click("#save")
        saved = SCRATCH/"offline.json"
        save.value.save_as(saved)
        record = json.loads(saved.read_bytes())
        assert record["complete"] and record["meta"]["policy"]["variant"] == "F1 Space"
        assert record["meta"]["policy"]["freestyleSha"] == json.loads((MODEL/"manifest.json").read_bytes())["weights"]
        page.wait_for_function("!document.getElementById('save').disabled")
        page.click("#setup")
        subprocess.run(["node", str(Path(__file__).with_name("verify_browser.mjs")), str(saved)],
                       cwd=ROOT, check=True)
    page.close()
    if errors:
        raise AssertionError(errors[:4])
    print("OK", "file" if offline else "HTTP", len(clips), "clips")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--file", type=Path, default=OUT)
    cli.add_argument("--chrome", type=Path, default=Path("C:/Program Files/Google/Chrome/Application/chrome.exe"))
    opts = cli.parse_args()
    SCRATCH.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pl:
        chrome = pl.chromium.launch(headless=True, executable_path=str(opts.chrome) if opts.chrome.exists() else None)
        check(chrome, opts.file.resolve().as_uri(), True)
        with serve() as url:
            check(chrome, url, False)
        chrome.close()
