"""Reproduce the historical experiments against their pre-merge engine."""
import io,subprocess,zipfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
REV='17cd04f4aca82eccccf07a623aa672f100d9ab4f'
def original(path):
    return subprocess.check_output(['git','show',f'{REV}:{path}'],cwd=ROOT).decode('utf8')
def copy_engine(dest):
    archive=subprocess.check_output(['git','archive','--format=zip',REV,'prototype/js','lab/physics.js'],cwd=ROOT)
    with zipfile.ZipFile(io.BytesIO(archive)) as files:
        files.extractall(dest)
