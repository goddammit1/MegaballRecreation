"""Verify Weight-Play.html syntax and headless Chromium behavior (zero console/page errors)."""
from pathlib import Path
import re
import subprocess
import sys

STUDY_DIR = Path(__file__).resolve().parent
html_path = STUDY_DIR / 'Weight-Play.html'
html = html_path.read_text(encoding='utf-8')
m = re.search(r'<script type="module">(.*)</script>', html, re.S)
assert m, 'No module script found'
tmp_mjs = STUDY_DIR / '_check_html.mjs'
tmp_mjs.write_text(m.group(1), encoding='utf-8')
try:
    subprocess.run(['node', '--check', str(tmp_mjs)], check=True)
    print('Node --check on Weight-Play.html <script>: OK')
finally:
    tmp_mjs.unlink(missing_ok=True)

from playwright.sync_api import sync_playwright

errors = []
with sync_playwright() as p:
    try:
        browser = p.chromium.launch(headless=True)
    except Exception as exc:
        # Fallback to installed Edge/Chrome channel on Windows if bundled chromium missing
        browser = p.chromium.launch(headless=True, channel='msedge')
    page = browser.new_page(viewport={'width': 1280, 'height': 800})
    page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
    page.on('console', lambda msg: errors.append(f'console.{msg.type}: {msg.text}') if msg.type == 'error' else None)
    page.goto(html_path.resolve().as_uri(), wait_until='load')
    page.wait_for_timeout(150)

    # Start match and switch presets 1..5
    page.click('#start')
    for slot in range(5):
        page.keyboard.press(f'Digit{slot + 1}')
        page.wait_for_timeout(80)
    # Test drills
    for scen in ['drill_pickup', 'drill_endwall', 'drill_receive', 'match']:
        page.select_option('#scenario', scen)
        page.keyboard.down('KeyD')
        page.wait_for_timeout(80)
        page.keyboard.up('KeyD')
    # Test display mode switching via select and KeyV
    for mode in ['off', 'old', 'fixed']:
        page.select_option('#dispMode', mode)
        page.wait_for_timeout(40)
    page.keyboard.press('KeyV')
    assert page.input_value('#dispMode') == 'off'
    page.keyboard.press('KeyV')
    assert page.input_value('#dispMode') == 'old'
    page.keyboard.press('KeyV')
    assert page.input_value('#dispMode') == 'fixed'

    # Test blind mode toggle cycle
    page.click('#blindBtn')
    assert 'скрыто' in page.text_content('#tPreset')
    page.click('#blindBtn')
    assert 'Ключ:' in page.text_content('#blindKey')
    page.click('#blindBtn')
    browser.close()

assert not errors, f'Browser errors detected: {errors}'
print('Playwright headless check of Weight-Play.html: OK (0 console/page errors)')
