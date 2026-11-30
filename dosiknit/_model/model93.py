"""Four dose decoders with the same molecular backbone for A1/A2/A3."""
import math
import torch
from torch import nn
from .models58 import candidate_model

class Decoder(nn.Module):
    def __init__(self,vocab,config,arm,seed,reference):
        super().__init__();self.arm=arm
        self.register_buffer('reference_log10_dose',torch.tensor(float(reference)))
        if arm=='A0':
            self.intercept=nn.Parameter(torch.tensor(0.))
            self.hill_raw=nn.Parameter(torch.tensor(math.log((1-.05)/(4-1))))
            return
        original=candidate_model(vocab,config,'P_no_r3',seed,reference,1)
        self.backbone=original.backbone
        if arm=='A1':
            self.backbone.head=nn.Identity()
            with torch.random.fork_rng(devices=[]):
                torch.manual_seed(seed+93000000)
                self.concat=nn.Sequential(nn.LayerNorm(514),nn.Linear(514,160),nn.GELU(),nn.Dropout(.1),nn.Linear(160,1))
        else:
            self.hill_raw=original.hill_raw
            if arm=='A3':self.sensitivity=original.sensitivity
    def encode(self,batch):
        if self.arm=='A0':
            n=len(batch['guide']['mask'])
            return {'reference_prediction':self.intercept.sigmoid().expand(n),
                    'hill_coefficient':(.05+3.95*self.hill_raw.sigmoid()).expand(n)}
        o=self.backbone(batch);g,p=o['guide_pool'],o['passenger_pool']
        z=torch.cat([g,p,g-p,g*p],-1)
        if self.arm=='A1':return {'dose_joint':z}
        raw=self.hill_raw.expand(len(z))
        if self.arm=='A3':raw=raw+self.sensitivity(z).squeeze(-1)
        return {'reference_prediction':o['prediction'],'hill_coefficient':.05+3.95*raw.sigmoid(),'dose_joint':z}
    def respond(self,o,dose,available):
        available=available.bool();u=torch.where(available,dose,self.reference_log10_dose)
        if self.arm=='A1':
            return self.concat(torch.cat([o['dose_joint'],(u-self.reference_log10_dose)[:,None],available.to(dose.dtype)[:,None]],-1)).squeeze(-1).sigmoid()
        base=o['reference_prediction'];slope=o['hill_coefficient']
        p=(torch.logit(base.clamp(1e-6,1-1e-6))+math.log(10)*slope*(u-self.reference_log10_dose)).sigmoid()
        return torch.where(available,p,base)
    def forward(self,batch,dose,available):return self.respond(self.encode(batch),dose,available)

