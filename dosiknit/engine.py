"""Frozen NO_CONTEXT inference. No training session or optimizer is constructed."""
import os
import sys
import json
import hashlib
import time
import tempfile
from pathlib import Path
from .config import PACKAGE_DIR as APP_ROOT, configure_runtime, resource_paths
configure_runtime()
import numpy as np
import torch
from rdkit import Chem
from rdkit.Chem import MACCSkeys
from ._model.crossrna.chemistry import ChemistryVocabulary
from .model import DosiKnitModel
from .schema import BY_COMPONENT, chemistry_hash, model_record, warnings_for




def sha_file(path):
    h=hashlib.sha256()
    with Path(path).open('rb') as f:
        for b in iter(lambda:f.read(4*1024**2),b''):h.update(b)
    return h.hexdigest()


def save_tensor(path,value):
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent,prefix='rnafm-cache-',suffix='.pt',delete=False) as stream:
        tmp=Path(stream.name)
    try:
        torch.save(value,tmp);tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


class PredictionEngine:
    def __init__(self,device='cpu',*,weights_dir=None,rnafm_path=None,cache_dir=None):
        self.paths=resource_paths(weights_dir,rnafm_path,cache_dir)
        from .resources import validate_resources
        validate_resources(self.paths, include_rnafm=True)
        self.runtime=self.paths['cache']
        self.runtime.mkdir(parents=True,exist_ok=True)
        torch.set_num_threads(4)
        try:torch.set_num_interop_threads(1)
        except RuntimeError:pass  # A second engine can share an already configured process.
        torch.backends.cuda.matmul.allow_tf32=False
        torch.backends.cudnn.allow_tf32=False
        torch.backends.cudnn.benchmark=False
        torch.backends.cudnn.deterministic=True
        if device!='cpu':raise RuntimeError('This deployment is CPU-only under the latest user instruction.')
        self.device=torch.device(device)
        self.manifest=json.loads((APP_ROOT/'data/model_manifest.json').read_text())
        self.version=self.manifest['version'];self.models=[];self.vocabs={};self.fm=None
        self.fingerprints={};self.encoded_cache={};self.fm_cache_hits=0;self.fm_forward_calls=0
        self.smiles=json.loads((APP_ROOT/'data/chemistry_fragments.json').read_text())['smiles']
        config=json.loads((APP_ROOT/'data/model_config.json').read_text())
        for fold in range(1,6):
            self.vocabs[fold]=ChemistryVocabulary.from_dict(json.loads((APP_ROOT/f'data/vocabulary_f{fold}.json').read_text()))
        for entry in self.manifest['models']:
            path=self.paths['weights']/entry['checkpoint']
            if sha_file(path)!=entry['sha256']:raise RuntimeError('Frozen model checksum mismatch.')
            state=torch.load(path,weights_only=True,map_location='cpu')['model_state_dict']
            model=DosiKnitModel(self.vocabs[entry['fold']],config,entry['seed'],float(state['reference_log10_dose']))
            model.load_state_dict(state,strict=True);model.eval();model.requires_grad_(False);model.to(self.device)
            self.models.append((entry,model))
        self.known_embeddings={}

    @staticmethod
    def pair_key(candidate):
        pair=[candidate[r]['sequence'].replace('T','U') for r in ['passenger','guide']]
        return hashlib.sha256(json.dumps(pair,separators=(',',':')).encode()).hexdigest()

    def rnafm(self,candidate):
        key=self.pair_key(candidate)
        if key in self.known_embeddings:
            self.fm_cache_hits+=1;return self.known_embeddings[key]
        path=self.runtime/'features/rnafm'/f'{key}.pt'
        if path.exists():
            data=torch.load(path,weights_only=True,map_location='cpu')
            if data['model_sha256']!=self.manifest['rnafm_sha256'] or data['pair_key']!=key:raise RuntimeError('RNA-FM cache metadata mismatch.')
            result=data['features'];self.fm_cache_hits+=1
        else:
            if self.fm is None:
                import fm
                path_weights=self.paths['rnafm']
                if sha_file(path_weights)!=self.manifest['rnafm_sha256']:raise RuntimeError('RNA-FM checksum mismatch.')
                self.fm,self.alphabet=fm.pretrained.rna_fm_t12(model_location=str(path_weights))
                self.fm.eval().requires_grad_(False).to(self.device)
            seq=''.join(candidate[r]['sequence'].replace('T','U') for r in ['passenger','guide'])
            _,_,tokens=self.alphabet.get_batch_converter()([(key,seq)])
            with torch.inference_mode():
                features=self.fm(tokens.to(self.device),repr_layers=[12])['representations'][12][0,:-1].float().cpu()
            n=len(candidate['passenger']['sequence']);m=len(candidate['guide']['sequence'])
            if features.shape!=(1+n+m,640) or not torch.isfinite(features).all():raise RuntimeError('Invalid RNA-FM features.')
            result={'passenger':features[1:1+n].clone(),'guide':features[1+n:1+n+m].clone()}
            self.fm_forward_calls+=1
            save_tensor(path,dict(pair_key=key,model_sha256=self.manifest['rnafm_sha256'],features=result))
        for role in ['guide','passenger']:
            if result[role].shape!=(len(candidate[role]['sequence']),640) or not torch.isfinite(result[role]).all():
                raise RuntimeError('RNA-FM cache shape mismatch.')
        self.known_embeddings[key]=result
        return result

    def fingerprint(self,name):
        if name not in self.fingerprints:
            molecule=Chem.MolFromSmiles(self.smiles[name])
            if molecule is None:raise RuntimeError(f'Invalid frozen fragment: {name}.')
            self.fingerprints[name]=np.asarray(MACCSkeys.GenMACCSKeys(molecule),dtype=np.float32)
        return self.fingerprints[name]

    def maccs(self,candidate,role):
        strand=candidate[role];result=[]
        base_names=dict(A='adenine',C='cytosine',G='guanine',U='uracil',T='thymine')
        for base,parts in zip(strand['sequence'],strand['components']):
            fragments=['Standard sugar','Standard phosphate','Standard '+base_names[base]]
            for kind,value in parts:
                if kind=='base':continue
                e=BY_COMPONENT[(kind,value)]
                if kind=='terminal':continue  # Disclosed frozen 5P atom limitation; identity is retained categorically.
                slot={'sugar':0,'backbone':1,'source_named':2}[kind]
                fragments[slot]=e['native_name']
            result.append(np.maximum.reduce([self.fingerprint(name) for name in fragments]))
        return torch.from_numpy(np.stack(result))

    def categorical(self,candidate,fold):
        rec=model_record(candidate);vocab=self.vocabs[fold];result={};unknown_positions=0;novel_combinations=0
        for role in ['guide','passenger']:
            strand=rec[role];parts=[[tuple(p) for p in pos] for pos in strand['components']]
            unknown=[any(p not in vocab.component_index for p in pos) for pos in parts]
            # Exactly the frozen external adapter: unknown identity is not converted to RNA.
            known=dict(strand,components=[[p for p in pos if p in vocab.component_index] for pos in parts],
                       annotation_states=['unknown' if flag else 'source_annotation' for flag in unknown])
            enc=vocab.encode_strand(known)
            for i,flag in enumerate(unknown):
                if flag:enc['combination_ids'][i]=1;enc['component_ids'][i].append(0)
            n=len(parts);nc=max(1,max(map(len,enc['component_ids'])))
            out={k:torch.tensor(enc[k],dtype=torch.long) for k in ['base_ids','combination_ids','annotation_states']}
            for k in ['component_ids','edge_in_ids','edge_out_ids']:out[k]=torch.zeros(n,nc,dtype=torch.long)
            for i,ids in enumerate(enc['component_ids']):out['component_ids'][i,:len(ids)]=torch.tensor(ids,dtype=torch.long)
            for a,b,i in enc['directed_edges']:out['edge_out_ids'][a,0]=i;out['edge_in_ids'][b,0]=i
            result[role]=out;unknown_positions+=sum(unknown);novel_combinations+=sum(c==1 and not flag for c,flag in zip(enc['combination_ids'],unknown))
        return result,dict(unknown_component_positions=unknown_positions,unseen_combinations_of_known_components=novel_combinations)

    def batch(self,candidates,fold,physical=None):
        physical=physical or [{role:{'rnafm':self.rnafm(c)[role],'maccs':self.maccs(c,role)} for role in ['guide','passenger']} for c in candidates]
        encoded=[self.categorical(c,fold) for c in candidates];out={}
        for role in ['guide','passenger']:
            n=max(len(c[role]['sequence']) for c in candidates);nc=max(v[0][role]['component_ids'].shape[1] for v in encoded)
            part={'mask':torch.zeros(len(candidates),n,dtype=torch.bool),'rnafm':torch.zeros(len(candidates),n,640),'maccs':torch.zeros(len(candidates),n,167)}
            for k in ['base_ids','combination_ids','annotation_states']:part[k]=torch.zeros(len(candidates),n,dtype=torch.long)
            for k in ['component_ids','edge_in_ids','edge_out_ids']:part[k]=torch.zeros(len(candidates),n,nc,dtype=torch.long)
            for i,c in enumerate(candidates):
                length=len(c[role]['sequence']);part['mask'][i,:length]=True
                for k in ['rnafm','maccs']:part[k][i,:length]=physical[i][role][k]
                for k,v in encoded[i][0][role].items():
                    if v.ndim==2:part[k][i,:length,:v.shape[1]]=v
                    else:part[k][i,:length]=v
            out[role]={k:v.to(self.device) for k,v in part.items()}
        return out,[v[1] for v in encoded]

    def predict(self,request,progress=lambda *args:None):
        started=time.monotonic();candidates=request['candidates'];doses=request['doses_nM']
        before_fm=self.fm_forward_calls;before_hits=self.fm_cache_hits
        progress('features',0,'Encoding sequences and modifications')
        physical=[]
        for i,c in enumerate(candidates):
            fm=self.rnafm(c);physical.append({r:{'rnafm':fm[r],'maccs':self.maccs(c,r)} for r in ['guide','passenger']})
            progress('features',10+20*(i+1)/len(candidates),f'Prepared {i+1}/{len(candidates)} candidates')
        logdose=torch.tensor(np.log10(doses),dtype=torch.float32,device=self.device)
        values=[];coverage={};cached_encoded=0;new_model_encodes=0
        with torch.inference_mode():
            batch_by_fold={}
            for j,(entry,model) in enumerate(self.models):
                fold=entry['fold']
                if fold not in batch_by_fold:
                    batch_by_fold[fold],coverage[fold]=self.batch(candidates,fold,physical)
                keys=[(entry['sha256'],chemistry_hash(c)) for c in candidates]
                if all(k in self.encoded_cache for k in keys):
                    z=torch.stack([self.encoded_cache[k] for k in keys]);cached_encoded+=len(keys)
                else:
                    z=model.encode(batch_by_fold[fold])['dose_joint'];new_model_encodes+=len(keys)
                    for key,row in zip(keys,z):self.encoded_cache[key]=row.detach()
                matrix=[]
                for d in logdose:
                    matrix.append(model.respond({'dose_joint':z},d.expand(len(candidates)),torch.ones(len(candidates),dtype=torch.bool,device=self.device)).cpu().numpy())
                values.append(np.stack(matrix));progress('predicting',30+65*(j+1)/len(self.models),f'Frozen model {j+1}/15')
        if len(self.encoded_cache)>4096:self.encoded_cache.clear()
        per_model=np.stack(values).astype(np.float64);means=per_model.mean(axis=0)*100
        seed_ids=sorted({entry['seed'] for entry,model in self.models})
        per_seed={str(seed):per_model[[j for j,(entry,model) in enumerate(self.models) if entry['seed']==seed]].mean(axis=0)*100 for seed in seed_ids}
        if not np.isfinite(means).all():raise RuntimeError('Non-finite model output.')
        results=[]
        for i,c in enumerate(candidates):
            warns=warnings_for(c)
            unknown=sum(coverage[f][i]['unknown_component_positions'] for f in coverage)
            if unknown:warns.append(dict(code='unknown_component',message='Some components are absent from at least one frozen vocabulary; these positions use its unknown-category encoding.'))
            novel=sum(coverage[f][i]['unseen_combinations_of_known_components'] for f in coverage)
            if novel:warns.append(dict(code='unseen_combination',message='Some combinations of known components were unseen; the frozen model uses component embeddings for them.'))
            results.append(dict(id=c['id'],name=c['name'],revision=c['revision'],input_hash=chemistry_hash(c),candidate=c,
                                predictions_pct=means[:,i].tolist(),warnings=warns,
                                seed_predictions_pct={seed:matrix[:,i].tolist() for seed,matrix in per_seed.items()},
                                model_predictions_pct=[dict(fold=entry['fold'],seed=entry['seed'],predictions_pct=(per_model[j,:,i]*100).tolist()) for j,(entry,model) in enumerate(self.models)],
                                coverage_by_fold={str(f):coverage[f][i] for f in coverage}))
        progress('complete',100,'Prediction complete')
        return dict(model_version=self.version,source='live_inference',device='cpu',physical_gpu=None,
                    doses_nM=doses,candidates=results,model_count=15,aggregation='equal mean of five folds × three seeds',
                    seed_aggregation='five-fold mean within each seed; seed variation is not a biological confidence interval',
                    seconds=time.monotonic()-started,new_rnafm_forward_calls=self.fm_forward_calls-before_fm,
                    rnafm_cache_hits=self.fm_cache_hits-before_hits,cached_candidate_encodings=cached_encoded,new_candidate_encodings=new_model_encodes,
                    training_steps=0,calibrated_confidence=False,measured_efficacy=False)
