"""Combination-aware full-duplex head on frozen CrossDNA A+B features."""
from __future__ import annotations

import torch
from torch import nn

VARIANTS = ("antisense_only", "duplex", "duplex_crossattn", "duplex_chem", "duplex_chem_crossattn")


class CombinationEmbedding(nn.Module):
    def __init__(self, vocabulary, hidden_dim, mode="hybrid"):
        super().__init__()
        if mode not in {"hybrid", "combination", "components"}:
            raise ValueError("invalid chemistry embedding mode")
        self.mode = mode
        self.component = nn.Embedding(len(vocabulary.components) + 1, hidden_dim, padding_idx=0)
        self.combination = nn.Embedding(len(vocabulary.combinations) + 2, hidden_dim, padding_idx=0)
        self.state = nn.Embedding(5, hidden_dim, padding_idx=0)
        self.edge_in = nn.Linear(hidden_dim, hidden_dim, bias=False)
        self.edge_out = nn.Linear(hidden_dim, hidden_dim, bias=False)

    def forward(self, strand):
        hidden = self.state(strand["annotation_states"])
        if self.mode in {"hybrid", "combination"}:
            combo = self.combination(strand["combination_ids"])
            # Never rely on an untrained catch-all combination vector.
            if self.mode == "combination" and torch.any(strand["combination_ids"] == 1):
                raise ValueError("unseen combination: use hybrid/components or extend registry")
            hidden = hidden + combo * (strand["combination_ids"] != 1).unsqueeze(-1)
        if self.mode in {"hybrid", "components"}:
            hidden = hidden + self.component(strand["component_ids"]).sum(dim=-2)
        hidden = hidden + self.edge_in(self.component(strand["edge_in_ids"]).sum(dim=-2))
        hidden = hidden + self.edge_out(self.component(strand["edge_out_ids"]).sum(dim=-2))
        return hidden * strand["mask"].unsqueeze(-1)


class CrossRNAv2(nn.Module):
    def __init__(self, vocabulary, *, variant="duplex_chem_crossattn", feature_dim=256,
                 hidden_dim=128, max_length=512, dropout=0.1, chemistry_mode="hybrid"):
        super().__init__()
        if variant not in VARIANTS:
            raise ValueError(f"invalid variant: {variant}")
        self.variant = variant
        self.use_passenger = variant != "antisense_only"
        self.use_chemistry = "chem" in variant
        self.use_cross_attention = "crossattn" in variant
        self.max_length = max_length
        self.sequence = nn.Sequential(nn.LayerNorm(feature_dim), nn.Linear(feature_dim, hidden_dim))
        self.base = nn.Embedding(7, hidden_dim, padding_idx=0)  # U and T remain distinct here.
        self.role = nn.Embedding(2, hidden_dim)
        self.position_5prime = nn.Embedding(max_length, hidden_dim)
        self.position_3prime = nn.Embedding(max_length, hidden_dim)
        self.chemistry = CombinationEmbedding(vocabulary, hidden_dim, chemistry_mode)
        layer = nn.TransformerEncoderLayer(hidden_dim, 4, hidden_dim * 2, dropout,
                                           batch_first=True, norm_first=True, activation="gelu")
        self.strand_adapter = nn.TransformerEncoder(layer, 1, enable_nested_tensor=False)
        if self.use_cross_attention:
            self.guide_cross = nn.MultiheadAttention(hidden_dim, 4, dropout, batch_first=True)
            self.passenger_cross = nn.MultiheadAttention(hidden_dim, 4, dropout, batch_first=True)
            self.guide_gate = nn.Linear(2 * hidden_dim, hidden_dim)
            self.passenger_gate = nn.Linear(2 * hidden_dim, hidden_dim)
            self.guide_norm = nn.LayerNorm(hidden_dim)
            self.passenger_norm = nn.LayerNorm(hidden_dim)
        self.pool_score = nn.Linear(hidden_dim, 1)
        self.head = nn.Sequential(nn.LayerNorm(4 * hidden_dim), nn.Linear(4 * hidden_dim, hidden_dim),
                                  nn.GELU(), nn.Dropout(dropout), nn.Linear(hidden_dim, 1))

    def _strand(self, strand, role):
        mask = strand["mask"]
        lengths = mask.sum(dim=1)
        if not torch.all(lengths > 0) or torch.any(lengths > self.max_length):
            raise ValueError("invalid strand length")
        positions = torch.arange(mask.shape[1], device=mask.device).expand_as(mask)
        if not torch.equal(mask, positions < lengths[:, None]):
            raise ValueError("expected contiguous full strand followed by right padding")
        p5 = positions.masked_fill(~mask, 0)
        p3 = (lengths[:, None] - 1 - positions).masked_fill(~mask, 0)
        hidden = self.sequence(strand["sequence_features"]) + self.base(strand["base_ids"])
        hidden = hidden + self.position_5prime(p5) + self.position_3prime(p3) + self.role.weight[role]
        if self.use_chemistry:
            hidden = hidden + self.chemistry(strand)
        hidden = hidden * mask.unsqueeze(-1)
        hidden = self.strand_adapter(hidden, src_key_padding_mask=~mask)
        return hidden * mask.unsqueeze(-1)

    def _pool(self, hidden, mask):
        scores = self.pool_score(hidden).squeeze(-1).masked_fill(~mask, -torch.inf)
        return (scores.softmax(dim=-1).unsqueeze(-1) * hidden).sum(dim=1)

    def forward(self, batch):
        guide = self._strand(batch["guide"], 0)
        if self.use_passenger:
            passenger = self._strand(batch["passenger"], 1)
            if self.use_cross_attention:
                # Rectangular attention in each reported 5'->3' coordinate system.
                # No forced perfect pairing, invented passenger, or core trimming.
                gc, _ = self.guide_cross(guide, passenger, passenger,
                                         key_padding_mask=~batch["passenger"]["mask"], need_weights=False)
                pc, _ = self.passenger_cross(passenger, guide, guide,
                                             key_padding_mask=~batch["guide"]["mask"], need_weights=False)
                guide = self.guide_norm(guide + torch.sigmoid(self.guide_gate(torch.cat([guide, gc], -1))) * gc)
                passenger = self.passenger_norm(passenger + torch.sigmoid(self.passenger_gate(torch.cat([passenger, pc], -1))) * pc)
            passenger_pool = self._pool(passenger, batch["passenger"]["mask"])
        else:
            passenger_pool = torch.zeros_like(guide[:, 0])
        guide_pool = self._pool(guide, batch["guide"]["mask"])
        joint = torch.cat([guide_pool, passenger_pool, guide_pool - passenger_pool,
                           guide_pool * passenger_pool], dim=-1)
        return {"prediction": self.head(joint).squeeze(-1).sigmoid(),
                "guide_pool": guide_pool, "passenger_pool": passenger_pool}
