"""Resource setup, verification, and batch model inference."""
import argparse
import json
import os
from pathlib import Path
import sys
import tempfile
import zipfile


def parser():
    from . import __version__
    root = argparse.ArgumentParser(description='DosiKnit: dose-aware modified siRNA prediction (CPU).')
    root.add_argument('--version', action='version', version=f'DosiKnit {__version__}')
    sub = root.add_subparsers(dest='command', required=True)
    setup = sub.add_parser('setup', help='Install and verify the separately downloaded weights.')
    setup.add_argument('--weights-archive', required=True, type=Path, help='DosiKnit_task1_weights.zip')
    setup.add_argument('--rnafm', required=True, type=Path, help='Source RNA-FM_pretrained.pth file')
    setup.add_argument('--cache-dir', type=Path)
    check = sub.add_parser('check', help='Verify the installed resources without running a model.')
    predict = sub.add_parser('predict', help='Predict candidates from CSV or JSON.')
    predict.add_argument('--input', required=True, type=Path)
    predict.add_argument('--doses', nargs='+', type=float, help='Concentrations in nM (required for CSV).')
    predict.add_argument('--output', required=True, type=Path, help='Output .csv or .json; JSON includes seed/model details.')
    for cmd in [check, predict]:
        cmd.add_argument('--cache-dir', type=Path)
        cmd.add_argument('--weights-dir', type=Path)
        cmd.add_argument('--rnafm', type=Path, help='Override the installed RNA-FM weight path.')
    return root


def main(argv=None):
    cli = parser()
    args = cli.parse_args(argv)
    from .config import configure_runtime, resource_paths
    configure_runtime()
    try:
        if args.command == 'setup':
            from .resources import install_resources
            result = install_resources(args.weights_archive, args.rnafm, resource_paths(cache_dir=args.cache_dir))
        else:
            paths = resource_paths(args.weights_dir, args.rnafm, args.cache_dir)
            if args.command == 'check':
                from .resources import validate_resources
                result = validate_resources(paths)
            else:
                from .schema import import_csv, normalize_request
                if args.input.resolve() == args.output.resolve():
                    raise ValueError('Input and output must be different files.')
                if args.output.suffix.lower() not in ('.csv', '.json'):
                    raise ValueError('Output must end in .csv or .json.')
                text = args.input.read_text(encoding='utf-8-sig')
                if args.input.suffix.lower() == '.csv':
                    if args.doses is None:
                        raise ValueError('CSV input requires --doses, for example --doses 0.1 1 10.')
                    request = dict(candidates=import_csv(text), doses_nM=args.doses)
                else:
                    request = json.loads(text)
                    if not isinstance(request, dict):
                        raise ValueError('JSON input must be an object with candidates and doses_nM.')
                    if args.doses is not None:
                        request['doses_nM'] = args.doses
                request = normalize_request(request)
                from .engine import PredictionEngine
                engine = PredictionEngine(weights_dir=paths['weights'], rnafm_path=paths['rnafm'], cache_dir=paths['cache'])
                def progress(stage, percent, message):
                    print(f'[{percent:.0f}%] {message}', file=sys.stderr)
                result = engine.predict(request, progress)
                if args.output.suffix.lower() == '.csv':
                    from .export import result_csv
                    output = result_csv(result)
                else:
                    output = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + '\n'
                args.output.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=args.output.parent,
                                                 prefix='.dosiknit-', delete=False) as stream:
                    temporary = Path(stream.name)
                    stream.write(output)
                try:
                    os.replace(temporary, args.output)
                finally:
                    temporary.unlink(missing_ok=True)
                print(f'Saved {len(result["candidates"])} candidates × {len(result["doses_nM"])} doses to {args.output}')
                return 0
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except (OSError, ValueError, KeyError, ImportError, zipfile.BadZipFile) as exc:
        print(f'DosiKnit: {exc}', file=sys.stderr)
        return 2
