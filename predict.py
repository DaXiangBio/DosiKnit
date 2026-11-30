#!/usr/bin/env python3
"""Run `python predict.py --help` for setup, predict, check and serve."""
import sys
sys.dont_write_bytecode = True
from dosiknit.cli import main

if __name__ == '__main__':
    raise SystemExit(main())
