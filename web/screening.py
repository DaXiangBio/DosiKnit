"""Human transcript matches for candidate review. Coordinates are 1-based on RefSeq mRNA."""
from functools import lru_cache
import gzip
import re
from threading import BoundedSemaphore

from pathlib import Path
APP_ROOT = Path(__file__).resolve().parent

REFERENCE = 'Human MANE Select v1.5 (GRCh38)'
METHOD = 'mane1.5-guide-seed7-both-core19-hd1-v1'
_COMPLEMENT = str.maketrans('ACGT', 'TGCA')
_SLOTS = BoundedSemaphore(2)


@lru_cache(maxsize=1)
def reference():
    records = {}
    with gzip.open(APP_ROOT/'data/mane_select_v1_5.tsv.gz', 'rt', encoding='ascii') as source:
        for line in source:
            gene, accession, cds_end, sequence = line.rstrip('\n').split('\t')
            records[gene.upper()] = (gene, accession, int(cds_end), sequence)
    return records


def reverse_complement(sequence):
    return sequence.translate(_COMPLEMENT)[::-1]


def occurrences(sequence, word, start=0):
    hit=sequence.find(word,start)
    while hit >= 0:
        yield hit
        hit=sequence.find(word,hit+1)


def near_sites(sequence, query):
    # With at most one mismatch, at least one of these disjoint halves is exact.
    cut=len(query)//2
    candidates=set()
    for offset,part in ((0,query[:cut]),(cut,query[cut:])):
        candidates.update(hit-offset for hit in occurrences(sequence,part))
    hits=[]
    for start in sorted(candidates):
        window=sequence[start:start+len(query)] if start>=0 else ''
        if len(window)!=len(query) or any(b not in 'ACGT' for b in window):
            continue
        distance=sum(a!=b for a,b in zip(query,window))
        if distance<=1:
            hits.append([start+1,distance])
    return hits


@lru_cache(maxsize=16)
def scan(guide, passenger, target):
    ref=reference()
    if target not in ref:
        raise ValueError('Target gene was not found in MANE Select v1.5. Enter the official human gene symbol.')
    seed=reverse_complement(guide[1:8])
    cores=[(role,reverse_complement(seq[1:20])) for role,seq in [('guide',guide),('passenger',passenger)] if len(seq)>=20]
    rows=[]
    seed_genes=near_genes=seed_sites=utr_records=0
    for key,(symbol,accession,cds_end,sequence) in ref.items():
        if key==target:
            continue
        sites=[]
        if 0 <= cds_end < len(sequence):
            utr_records+=1
            sites=list(occurrences(sequence,seed,cds_end))
        near=[(role,start,dist) for role,query in cores for start,dist in near_sites(sequence,query)]
        if not near and not sites:
            continue
        rows.append({'gene':symbol,'transcript':accession,'near':near,'seed_sites':len(sites),
                     'first_seed':sites[0]+1 if sites else None})
        seed_genes+=bool(sites)
        near_genes+=bool(near)
        seed_sites+=len(sites)
    rows.sort(key=lambda row:(not bool(row['near']),min((x[2] for x in row['near']),default=2),row['gene']))
    return {'method':METHOD,'reference':REFERENCE,'target':ref[target][0],'searched':len(ref)-1,
            'utr_records':utr_records,'seed_genes':seed_genes,'seed_sites':seed_sites,'near_genes':near_genes,
            'core_strands':[role for role,_ in cores],'rows':rows}


def screen_request(body):
    if not isinstance(body,dict):
        raise ValueError('Enter both strands and an intended human target gene.')
    sequences=[]
    for role,minimum in [('guide',8),('passenger',1)]:
        seq=body.get(role)
        if not isinstance(seq,str) or not minimum<=len(seq)<=25 or not re.fullmatch('[ACGUT]+',seq.upper()):
            raise ValueError(f'Enter {minimum}–25 A/C/G/U/T bases for the {role} strand.')
        sequences.append(seq.upper().replace('U','T'))
    target=body.get('target')
    if not isinstance(target,str) or not re.fullmatch(r'[a-zA-Z0-9_.-]{1,64}',target.strip()):
        raise ValueError('Enter the official human target gene symbol to exclude.')
    if not _SLOTS.acquire(blocking=False):
        raise RuntimeError('Two screens are running. Try again when one finishes.')
    try:
        return scan(*sequences,target.strip().upper())
    finally:
        _SLOTS.release()
