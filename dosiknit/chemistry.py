"""Lossless categorical registry for the chemical annotations we actually have.

Combination IDs are dictionary indices, never arithmetic sums of component IDs.
Each position also retains the typed components, including linkage direction.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Iterable

KINDS = {"base", "sugar", "backbone", "terminal", "conjugate", "source_named"}
STATES = {"padding": 0, "source_annotation": 1, "unknown": 2, "missing": 3,
          "explicit_unmodified": 4}
BASE_IDS = {base: i + 1 for i, base in enumerate("ACGUTN")}


def canonical_components(components) -> tuple[tuple[str, str], ...]:
    result = set()
    occupied = {}
    for entry in components:
        if not isinstance(entry, (list, tuple)) or len(entry) != 2:
            raise ValueError(f"invalid component: {entry!r}")
        kind, value = entry
        if kind not in KINDS or not isinstance(value, str) or not value.strip():
            raise ValueError(f"invalid chemical identity: {entry!r}")
        # Multiple named identities can coexist; incompatible sugars cannot.
        if kind != "source_named" and kind in occupied and occupied[kind] != value:
            raise ValueError(f"conflicting {kind} annotations")
        occupied[kind] = value
        result.add((kind, value))
    return tuple(sorted(result))


def make_record(row: dict) -> dict:
    """Select only sequences, chemistry and an identifier from release provenance."""
    result = {"row_uid": str(row["row_uid"])}
    for role in ("guide", "passenger"):
        sequence = row[role + "_sequence"]
        if not isinstance(sequence, str) or not sequence or set(sequence) - set(BASE_IDS):
            raise ValueError(f"invalid full {role} sequence")
        result[role] = {"sequence": sequence, "components": [[] for _ in sequence],
                        "annotation_states": ["source_annotation"] * len(sequence)}
    components = row["chemical_components_json"]
    if isinstance(components, str):
        components = json.loads(components)
    for role, position, kind, value in components:
        if role not in {"guide", "passenger"}:
            raise ValueError("unknown strand role")
        strand = result[role]
        if type(position) is not int or not 1 <= position <= len(strand["sequence"]):
            raise ValueError("chemical position outside the full strand")
        if kind == "backbone" and value.endswith("_3prime") and position == len(strand["sequence"]):
            raise ValueError("directed linkage after the final residue")
        if kind == "base" and value in BASE_IDS and strand["sequence"][position - 1] != value:
            raise ValueError("base component contradicts the reported sequence")
        strand["components"][position - 1].append((kind, value))
    for role in ("guide", "passenger"):
        result[role]["components"] = [canonical_components(p) for p in result[role]["components"]]
    return result


@dataclass
class ChemistryVocabulary:
    components: list[tuple[str, str]]
    combinations: list[tuple[tuple[str, str], ...]]

    def __post_init__(self):
        self.components = [tuple(p) for p in self.components]
        self.combinations = [canonical_components(c) for c in self.combinations]
        if len(set(self.components)) != len(self.components) or len(set(self.combinations)) != len(self.combinations):
            raise ValueError("duplicate vocabulary entries")
        self.component_index = {p: i + 1 for i, p in enumerate(self.components)}
        # 0 = padding, 1 = unseen COMBINATION of known components.
        self.combination_index = {c: i + 2 for i, c in enumerate(self.combinations)}
        if any(p not in self.component_index for c in self.combinations for p in c):
            raise ValueError("combination references an absent component")

    @classmethod
    def fit(cls, records: Iterable[dict]):
        combinations = {()}
        for row in records:
            for role in ("guide", "passenger"):
                combinations.update(canonical_components(p) for p in row[role]["components"])
        components = sorted({p for c in combinations for p in c})
        return cls(components, sorted(combinations))

    def to_dict(self):
        return {"schema": "dosiknit_chemistry_v2", "components": self.components,
                "combinations": self.combinations, "component_padding_id": 0,
                "combination_padding_id": 0, "unseen_combination_id": 1,
                "annotation_states": STATES,
                "empty_combination_semantics": "no recorded component, not certified unmodified RNA"}

    @classmethod
    def from_dict(cls, value):
        if value.get("schema") not in {"dosiknit_chemistry_v2", "crossrna_chemistry_v2"}:
            raise ValueError("incompatible chemistry registry")
        return cls(value["components"], value["combinations"])

    def encode_strand(self, strand: dict) -> dict:
        sequence = strand["sequence"]
        if not sequence or set(sequence) - set(BASE_IDS):
            raise ValueError("invalid sequence")
        if len(strand["components"]) != len(sequence) or len(strand["annotation_states"]) != len(sequence):
            raise ValueError("sequence/chemistry length mismatch")
        components, combinations, edges = [], [], []
        for i, raw in enumerate(strand["components"]):
            combo = canonical_components(raw)
            missing = [p for p in combo if p not in self.component_index]
            if missing:
                raise ValueError(f"unregistered component identities; extend registry explicitly: {missing}")
            ids = [self.component_index[p] for p in combo]
            components.append(ids)
            combinations.append(self.combination_index.get(combo, 1))
            for (kind, value), component_id in zip(combo, ids):
                if kind == "backbone" and value.endswith("_3prime"):
                    if i + 1 >= len(sequence):
                        raise ValueError("directed linkage after the final residue")
                    edges.append([i, i + 1, component_id])
                # PS without a direction remains a positioned component only.
        states = []
        for state, parts in zip(strand["annotation_states"], components):
            if state not in STATES or state == "padding":
                raise ValueError("invalid real-residue annotation state")
            if state == "explicit_unmodified" and parts:
                raise ValueError("explicit-unmodified state contradicts components")
            states.append(STATES[state])
        return {"base_ids": [BASE_IDS[b] for b in sequence], "combination_ids": combinations,
                "component_ids": components, "annotation_states": states, "directed_edges": edges}

    def decode_components(self, ids):
        if any(type(i) is not int or not 1 <= i <= len(self.components) for i in ids):
            raise ValueError("invalid component ID")
        return tuple(self.components[i - 1] for i in ids)


def reverse_coordinates(encoded: dict) -> dict:
    """Reverse display coordinates, preserving directed edge endpoints and identity.

    The model uses source 5'->3' coordinates directly. This utility supports
    explicit alignment/export; it never reverse-complements chemical identities.
    """
    length = len(encoded["base_ids"])
    result = {k: list(reversed(v)) for k, v in encoded.items() if k != "directed_edges"}
    result["directed_edges"] = [[length - 1 - a, length - 1 - b, c]
                                for a, b, c in encoded["directed_edges"]]
    return result
