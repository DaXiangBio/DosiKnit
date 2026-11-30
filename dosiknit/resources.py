"""Verify and install the separately distributed frozen model resources."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import zipfile

from .config import PACKAGE_DIR, resource_paths


def manifest():
    return json.loads((PACKAGE_DIR / 'data/model_manifest.json').read_text())


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(4 * 1024**2), b''):
            digest.update(block)
    return digest.hexdigest()


def check_file(path, expected, size=None):
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(
            f'Missing model resource: {path}. Run "python predict.py setup --help" '
            'to install the release assets, or set DOSIKNIT_WEIGHTS_DIR and DOSIKNIT_RNAFM.')
    if size is not None and path.stat().st_size != size:
        raise ValueError(f'Model resource has the wrong size: {path}')
    if sha256(path) != expected:
        raise ValueError(f'Model resource SHA256 mismatch: {path}')


def validate_resources(paths=None, include_rnafm=True):
    paths = paths or resource_paths()
    info = manifest()
    for entry in info['models']:
        check_file(paths['weights'] / entry['checkpoint'], entry['sha256'], entry['bytes'])
    if include_rnafm:
        check_file(paths['rnafm'], info['rnafm_sha256'], info['rnafm_bytes'])
    return dict(status='ready', model_version=info['version'], model_count=len(info['models']),
                paths={key:str(value) for key,value in paths.items()}, device='cpu')


def install_resources(weights_archive, rnafm_source, paths=None):
    """Install known archive members only, checking bytes before exposing them."""
    paths = paths or resource_paths()
    info = manifest()
    rnafm_source = Path(rnafm_source).expanduser().resolve()
    check_file(rnafm_source, info['rnafm_sha256'], info['rnafm_bytes'])
    weights_archive = Path(weights_archive).expanduser().resolve()
    if not weights_archive.is_file():
        raise FileNotFoundError(f'Weights archive not found: {weights_archive}')
    destination = paths['weights']
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        # A valid installation is reusable; never replace a different directory.
        validate_resources(paths, include_rnafm=False)
    else:
        with tempfile.TemporaryDirectory(prefix='.dosiknit-install-', dir=destination.parent) as temporary:
            staging = Path(temporary) / 'weights'
            with zipfile.ZipFile(weights_archive) as archive:
                for entry in info['models']:
                    name = entry['checkpoint']
                    member = archive.getinfo(name)
                    if member.file_size != entry['bytes']:
                        raise ValueError(f'Wrong archived size for {name}')
                    target = staging / name
                    if not target.resolve().is_relative_to(staging.resolve()):
                        raise ValueError('Invalid model resource path.')
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with archive.open(member) as source, target.open('wb') as output:
                        shutil.copyfileobj(source, output)
                    check_file(target, entry['sha256'], entry['bytes'])
            os.replace(staging, destination)
    if paths['rnafm'].exists():
        check_file(paths['rnafm'], info['rnafm_sha256'], info['rnafm_bytes'])
    else:
        paths['rnafm'].parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=paths['rnafm'].parent, prefix='.rnafm-', delete=False) as stream:
            temporary = Path(stream.name)
        try:
            shutil.copyfile(rnafm_source, temporary)
            check_file(temporary, info['rnafm_sha256'], info['rnafm_bytes'])
            os.replace(temporary, paths['rnafm'])
        finally:
            temporary.unlink(missing_ok=True)
    return validate_resources(paths)
