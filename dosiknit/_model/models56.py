"""Prespecified F/R/D arms; source never enters the forward model."""
import math
import torch
from torch import nn
from .models_base49 import Model49
from .factorial_model import FactorialCrossRNA

class LowRankAttention(nn.Module):
    def __init__(self,dropout):
        super().__init__();self.q=nn.Linear(128,32,bias=False);self.k=nn.Linear(128,32,bias=False)
        self.v=nn.Linear(128,32,bias=False);self.out=nn.Linear(32,128,bias=False);self.dropout=nn.Dropout(dropout)
    def forward(self,query,context,qmask,kmask):
        b,l,_=query.shape;m=context.shape[1]
        q=self.q(query).reshape(b,l,2,16).transpose(1,2)
        k=self.k(context).reshape(b,m,2,16).transpose(1,2)
        v=self.v(context).reshape(b,m,2,16).transpose(1,2)
        score=(q@k.transpose(-2,-1))/4
        weight=self.dropout(score.masked_fill(~kmask[:,None,None,:],-torch.inf).softmax(-1))
        pooled=(weight@v).transpose(1,2).reshape(b,l,32)
        return self.out(pooled)*qmask.unsqueeze(-1)

class DualStream(FactorialCrossRNA):
    def install(self,dropout,interaction):
        for key in ('r3_query','r3_maccs','r3_typed','r3_out','r3_scale'):delattr(self,key)
        self.use_r3=False;self.interaction=interaction
        self.chemical_context=nn.Conv1d(128,128,3,padding=1,groups=128,bias=True)
        self.chemical_norm=nn.LayerNorm(128);self.sequence_pre=nn.LayerNorm(128);self.chemical_pre=nn.LayerNorm(128)
        self.sequence_reads_chemical=LowRankAttention(dropout);self.chemical_reads_sequence=LowRankAttention(dropout)
        self.alpha_sequence=nn.Parameter(torch.tensor(0.),requires_grad=interaction)
        self.alpha_chemical=nn.Parameter(torch.tensor(0.),requires_grad=interaction)
        self.chemical_pool=nn.Linear(128,1)
        self.head=nn.Sequential(nn.LayerNorm(1024),nn.Linear(1024,128),nn.GELU(),nn.Dropout(dropout),nn.Linear(128,1))
        with torch.no_grad():
            self.chemical_context.weight.zero_();self.chemical_context.weight[:,:,1]=1;self.chemical_context.bias.zero_()
    def chemical_stream(self,strand,role):
        mask=strand['mask'];position=torch.arange(mask.shape[1],device=mask.device).expand_as(mask)
        p5=position.masked_fill(~mask,0);p3=(mask.sum(1)[:,None]-1-position).masked_fill(~mask,0)
        h=self.chemistry(strand)
        for name,projection in self.extra.items():h=h+self.extra_scale[name]*projection(strand[name])
        h=(h+self.position_5prime(p5)+self.position_3prime(p3)+self.role.weight[role])*mask.unsqueeze(-1)
        h=self.chemical_context(h.transpose(1,2)).transpose(1,2)*mask.unsqueeze(-1)
        return self.chemical_norm(h)*mask.unsqueeze(-1)
    def streams(self,strand,role):
        s=self._base_strand(strand,role,pure_sequence=True);c=self.chemical_stream(strand,role);m=strand['mask']
        sn,cn=self.sequence_pre(s),self.chemical_pre(c)
        sc=self.sequence_reads_chemical(sn,cn,m,m);cs=self.chemical_reads_sequence(cn,sn,m,m)
        # Disabled F0E still executes both attentions, retaining dropout RNG.
        return (s+self.alpha_sequence.tanh()*sc)*m.unsqueeze(-1),(c+self.alpha_chemical.tanh()*cs)*m.unsqueeze(-1)
    @staticmethod
    def joint(g,p):return torch.cat([g,p,g-p,g*p],-1)
    def forward(self,batch):
        gs,gc=self.streams(batch['guide'],0);ps,pc=self.streams(batch['passenger'],1)
        gm,pm=batch['guide']['mask'],batch['passenger']['mask']
        gsa,_=self.guide_cross(gs,ps,ps,key_padding_mask=~pm,need_weights=False)
        psa,_=self.passenger_cross(ps,gs,gs,key_padding_mask=~gm,need_weights=False)
        gs=self.guide_norm(gs+self.guide_gate(torch.cat([gs,gsa],-1)).sigmoid()*gsa)
        ps=self.passenger_norm(ps+self.passenger_gate(torch.cat([ps,psa],-1)).sigmoid()*psa)
        gp,pp=self._pool(gs,gm),self._pool(ps,pm)
        def cp(h,m):return (h*self.chemical_pool(h).squeeze(-1).masked_fill(~m,-torch.inf).softmax(1).unsqueeze(-1)).sum(1)
        gcp,pcp=cp(gc,gm),cp(pc,pm)
        joint=torch.cat([self.joint(gp,pp),self.joint(gcp,pcp)],-1)
        return dict(prediction=self.head(joint).squeeze(-1).sigmoid(),guide_pool=gp,passenger_pool=pp,
                    chemical_guide_pool=gcp,chemical_passenger_pool=pcp,dose_joint=joint)

class Model56(Model49):
    def __init__(self,vocab,config,arm,seed,reference):
        super().__init__(vocab,config,'E',seed,reference);self.experiment_arm=arm;self.detach_slope='D' in arm
        with torch.random.fork_rng(devices=[]):
            torch.random.default_generator.manual_seed(seed+56000000)
            if arm.startswith('F'):
                self.backbone.__class__=DualStream;self.backbone.install(config['dropout'],arm!='F0E')
                self.sensitivity=nn.Sequential(nn.LayerNorm(1024),nn.Linear(1024,32),nn.GELU(),nn.Linear(32,1))
                nn.init.zeros_(self.sensitivity[-1].weight);nn.init.zeros_(self.sensitivity[-1].bias)
            elif arm=='Ecap':
                self.backbone.head=nn.Sequential(nn.LayerNorm(512),nn.Linear(512,320),nn.GELU(),nn.Dropout(config['dropout']),nn.Linear(320,1))
    def forward(self,batch,log10_dose=None,dose_available=None):
        o=self.backbone(batch);base=o['prediction'];joint=o.get('dose_joint')
        if joint is None:joint=self.joint(o)
        feature=joint.detach() if self.detach_slope else joint
        raw=self.hill_raw.expand_as(base)+self.sensitivity(feature).squeeze(-1)
        slope=.05+3.95*raw.sigmoid();available=dose_available.to(device=base.device,dtype=torch.bool)
        c=torch.where(available,log10_dose.to(base.device),self.reference_log10_dose)
        correction=math.log(10)*slope*(c-self.reference_log10_dose)
        prediction=(torch.logit(base.clamp(1e-6,1-1e-6))+correction).sigmoid()
        o.update(reference_prediction=base,hill_coefficient=slope,dose_correction=correction,
                 prediction=torch.where(available,prediction,base),dose_joint=joint)
        return o
def candidate_model(vocab,config,arm,seed,reference):return Model56(vocab,config,arm,seed,reference)
