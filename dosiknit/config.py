"""Resource locations independent of the working directory and experiment tree."""
import os
from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent
MAX_CANDIDATES = 64
MAX_DOSES = 101


def resource_paths(weights_dir=None, rnafm_path=None, cache_dir=None):
    default_cache = Path(os.environ.get('XDG_CACHE_HOME', str(Path.home() / '.cache'))) / 'dosiknit'
    cache = Path(cache_dir or os.environ.get('DOSIKNIT_CACHE_DIR', default_cache)).expanduser().resolve()
    weights = Path(weights_dir or os.environ.get('DOSIKNIT_WEIGHTS_DIR', cache / 'weights')).expanduser().resolve()
    rnafm = Path(rnafm_path or os.environ.get('DOSIKNIT_RNAFM', cache / 'RNA-FM_pretrained.pth')).expanduser().resolve()
    return dict(cache=cache, weights=weights, rnafm=rnafm)


def cpu_affinity():
    if hasattr(os, 'sched_getaffinity'):
        return sorted(os.sched_getaffinity(0))
    return list(range(min(20, os.cpu_count() or 1)))


def configure_runtime():
    os.environ['CUDA_VISIBLE_DEVICES'] = ''
    os.environ['OMP_NUM_THREADS'] = '4'
    os.environ['MKL_NUM_THREADS'] = '4'
    os.environ['OPENBLAS_NUM_THREADS'] = '1'
    os.environ['NUMEXPR_NUM_THREADS'] = '1'
    os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
    if hasattr(os, 'sched_setaffinity'):
        os.sched_setaffinity(0, set(cpu_affinity()[:20]))
    return cpu_affinity()
