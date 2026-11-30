"""Same ModR3 backbone; independently initialized conditional interventions."""
import math
import torch
from torch import nn
from .factorial_model import FactorialCrossRNA

class Model49(nn.Module):
    def __init__(self,vocabulary,config,arm,seed,reference_log10_dose=0.):
        super().__init__();self.arm=arm
        self.backbone=FactorialCrossRNA(vocabulary,config)
        with torch.no_grad():self.backbone.chemistry.state.weight[2].zero_()
        self.register_buffer('reference_log10_dose',torch.tensor(float(reference_log10_dose)))
        # Extra parameters must not advance the common backbone/dropout RNG.
        with torch.random.fork_rng(devices=[]):
            torch.manual_seed(seed+49000000)
            if arm=='B':
                self.dose_head=nn.Sequential(nn.Linear(2,16),nn.GELU(),nn.Linear(16,1))
                nn.init.zeros_(self.dose_head[-1].weight);nn.init.zeros_(self.dose_head[-1].bias)
            if arm in ('C','D','E'):
                self.hill_raw=nn.Parameter(torch.tensor(math.log((1-.05)/(4-1))))
                if arm!='C':
                    self.sensitivity=nn.Sequential(nn.LayerNorm(512),nn.Linear(512,32),nn.GELU(),nn.Linear(32,1))
                    nn.init.zeros_(self.sensitivity[-1].weight);nn.init.zeros_(self.sensitivity[-1].bias)
            if arm in ('H','I'):
                self.ref_delta=nn.Linear(128,16,bias=False)
                self.ref_context=nn.Linear(258,16)
                self.ref_attention=nn.Linear(258,1)
                self.ref_out=nn.Linear(16,1,bias=False)
                self.ref_scale=nn.Parameter(torch.tensor(0.))

    @staticmethod
    def joint(o):
        g,p=o['guide_pool'],o['passenger_pool'];return torch.cat([g,p,g-p,g*p],-1)

    def forward(self,batch,log10_dose=None,dose_available=None):
        o=self.backbone(batch);base=o['prediction']
        if self.arm not in ('B','C','D','E'):return o
        available=dose_available.to(dtype=torch.bool,device=base.device)
        c=torch.where(available,log10_dose.to(base.device),self.reference_log10_dose)
        diff=c-self.reference_log10_dose
        if self.arm=='B':
            correction=self.dose_head(torch.stack([diff,available.to(base.dtype)],-1)).squeeze(-1)
        else:
            raw=self.hill_raw.expand_as(base)
            if self.arm in ('D','E'):
                features=self.joint(o)
                if self.arm=='D':
                    # Use a separate extra-forward RNG scope; preserve the next
                    # point-forward dropout RNG shared with the other arms.
                    with torch.random.fork_rng(devices=[base.device.index or 0] if base.is_cuda else []):
                        g=self.backbone._base_strand(batch['guide'],0,pure_sequence=True)
                        p=self.backbone._base_strand(batch['passenger'],1,pure_sequence=True)
                        features=self.joint(self.backbone._duplex_forward(g,p,batch))
                raw=raw+self.sensitivity(features).squeeze(-1)
            hill=.05+3.95*raw.sigmoid();o['hill_coefficient']=hill
            correction=math.log(10)*hill*diff
        predicted=(torch.logit(base.clamp(1e-6,1-1e-6))+correction).sigmoid()
        o.update(reference_prediction=base,prediction=torch.where(available,predicted,base))
        return o

    def reference_correction(self,q,s,reference_y):
        assert self.arm in ('H','I')
        y=reference_y if self.arm=='H' else torch.zeros_like(reference_y)
        yf=torch.stack([y,y-.5],-1) if self.arm=='H' else torch.zeros(len(y),2,device=y.device)
        vectors,logits,masks=[],[],[]
        for role,name in enumerate(('guide','passenger')):
            a,b=q[name],s[name];assert torch.equal(a['mask'],b['mask'])
            length=a['mask'].sum(1);p5=torch.arange(a['mask'].shape[1],device=y.device)[None].expand_as(a['mask'])
            p3=(length[:,None]-1-p5).masked_fill(~a['mask'],0);p5=p5.masked_fill(~a['mask'],0)
            seq=self.backbone.fm_projection((a['rnafm']+b['rnafm'])*.5)
            seq=seq+self.backbone.position_5prime(p5)+self.backbone.position_3prime(p3)+self.backbone.role.weight[role]
            ca=self.backbone.chemistry(a)+self.backbone.extra['maccs'](a['maccs'])
            cb=self.backbone.chemistry(b)+self.backbone.extra['maccs'](b['maccs'])
            context=torch.cat([seq,(ca+cb)*.5,yf[:,None,:].expand(-1,seq.shape[1],-1)],-1)
            odd=torch.tanh(self.ref_delta(ca-cb))
            vectors.append(odd*torch.sigmoid(self.ref_context(context)))
            logits.append(self.ref_attention(context).squeeze(-1));masks.append(a['mask'])
        mask=torch.cat(masks,1);attention=torch.cat(logits,1).masked_fill(~mask,-torch.inf).softmax(1)
        pooled=(torch.cat(vectors,1)*attention[:,:,None]).sum(1)
        return torch.tanh(self.ref_scale)*torch.tanh(self.ref_out(pooled).squeeze(-1))

def mask_identities(batch,vocabulary,rng,p=.15):
    # Hide an identity throughout the batch, including directed linkage IDs.
    hidden=rng.random(len(vocabulary.components)+1)<p;hidden[0]=False
    result={}
    for name,part in batch.items():
        out=dict(part);lookup=torch.as_tensor(hidden,device=part['mask'].device)
        active=torch.zeros_like(part['mask'])
        for key in ('component_ids','edge_in_ids','edge_out_ids'):
            hit=lookup[part[key]];out[key]=part[key].masked_fill(hit,0)
            active |= hit.any(-1)
        # Linkage identities can also appear in the adjacent residue combo;
        # rebuilding all affected combination IDs prevents identity leakage.
        out['combination_ids']=part['combination_ids'].masked_fill(active,1)
        out['annotation_states']=part['annotation_states'].masked_fill(active,2)
        result[name]=out
    return result
