"""P curve supervision and its R3/E ablations. No ceiling branch."""
import math
import torch
from .models56 import Model56

class Model58(Model56):
    def __init__(self,vocabulary,config,arm,seed,reference,condition_width):
        super().__init__(vocabulary,config,'E0',seed,reference)
        self.experiment_arm=arm
        self.use_e=arm not in ('P_no_e','P_no_r3_no_e')
        self.use_ceiling=False
        self.use_curve_shape=True
        if arm in ('P_no_r3','P_no_r3_no_e'):
            for k in ('r3_query','r3_maccs','r3_typed','r3_out','r3_scale'):delattr(self.backbone,k)
            self.backbone.use_r3=False
        if not self.use_e:
            del self.hill_raw;del self.sensitivity

    def respond(self,o,log10_dose,dose_available,conditions,conditions_available):
        base=o['reference_prediction'];slope=o['hill_coefficient']
        available=dose_available.to(dtype=torch.bool,device=base.device)
        c=torch.where(available,log10_dose.to(base.device),self.reference_log10_dose)
        correction=math.log(10)*slope*(c-self.reference_log10_dose)
        if self.use_e:
            prediction=(torch.logit(base.clamp(1e-6,1-1e-6))+correction).sigmoid()
            prediction=torch.where(available,prediction,base)
        else:prediction=base
        o.update(prediction=prediction,dose_correction=correction,efficacy_ceiling=torch.ones_like(base))
        return o

    def forward(self,batch,log10_dose=None,dose_available=None,conditions=None,conditions_available=None):
        o=self.backbone(batch);base=o['prediction'];joint=self.joint(o)
        slope=.05+3.95*(self.hill_raw+self.sensitivity(joint).squeeze(-1)).sigmoid() if self.use_e else torch.zeros_like(base)
        o.update(reference_prediction=base,hill_coefficient=slope,dose_joint=joint)
        return self.respond(o,log10_dose,dose_available,conditions,conditions_available)

    def project(self):pass

def candidate_model(vocabulary,config,arm,seed,reference,condition_width):
    return Model58(vocabulary,config,arm,seed,reference,condition_width)
