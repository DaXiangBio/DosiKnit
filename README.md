# DosiKnit

Predict siRNA inhibition from duplex sequences, chemical modifications, and concentration.

## Web interface

Open [www.dosiknit.com](http://www.dosiknit.com/) to enter siRNA duplexes, explore dose curves, and compare candidates.

## Local installation

The Task 1 predictor uses one [DosiKnit architecture](dosiknit/model.py). It loads 15 checkpoints (five folds × three seeds) and reports their mean predicted inhibition at each concentration. The local web interface is build `20261120-v18`.

[Download the model weights and checksums for v0.1.2](https://github.com/DaXiangBio/DosiKnit/releases/tag/v0.1.2).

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

## Run the web interface locally

```bash
python predict.py serve
```

Open [localhost:8765](http://127.0.0.1:8765) in your browser. Use `--port 8767` if the default port is occupied.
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

DosiKnit inference code and the 15 DosiKnit model checkpoints are licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`).
