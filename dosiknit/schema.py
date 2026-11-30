"""One explicit input contract shared by manual input, CSV and inference."""
import csv
import io
import json
import math
import hashlib
import re
from .config import PACKAGE_DIR as APP_ROOT, MAX_CANDIDATES, MAX_DOSES

CATALOG = json.loads((APP_ROOT/'data/catalog.json').read_text())
ENTRIES = {e['id']: e for e in CATALOG['entries']}
BY_COMPONENT = {(e['kind'], e['value']):e for e in CATALOG['entries']}


class InputError(ValueError):
    pass


def default_sugars(sequence):
    return [[['sugar', 'DNA' if nt=='T' else 'RNA']] for nt in sequence]


def normalize_candidate(raw, index=0):
    if not isinstance(raw,dict):raise InputError('Each candidate must be an object.')
    name=raw.get('name',raw.get('display_id',f'Candidate {index+1}'))
    if not isinstance(name,str) or not name.strip() or len(name)>100 or any(ord(c)<32 for c in name):
        raise InputError('Candidate name must contain 1–100 printable characters.')
    ident=str(raw.get('id',f'candidate-{index+1}'))
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,80}',ident):raise InputError('Invalid candidate ID.')
    revision=raw.get('revision',0)
    if type(revision)!=int or not 0<=revision<2**31:raise InputError('Invalid candidate revision.')
    result={'id':ident,'name':name.strip(),'revision':revision}
    for role in ['guide','passenger']:
        strand=raw.get(role)
        if not isinstance(strand,dict):raise InputError(f'{name}: {role} input is missing.')
        seq=strand.get('sequence','')
        if not isinstance(seq,str):raise InputError(f'{name}: {role} sequence must be text.')
        seq=re.sub(r'\s+','',seq).upper()
        if not 1<=len(seq)<=25 or set(seq)-set('ACGUT'):
            raise InputError(f'{name}: {role} must contain 1–25 A/C/G/U/T bases, entered 5′→3′. No truncation is performed.')
        raw_parts=strand.get('components',default_sugars(seq))
        if not isinstance(raw_parts,list) or len(raw_parts)!=len(seq):
            raise InputError(f'{name}: {role} chemistry length does not match its sequence.')
        components=[]
        for i,parts in enumerate(raw_parts):
            if not isinstance(parts,list) or len(parts)>6:raise InputError(f'{name}: invalid chemistry at {role} {i+1}.')
            normalized=set();occupied={}
            for part in parts:
                if not isinstance(part,(list,tuple)) or len(part)!=2 or not all(isinstance(x,str) for x in part):
                    raise InputError(f'{name}: invalid component at {role} {i+1}.')
                kind,value=part
                if (kind,value)==('terminal','5prime_phosphate'):value='5P'
                if kind=='base' and value=='T':
                    if seq[i]!='T':raise InputError(f'{name}: base annotation contradicts {role} {i+1}.')
                    normalized.add((kind,value));continue
                entry=BY_COMPONENT.get((kind,value))
                if not entry or not entry['enabled']:
                    raise InputError(f'{name}: unsupported live modification {value!r} at {role} {i+1}. It will not be replaced by RNA.')
                if seq[i] not in entry['allowed_bases']:
                    raise InputError(f'{name}: {entry["label"]} is incompatible with {seq[i]} at {role} {i+1}.')
                slot='base_modification' if kind=='source_named' else kind
                if slot in occupied and occupied[slot]!=value:raise InputError(f'{name}: conflicting {slot} at {role} {i+1}.')
                occupied[slot]=value
                if value=='PS_5prime' and i==0:raise InputError(f'{name}: a PS bond cannot precede the first nucleotide.')
                if kind=='terminal' and i!=0:raise InputError(f'{name}: 5′ phosphate must be at nucleotide 1.')
                normalized.add((kind,value))
            if not any(k=='sugar' for k,v in normalized):normalized.add(('sugar','DNA' if seq[i]=='T' else 'RNA'))
            if seq[i]=='T':normalized.add(('base','T'))
            components.append([list(x) for x in sorted(normalized)])
        result[role]={'sequence':seq,'components':components,'annotation_states':['source_annotation']*len(seq)}
    return result


def normalize_request(raw):
    if not isinstance(raw,dict):raise InputError('Expected a JSON object.')
    rows=raw.get('candidates')
    if not isinstance(rows,list) or not 1<=len(rows)<=MAX_CANDIDATES:
        raise InputError(f'Select 1–{MAX_CANDIDATES} candidates.')
    candidates=[normalize_candidate(r,i) for i,r in enumerate(rows)]
    if len({r['id'] for r in candidates})!=len(candidates):raise InputError('Candidate IDs must be unique.')
    values=raw.get('doses_nM')
    if not isinstance(values,list) or not 1<=len(values)<=MAX_DOSES:raise InputError(f'Provide 1–{MAX_DOSES} doses in nM.')
    doses=[]
    for v in values:
        if isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v) or not 1e-6<=v<=1e6:
            raise InputError('Doses must be finite numbers between 0.000001 and 1000000 nM.')
        doses.append(float(v))
    doses=sorted(set(doses))
    return {'candidates':candidates,'doses_nM':doses}


def chemistry_hash(candidate):
    value={role:candidate[role] for role in ['guide','passenger']}
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def model_record(candidate):
    out={'row_uid':candidate['id']}
    for role in ['guide','passenger']:
        strand=candidate[role]
        # Same explicit RNA/5P normalization as the corrected frozen external pipeline.
        parts=[sorted([list(x) for x in p if tuple(x)!=('sugar','RNA')]) for p in strand['components']]
        out[role]={'sequence':strand['sequence'],'components':parts,'annotation_states':['source_annotation']*len(parts)}
    return out


def warnings_for(candidate):
    result=[]
    for role in ['guide','passenger']:
        groups={}
        for i,parts in enumerate(candidate[role]['components'],1):
            for kind,value in parts:
                e=BY_COMPONENT.get((kind,value))
                if e and e['partial']:groups.setdefault(value,[]).append(i)
        for value,positions in groups.items():
            e=BY_COMPONENT[('terminal' if value=='5P' else 'backbone',value)]
            result.append({'code':value,'role':role,'positions':positions,'message':e['partial']})
    return result


CSV_FIELDS=['name','guide_sequence','passenger_sequence','guide_modifications','passenger_modifications']


def parse_modifications(text,sequence):
    parts=default_sugars(sequence);occupied=set()
    for group in str(text or '').split(';'):
        if not group.strip():continue
        if ':' not in group:raise InputError('Use modification:positions, separated by semicolons; for example 2OMe:1,3;2F:2.')
        ident,positions=group.strip().split(':',1);e=ENTRIES.get(ident.strip())
        if not e or not e['enabled']:raise InputError(f'Unsupported CSV modification: {ident.strip()}.')
        for token in positions.split(','):
            token=token.strip()
            if not re.fullmatch(r'\d+(?:-\d+)?',token):raise InputError(f'Invalid modification position: {token!r}.')
            nums=[int(x) for x in token.split('-')];start,end=nums[0],nums[-1]
            if not 1<=start<=end<=len(sequence):raise InputError('CSV modification position is outside its strand.')
            for pos in range(start,end+1):
                slot='base_modification' if e['kind']=='source_named' else e['kind']
                key=(pos,slot)
                if key in occupied:raise InputError(f'Duplicate or conflicting CSV annotations at position {pos}.')
                occupied.add(key)
                if e['kind']=='sugar':parts[pos-1]=[p for p in parts[pos-1] if p[0]!='sugar']
                parts[pos-1].append([e['kind'],e['value']])
    return parts


def import_csv(text):
    if not isinstance(text,str) or len(text)>1_000_000:raise InputError('CSV must be text under 1 MB.')
    try:
        reader=csv.DictReader(io.StringIO(text.lstrip('\ufeff')),strict=True)
        if reader.fieldnames and len(reader.fieldnames)!=len(set(reader.fieldnames)):
            raise InputError('CSV column names must be unique.')
        if not reader.fieldnames or not set(CSV_FIELDS[:3])<=set(reader.fieldnames):
            raise InputError('Required columns: name, guide_sequence, passenger_sequence. Download the template for modification columns.')
        out=[]
        for i,row in enumerate(reader):
            if i>=MAX_CANDIDATES:raise InputError(f'A CSV may contain at most {MAX_CANDIDATES} candidates.')
            if None in row or any(row.get(k) is None for k in CSV_FIELDS[:3]):raise InputError(f'CSV row {i+2}: column count mismatch.')
            r={'id':f'import-{i+1}','name':row['name']}
            for role in ['guide','passenger']:
                seq=re.sub(r'\s+','',row[role+'_sequence']).upper()
                r[role]={'sequence':seq,'components':parse_modifications(row.get(role+'_modifications',''),seq)}
            out.append(normalize_candidate(r,i))
        if not out:raise InputError('The CSV contains no candidates.')
        return out
    except csv.Error as exc:raise InputError(f'Invalid CSV: {exc}') from exc


def modifications_text(strand):
    groups={}
    for i,parts in enumerate(strand['components'],1):
        for kind,value in parts:
            if (kind,value)==('base','T'):continue
            groups.setdefault(value,[]).append(i)
    return ';'.join(k+':'+','.join(map(str,v)) for k,v in groups.items())


def safe_cell(value):
    text=str(value)
    return "'"+text if text.lstrip().startswith(('=','+','-','@')) else text


def candidates_csv(candidates):
    f=io.StringIO(newline='');w=csv.DictWriter(f,fieldnames=CSV_FIELDS);w.writeheader()
    for c in candidates:
        row={'name':safe_cell(c['name'])}
        for role in ['guide','passenger']:
            row[role+'_sequence']=c[role]['sequence'];row[role+'_modifications']=modifications_text(c[role])
        w.writerow(row)
    return f.getvalue()
