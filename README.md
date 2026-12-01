# DosiKnit

Predict siRNA inhibition from duplex sequences, chemical modifications, and concentration.

**Use the web server: [https://www.dosiknit.com/](https://www.dosiknit.com/)**

Enter and edit chemically modified duplexes, explore concentration responses,
compare candidates, and export results directly in your browser.
No installation or registration is required.
[Tutorial](https://www.dosiknit.com/#tutorial) ·
[Interactive example](https://www.dosiknit.com/#task/f485928874be1361748be91528ebcc4e)

## Model and inference code

This repository provides the trained model, input encoding, and optional local
batch inference for reproducible research. The browser application is available
at the web server above.

| Component | Version |
| --- | --- |
| Inference package | **0.2.0** |
| Frozen prediction model | `NO_CONTEXT-task1-15-model-20261117` |
| Ensemble | 15 checkpoints: five folds × three seeds |

The package and web interface have separate version numbers. Version 0.2.0
streamlines the inference distribution; model parameters, input encoding, and
prediction averaging are unchanged from v0.1.2.

The [model architecture](dosiknit/model.py), chemical vocabularies, configuration,
and checkpoint checksums are included. Each prediction is the equally weighted
mean of the 15 models. [Release notes](CHANGELOG.md)

## Download the model files

The unchanged weights remain available as versioned release assets:

| File | Purpose |
| --- | --- |
| [DosiKnit_task1_weights.zip](https://github.com/DaXiangBio/DosiKnit/releases/download/v0.1.2/DosiKnit_task1_weights.zip) | The 15 frozen DosiKnit checkpoints, approximately 41 MB |
| [RNA-FM_pretrained.pth](https://github.com/DaXiangBio/DosiKnit/releases/download/v0.1.2/RNA-FM_pretrained.pth) | Required RNA-FM sequence encoder, approximately 1.19 GB |
| [RNA-FM_LICENSE.txt](https://github.com/DaXiangBio/DosiKnit/releases/download/v0.1.2/RNA-FM_LICENSE.txt) | Upstream RNA-FM license |

[MODEL_FILES.json](MODEL_FILES.json) records download URLs, sizes, and SHA256
checksums. A valid v0.1.2 weight installation can be reused.

## Optional local batch inference

Python 3.10 · Linux · CPU. Run these commands from the repository directory:

```bash
python3.10 -m venv .venv
source .venv/bin/activate
python -m pip install torch==2.2.2 --index-url https://download.pytorch.org/whl/cpu
python -m pip install -r requirements.txt
```

Place the two downloaded model files alongside the repository directory, then:

```bash
python predict.py setup --weights-archive ../DosiKnit_task1_weights.zip --rnafm ../RNA-FM_pretrained.pth
python predict.py check
python predict.py predict --input examples/apoc3.csv --doses 0.1 1 10 --output predictions.csv
```

Weights and cached features are stored in `~/.cache/dosiknit/`; use `--cache-dir`
to choose another location. Allow approximately 1.3 GB for the installed weights.

Concentrations are in **nM** and predictions are **inhibition (%)**.
CSV exports retain full precision. JSON output also includes seed-level results:

```bash
python predict.py predict --input examples/apoc3.json --output predictions.json
python predict.py --version
```

## Input format

Use [examples/apoc3.csv](examples/apoc3.csv) or
[examples/apoc3.json](examples/apoc3.json) as a template.

- Enter each strand in its own **5′→3′ direction**, using 1–25 A/C/G/U/T bases.
- Number modification positions from **1** within each strand. For example:
  `2OMe:1,3-5;2F:2;PS:1,2`. Quote CSV fields that contain commas.
- Supported sugars: RNA, 2OMe, 2F, DNA, LNA, UNA, HNA.
- `PS_5prime:2` denotes the bond before nucleotide 2; `5P` is restricted to position 1.

Run `python predict.py --help` for available commands. See the
[online tutorial](https://www.dosiknit.com/#tutorial) for interpretation and input coverage.

## License and contact

DosiKnit inference code and the 15 DosiKnit model checkpoints are licensed under
the [GNU Affero General Public License, version 3 only](LICENSE)
(`AGPL-3.0-only`). Third-party materials retain their own licenses; see
[third-party notices](dosiknit/data/THIRD_PARTY_NOTICES.txt).

Web server support: [shaozeyu@daxiangbio.com](mailto:shaozeyu@daxiangbio.com).
