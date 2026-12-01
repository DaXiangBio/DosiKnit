# Release notes

## 0.2.0 — 2026-12-01

The repository now focuses on the frozen prediction model and local batch inference.
Use [www.dosiknit.com](https://www.dosiknit.com/) for the browser application.

- Removed the legacy bundled web application, its transcript/gene lookup tables,
  and the `serve` command from this distribution.
- Removed the unused duplicate archived example from the package data; runnable
  CSV/JSON examples and reference predictions remain in `examples/`.
- Added `python predict.py --version` and `MODEL_FILES.json` with download URLs,
  sizes, and checksums for the existing model files.
- Retained the same model architecture, inference engine, chemistry encoding,
  vocabularies, configuration, 15 checkpoints, and prediction averaging as v0.1.2.
  This release contains no retraining or new model weights.

Existing `setup`, `check`, and `predict` commands continue to work. Existing
weight installations remain compatible. Previous tags and releases retain the
historical source distributions.

## 0.1.2 — 2026-11-30

Updated distribution notices and grouped third-party licenses. Inference code
and checkpoint parameters were unchanged from v0.1.1.
