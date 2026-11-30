"""Frozen ENsiRNA ablation model; full-model path matches experiment 31."""
from __future__ import annotations

import torch
from torch import nn

from .crossrna.feature_ablation import FeatureCrossRNAv2


class FactorialCrossRNA(FeatureCrossRNAv2):
    def __init__(self, vocabulary, config):
        super().__init__(vocabulary, experiment="chem_maccs", hidden_dim=128,
                         dropout=config["dropout"])
        self.variant = config["model"]
        self.sequence_source = config.get("sequence_source", "crossdna")
        self.use_rnafm = bool(config.get("uses_rnafm", False))
        self.use_delta = bool(config.get("explicit_delta", False))
        self.use_r3 = bool(config.get("use_r3", True))
        self.use_r4 = False
        self.r3_rank = int(config.get("r3_rank") or 32)
        self.delta_rank = int(config.get("delta_rank") or self.r3_rank)
        with torch.random.fork_rng(devices=[]):
            if self.use_rnafm:
                self.fm_projection = nn.Sequential(
                    nn.LayerNorm(640), nn.Linear(640, 128), nn.LayerNorm(128))
                # The CrossDNA arm is the controlled baseline; FM starts as a
                # zero residual so optimization cannot be blamed on a sudden
                # representation change.
                self.fm_scale = nn.Parameter(torch.tensor(0.0))
            if self.use_r3:
                self.r3_query = nn.Sequential(
                    nn.LayerNorm(128), nn.Linear(128, self.r3_rank), nn.GELU())
                self.r3_maccs = nn.Sequential(
                    nn.LayerNorm(167), nn.Linear(167, self.r3_rank), nn.GELU())
                self.r3_typed = nn.Sequential(
                    nn.LayerNorm(128), nn.Linear(128, self.r3_rank), nn.GELU())
                self.r3_out = nn.Linear(self.r3_rank, 128)
                self.r3_scale = nn.Parameter(torch.tensor(0.0))
            if self.use_delta:
                self.delta_query = nn.Sequential(
                    nn.LayerNorm(128), nn.Linear(128, self.delta_rank), nn.GELU())
                self.delta_maccs = nn.Sequential(
                    nn.LayerNorm(167), nn.Linear(167, self.delta_rank), nn.GELU())
                self.delta_typed = nn.Sequential(
                    nn.LayerNorm(128), nn.Linear(128, self.delta_rank), nn.GELU())
                self.delta_out = nn.Linear(self.delta_rank, 128)
                self.delta_scale = nn.Parameter(torch.tensor(0.0))

    def chemistry_features(self, strand):
        original = self.chemistry(strand)
        return self.structure(strand, original) if hasattr(self, 'structure') else original

    def _base_strand(self, strand, role, *, pure_sequence):
        mask = strand["mask"]
        lengths = mask.sum(1)
        positions = torch.arange(mask.shape[1], device=mask.device).expand_as(mask)
        if (not torch.all(lengths > 0) or torch.any(lengths > self.max_length)
                or not torch.equal(mask, positions < lengths[:, None])):
            raise ValueError("invalid full-strand mask")
        p5 = positions.masked_fill(~mask, 0)
        p3 = (lengths[:, None] - 1 - positions).masked_fill(~mask, 0)

        if self.use_rnafm and "rnafm" not in strand:
            raise ValueError("RNA-FM tensor missing from batch")
        if self.sequence_source == "rnafm":
            # RNA-FM is the primary sequence source in the CrossDNA ablation.
            # A zero-gated residual here would remove both sequence encoders
            # at initialization and make this control artificially weak.
            hidden = self.fm_projection(strand["rnafm"])
        else:
            hidden = self.sequence(strand["sequence_features"])
            if self.use_rnafm:
                hidden = hidden + torch.tanh(self.fm_scale) * self.fm_projection(strand["rnafm"])

        hidden = hidden + self.base(strand["base_ids"])
        hidden = hidden + self.position_5prime(p5) + self.position_3prime(p3)
        hidden = hidden + self.role.weight[role]
        if not pure_sequence and self.use_chemistry:
            hidden = hidden + self.chemistry_features(strand)
            for name, projection in self.extra.items():
                hidden = hidden + self.extra_scale[name] * projection(strand[name])
        hidden = hidden * mask.unsqueeze(-1)
        return self.strand_adapter(hidden, src_key_padding_mask=~mask) * mask.unsqueeze(-1)

    def _stacked_strand(self, strand, role):
        base_hidden = self._base_strand(strand, role, pure_sequence=False)
        hidden = base_hidden
        if self.use_r3 or self.use_delta:
            typed = self.chemistry_features(strand)
            active = (strand["combination_ids"] != 2) & strand["mask"]
        if self.use_r3:
            query = self.r3_query(base_hidden)
            chem = self.r3_maccs(strand["maccs"]) + self.r3_typed(typed)
            interaction = self.r3_out(torch.tanh(query) * torch.tanh(chem))
            hidden = hidden + torch.tanh(self.r3_scale) * interaction * active.unsqueeze(-1)

        if self.use_delta:
            # The delta query is sequence-only (but can include RNA-FM), so
            # this cell tests an additive chemistry effect rather than merely
            # duplicating the chemistry already injected into R3's base arm.
            sequence_hidden = self._base_strand(strand, role, pure_sequence=True)
            delta_query = self.delta_query(sequence_hidden)
            delta_chem = self.delta_maccs(strand["maccs"]) + self.delta_typed(typed)
            delta_interaction = self.delta_out(
                torch.tanh(delta_query) * torch.tanh(delta_chem))
            hidden = hidden + torch.tanh(self.delta_scale) * delta_interaction * active.unsqueeze(-1)
        return hidden * strand["mask"].unsqueeze(-1)

    def _duplex_forward(self, guide, passenger, batch):
        gm, pm = batch["guide"]["mask"], batch["passenger"]["mask"]
        gc, _ = self.guide_cross(guide, passenger, passenger,
                                 key_padding_mask=~pm, need_weights=False)
        pc, _ = self.passenger_cross(passenger, guide, guide,
                                     key_padding_mask=~gm, need_weights=False)
        guide = self.guide_norm(
            guide + torch.sigmoid(self.guide_gate(torch.cat([guide, gc], -1))) * gc)
        passenger = self.passenger_norm(
            passenger + torch.sigmoid(self.passenger_gate(torch.cat([passenger, pc], -1))) * pc)
        gp, pp = self._pool(guide, gm), self._pool(passenger, pm)
        joint = torch.cat([gp, pp, gp - pp, gp * pp], -1)
        return {"prediction": self.head(joint).squeeze(-1).sigmoid(),
                "guide_pool": gp, "passenger_pool": pp}

    def forward(self, batch):
        guide = self._stacked_strand(batch["guide"], 0)
        passenger = self._stacked_strand(batch["passenger"], 1)
        return self._duplex_forward(guide, passenger, batch)
