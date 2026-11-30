"""Frozen DosiKnit architecture for dose-dependent siRNA inhibition."""
import torch
from torch import nn


class _ModificationEmbedding(nn.Module):
    """Encode residue annotations and the incoming and outgoing linkages."""

    def __init__(self, vocabulary, width):
        super().__init__()
        self.component = nn.Embedding(len(vocabulary.components) + 1, width, padding_idx=0)
        self.combination = nn.Embedding(len(vocabulary.combinations) + 2, width, padding_idx=0)
        self.state = nn.Embedding(5, width, padding_idx=0)
        self.edge_in = nn.Linear(width, width, bias=False)
        self.edge_out = nn.Linear(width, width, bias=False)

    def forward(self, strand):
        hidden = self.state(strand['annotation_states'])
        ids = strand['combination_ids']
        # Unseen combinations (ID 1) are represented by their known components.
        hidden = hidden + self.combination(ids) * (ids != 1).unsqueeze(-1)
        hidden = hidden + self.component(strand['component_ids']).sum(dim=-2)
        hidden = hidden + self.edge_in(self.component(strand['edge_in_ids']).sum(dim=-2))
        hidden = hidden + self.edge_out(self.component(strand['edge_out_ids']).sum(dim=-2))
        return hidden * strand['mask'].unsqueeze(-1)


class _DuplexEncoder(nn.Module):
    """Encode both strands with shared weights, then apply attention between them."""

    def __init__(self, vocabulary, dropout):
        super().__init__()
        width = 128
        self.fm_projection = nn.Sequential(nn.LayerNorm(640), nn.Linear(640, width), nn.LayerNorm(width))
        self.base = nn.Embedding(7, width, padding_idx=0)
        self.role = nn.Embedding(2, width)
        self.position_5prime = nn.Embedding(512, width)
        self.position_3prime = nn.Embedding(512, width)
        self.chemistry = _ModificationEmbedding(vocabulary, width)
        self.extra = nn.ModuleDict({'maccs': nn.Sequential(nn.Identity(), nn.Linear(167, width), nn.LayerNorm(width))})
        self.extra_scale = nn.ParameterDict({'maccs': nn.Parameter(torch.tensor(0.1))})
        layer = nn.TransformerEncoderLayer(width, 4, 2 * width, dropout, activation='gelu',
                                           batch_first=True, norm_first=True)
        self.strand_adapter = nn.TransformerEncoder(layer, 1, enable_nested_tensor=False)
        self.guide_cross = nn.MultiheadAttention(width, 4, dropout, batch_first=True)
        self.passenger_cross = nn.MultiheadAttention(width, 4, dropout, batch_first=True)
        self.guide_gate = nn.Linear(2 * width, width)
        self.passenger_gate = nn.Linear(2 * width, width)
        self.guide_norm = nn.LayerNorm(width)
        self.passenger_norm = nn.LayerNorm(width)
        self.pool_score = nn.Linear(width, 1)

        # The original checkpoints store these five unused tensors. Registering them
        # preserves strict loading of every key while RNA-FM supplies the sequence features.
        self.sequence = nn.Sequential(nn.LayerNorm(256), nn.Linear(256, width))
        self.fm_scale = nn.Parameter(torch.zeros(()))

    def _encode_strand(self, strand, role):
        mask = strand['mask']
        lengths = mask.sum(dim=1)
        positions = torch.arange(mask.shape[1], device=mask.device).expand_as(mask)
        if (torch.any(lengths == 0) or torch.any(lengths > self.position_5prime.num_embeddings)
                or not torch.equal(mask, positions < lengths[:, None])):
            raise ValueError('invalid full-strand mask')
        if 'rnafm' not in strand:
            raise ValueError('RNA-FM tensor missing from batch')
        from_5prime = positions.masked_fill(~mask, 0)
        from_3prime = (lengths[:, None] - 1 - positions).masked_fill(~mask, 0)
        hidden = self.fm_projection(strand['rnafm']) + self.base(strand['base_ids'])
        hidden = hidden + self.position_5prime(from_5prime) + self.position_3prime(from_3prime)
        hidden = hidden + self.role.weight[role]
        hidden = hidden + self.chemistry(strand)
        hidden = hidden + self.extra_scale['maccs'] * self.extra['maccs'](strand['maccs'])
        valid = mask.unsqueeze(-1)
        return self.strand_adapter(hidden * valid, src_key_padding_mask=~mask) * valid

    def _pool(self, hidden, mask):
        scores = self.pool_score(hidden).squeeze(-1).masked_fill(~mask, -torch.inf)
        return (scores.softmax(dim=-1).unsqueeze(-1) * hidden).sum(dim=1)

    def forward(self, batch):
        guide = self._encode_strand(batch['guide'], 0)
        passenger = self._encode_strand(batch['passenger'], 1)
        guide_mask = batch['guide']['mask']
        passenger_mask = batch['passenger']['mask']
        guide_context, _ = self.guide_cross(guide, passenger, passenger,
                                            key_padding_mask=~passenger_mask, need_weights=False)
        passenger_context, _ = self.passenger_cross(passenger, guide, guide,
                                                    key_padding_mask=~guide_mask, need_weights=False)
        guide_gate = torch.sigmoid(self.guide_gate(torch.cat([guide, guide_context], dim=-1)))
        passenger_gate = torch.sigmoid(self.passenger_gate(torch.cat([passenger, passenger_context], dim=-1)))
        guide = self._pool(self.guide_norm(guide + guide_gate * guide_context), guide_mask)
        passenger = self._pool(self.passenger_norm(passenger + passenger_gate * passenger_context), passenger_mask)
        return torch.cat([guide, passenger, guide - passenger, guide * passenger], dim=-1)


class DosiKnitModel(nn.Module):
    """A single duplex encoder and dose head, shared in structure by every checkpoint."""

    def __init__(self, vocabulary, config, seed, reference_log10_dose):
        super().__init__()
        self.register_buffer('reference_log10_dose', torch.tensor(float(reference_log10_dose)))
        self.backbone = _DuplexEncoder(vocabulary, config['dropout'])
        with torch.random.fork_rng(devices=[]):
            torch.random.default_generator.manual_seed(seed + 93000000)
            self.concat = nn.Sequential(nn.LayerNorm(514), nn.Linear(514, 160), nn.GELU(),
                                        nn.Dropout(0.1), nn.Linear(160, 1))

    def encode(self, batch):
        return {'dose_joint': self.backbone(batch)}

    def respond(self, encoded, dose, available):
        available = available.bool()
        log_dose = torch.where(available, dose, self.reference_log10_dose)
        centered_dose = (log_dose - self.reference_log10_dose)[:, None]
        inputs = torch.cat([encoded['dose_joint'], centered_dose, available.to(dose.dtype)[:, None]], dim=-1)
        return self.concat(inputs).squeeze(-1).sigmoid()

    def forward(self, batch, dose, available):
        return self.respond(self.encode(batch), dose, available)
