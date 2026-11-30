"""The frozen DosiKnit architecture used by the Task1 prediction ensemble."""
from ._model.model93 import Decoder


class DosiKnitModel(Decoder):
    def __init__(self, vocabulary, config, seed, reference_log10_dose):
        super().__init__(vocabulary, config, 'A1', seed, reference_log10_dose)
