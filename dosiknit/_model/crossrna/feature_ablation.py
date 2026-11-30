"""Feature additions to the validated full-duplex CrossRNA v2 head."""
from __future__ import annotations

import torch
from torch import nn

from .model import CrossRNAv2


FEATURE_DIMS = {"physchem": 10, "maccs": 167, "morgan": 1536, "unimol": 1536}
EXPERIMENTS = {
    "sequence_duplex": {"chemistry": False, "features": []},
    "chem": {"chemistry": True, "features": []},
    "chem_physchem": {"chemistry": True, "features": ["physchem"]},
    "chem_maccs": {"chemistry": True, "features": ["maccs"]},
    "chem_morgan": {"chemistry": True, "features": ["morgan"]},
    "chem_unimol": {"chemistry": True, "features": ["unimol"]},
    "chem_cofold_pairs": {"chemistry": True, "features": ["cofold_pairs"]},
    "chem_cofold_energy": {"chemistry": True, "features": ["cofold_energy"]},
    "chem_all": {"chemistry": True, "features": [
        "physchem", "maccs", "morgan", "unimol", "cofold_pairs", "cofold_energy"]},
}


class FeatureCrossRNAv2(CrossRNAv2):
    def __init__(self, vocabulary, experiment="chem", hidden_dim=128, dropout=0.1):
        spec = EXPERIMENTS[experiment]
        # Initialize the entire shared head first, ensuring identical shared
        # initial weights at the same seed across all feature additions.
        super().__init__(vocabulary, variant="duplex_chem_crossattn" if spec["chemistry"]
                         else "duplex_crossattn", hidden_dim=hidden_dim, dropout=dropout)
        self.experiment = experiment
        self.feature_names = tuple(spec["features"])
        self.extra = nn.ModuleDict({name: nn.Sequential(
            nn.LayerNorm(FEATURE_DIMS[name]) if name == "unimol" else nn.Identity(),
            nn.Linear(FEATURE_DIMS[name], hidden_dim), nn.LayerNorm(hidden_dim),
        ) for name in self.feature_names if name in FEATURE_DIMS})
        self.extra_scale = nn.ParameterDict({name: nn.Parameter(torch.tensor(0.1)) for name in self.extra})
        if "cofold_pairs" in self.feature_names:
            self.pair_strength = nn.Parameter(torch.tensor(0.0))
        if "cofold_energy" in self.feature_names:
            self.energy_projection = nn.Linear(1, 4 * hidden_dim)
            self.energy_scale = nn.Parameter(torch.tensor(0.1))

    def _strand(self, strand, role):
        mask = strand["mask"]
        lengths = mask.sum(1)
        positions = torch.arange(mask.shape[1], device=mask.device).expand_as(mask)
        if (not torch.all(lengths > 0) or torch.any(lengths > self.max_length)
                or not torch.equal(mask, positions < lengths[:, None])):
            raise ValueError("invalid full-strand mask")
        p5 = positions.masked_fill(~mask, 0)
        p3 = (lengths[:, None] - 1 - positions).masked_fill(~mask, 0)
        hidden = self.sequence(strand["sequence_features"]) + self.base(strand["base_ids"])
        hidden = hidden + self.position_5prime(p5) + self.position_3prime(p3) + self.role.weight[role]
        if self.use_chemistry:
            hidden = hidden + self.chemistry(strand)
        for name, projection in self.extra.items():
            hidden = hidden + self.extra_scale[name] * projection(strand[name])
        hidden = hidden * mask.unsqueeze(-1)
        return self.strand_adapter(hidden, src_key_padding_mask=~mask) * mask.unsqueeze(-1)

    def forward(self, batch):
        if "cofold_pairs" not in self.feature_names and "cofold_energy" not in self.feature_names:
            return super().forward(batch)
        guide = self._strand(batch["guide"], 0)
        passenger = self._strand(batch["passenger"], 1)
        gm, pm = batch["guide"]["mask"], batch["passenger"]["mask"]
        if "cofold_pairs" in self.feature_names:
            # Add a soft prior; unpaired positions remain accessible. Padding
            # is excluded using the same float attention mask to avoid dtype warnings.
            prior = torch.nn.functional.softplus(self.pair_strength) * batch["cofold_pairs"]
            g_bias = prior.masked_fill(~pm[:, None, :], -torch.inf).repeat_interleave(4, 0)
            p_bias = prior.transpose(1, 2).masked_fill(~gm[:, None, :], -torch.inf).repeat_interleave(4, 0)
            gc, _ = self.guide_cross(guide, passenger, passenger, attn_mask=g_bias, need_weights=False)
            pc, _ = self.passenger_cross(passenger, guide, guide, attn_mask=p_bias, need_weights=False)
        else:
            gc, _ = self.guide_cross(guide, passenger, passenger, key_padding_mask=~pm, need_weights=False)
            pc, _ = self.passenger_cross(passenger, guide, guide, key_padding_mask=~gm, need_weights=False)
        guide = self.guide_norm(guide + torch.sigmoid(self.guide_gate(torch.cat([guide, gc], -1))) * gc)
        passenger = self.passenger_norm(passenger + torch.sigmoid(self.passenger_gate(torch.cat([passenger, pc], -1))) * pc)
        gp, pp = self._pool(guide, gm), self._pool(passenger, pm)
        joint = torch.cat([gp, pp, gp - pp, gp * pp], -1)
        if "cofold_energy" in self.feature_names:
            joint = joint + self.energy_scale * self.energy_projection(batch["cofold_energy"])
        return {"prediction": self.head(joint).squeeze(-1).sigmoid(), "guide_pool": gp, "passenger_pool": pp}
