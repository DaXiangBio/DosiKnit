# DosiKnit

Predict siRNA inhibition from duplex sequences, chemical modifications, and concentration.

This release provides the frozen Task 1 inference ensemble (three seeds × five folds) and its local web interface (build `20261120-v18`).

[Download the model weights and checksums for v0.1.0](https://github.com/DaXiangBio/DosiKnit/releases/tag/v0.1.0).

## Installation

Python 3.10 · Linux · CPU

Run from the `DosiKnit` directory:

```bash
python3.10 -m venv .venv
source .venv/bin/activate
python -m pip install torch==2.2.2 --index-url https://download.pytorch.org/whl/cpu
python -m pip install -r requirements.txt
```

Place `DosiKnit_task1_weights.zip` and `RNA-FM_pretrained.pth` alongside the
`DosiKnit` directory, then install the weights:

```bash
python predict.py setup --weights-archive ../DosiKnit_task1_weights.zip --rnafm ../RNA-FM_pretrained.pth
python predict.py check
```

Weights and cached features are stored in `~/.cache/dosiknit/`. Allow approximately
1.3 GB for the weights. Use `--cache-dir` to choose another location.

## Prediction

```bash
python predict.py predict --input examples/apoc3.csv --doses 0.1 1 10 --output predictions.csv
```

Concentrations are in **nM**; output values are predicted **inhibition (%)**.
CSV exports retain full precision.

For JSON input and output:

```bash
python predict.py predict --input examples/apoc3.json --output predictions.json
```

## Web interface

```bash
python predict.py serve
```

Open [localhost:8765](http://127.0.0.1:8765) to edit duplexes, explore dose curves,
and compare candidates. Use `--port 8767` if the default port is occupied.
For a remote server, forward the selected port over SSH.

## Your own sequences

Use [apoc3.csv](examples/apoc3.csv) as a template.

- Enter each strand in its own **5′→3′ direction**, using 1–25 A/C/G/U/T bases.
- Number modification positions from **1** within each strand. For example:
  `2OMe:1,3-5;2F:2;PS:1,2`. Quote CSV fields that contain commas.
- Supported sugars: RNA, 2OMe, 2F, DNA, LNA, UNA, HNA.
- `PS_5prime:2` denotes the bond before nucleotide 2; `5P` is restricted to position 1.

Run `python predict.py --help` for available commands.

## License

The DosiKnit inference code and the 15 DosiKnit model checkpoints in this release are licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`). Copyright © 2026 DosiKnit contributors.

Earlier distributions retain their [MIT](dosiknit/data/licenses/DosiKnit-prior-MIT.txt) and [Apache-2.0](dosiknit/data/licenses/Apache-2.0.txt) notices. RNA-FM retains its upstream MIT license. The [third-party notices](dosiknit/data/THIRD_PARTY_NOTICES.txt) document the terms for the other components and reference materials.
