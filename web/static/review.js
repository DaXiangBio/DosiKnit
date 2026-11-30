'use strict';

const REVIEW_METHOD = 'mane1.5-guide-seed7-both-core19-hd1-v1';
const reviewHits = new Map();
const reviewPending = new Set();
const reviewErrors = new Map();
let reviewSeqShown = '', reviewVariantShown = '', reviewHitsShown = '';

const reviewHelpText = {
 sequence: `<strong>Which transcripts should I check?</strong>
 <p><b>Near-full-length.</b> Compare the reverse complement of bases 2–20 from each strand with every 19-base window on the mRNA. Flag 0 or 1 mismatch (Hamming distance ≤ 1, no gaps). Strands shorter than 20 bases skip this test.</p>
 <p><b>Seed.</b> Count exact reverse-complement matches to guide bases 2–8 in annotated 3′ UTRs. Count overlapping sites. Each gene counts once per match class. Exclude the intended gene from both counts.</p>
 <p>Start with near matches expressed in your cell system. A short seed match is common. Silencing requires experimental confirmation. The same base sequence shares matches across concentrations and sugar modifications.</p>
 <p><a href="https://pubmed.ncbi.nlm.nih.gov/19948054/" target="_blank" rel="noopener">19-base rule · Naito et al.</a> · <a href="https://pubmed.ncbi.nlm.nih.gov/16489337/" target="_blank" rel="noopener">Seed evidence · Birmingham et al.</a></p>`,
 viability: `<strong>Relative cell viability (%)</strong>
 <p class="viability-equation">100 × (treated − blank) / (vehicle − blank)</p>
 <p>Use a readout that increases with viable cell number and a same-plate vehicle control above the blank. Flag a measurement below the lab cutoff for that cell system, dose and exposure.</p>
 <p><a href="https://www.ncbi.nlm.nih.gov/books/NBK144065/" target="_blank" rel="noopener">Assay Guidance Manual</a></p>`
};

const quickReviewHelp = {
 sequence: '<strong>Why flag this transcript?</strong><p>For each 19-base core (positions 2–20), distance = number of mismatches. Flag 0–1 mismatches on either strand. Separately count exact guide 2–8 matches in 3′ UTRs. Follow up hits expressed in your cells.</p><a href="https://pubmed.ncbi.nlm.nih.gov/19948054/" target="_blank" rel="noopener">Core rule</a> · <a href="https://pubmed.ncbi.nlm.nih.gov/16489337/" target="_blank" rel="noopener">Seed evidence</a>',
 viability: '<strong>How is a viability flag assigned?</strong><p>Viability (%) = 100 × (treated − blank) / (vehicle − blank). Flag a measured value below your lab’s cutoff. An untested variant has no viability call.</p><a href="https://www.ncbi.nlm.nih.gov/books/NBK144065/" target="_blank" rel="noopener">Assay interpretation</a>'
};

function duplexKey(candidate) {
 return [candidate.guide.sequence,candidate.passenger.sequence].map(s=>s.toUpperCase().replaceAll('T','U')).join('/');
}
function intendedGene(candidate) {
 const key=duplexKey(candidate);
 return state.reviewTargets?.[key] ?? (key==='CAAAUCCCAGAACUCAGAGUU/CUCUGAGUUCUGGGAUUUGUU'?'APOC3':'');
}
function reviewKey(candidate) {
 return [REVIEW_METHOD,duplexKey(candidate),intendedGene(candidate)].join('|');
}
function assaysFor(candidate) {
 const identity=chemicalIdentity(candidate);
 return (state.reviewAssays||[]).filter(row=>row.identity===identity);
}
function assayState(records) {
 if(!records.length)return 'No viability assay recorded';
 const flagged=records.filter(r=>r.cutoff!==null && r.value<r.cutoff).length;
 return records.length+' viability assay'+(records.length===1?'':'s')+(flagged?' · '+flagged+' below lab cutoff':'');
}
function assayChip(c) {
 const records=assaysFor(c), flagged=records.filter(r=>r.cutoff!==null&&r.value<r.cutoff).length;
 if(flagged)return flagged+' below cutoff';
 return records.length===0?'no assay':records.length+' assay'+(records.length>1?'s':'');
}
function reviewNumbers(summary) {
 const genes=n=>n.toLocaleString('en-US')+(n===1?' gene':' genes');
 const near=summary.core_strands.length?genes(summary.near_genes):'not assessed';
 return '19-nt near match: '+near+' · 7-nt seed match: '+genes(summary.seed_genes);
}
function seqStatus(key) {
 if(reviewPending.has(key))return 'Screening human transcripts…';
 const summary=state.reviewScreens?.[key];
 return summary?reviewNumbers(summary):'Not screened';
}
function updateReview() {
 const candidate=active();
 if(!candidate)return;
 const key=reviewKey(candidate);
 $('review-seq-state').textContent=seqStatus(key);
 $('review-tox-state').textContent=assayState(assaysFor(candidate));
 renderReviewSummary();
 if($('review-sequence-dialog').open)renderSequenceReview(candidate);
 if($('review-viability-dialog').open)renderViabilityReview(candidate);
}
function renderReviewSummary() {
 const groups=new Map();
 for(const c of selectedCandidates()){
  const key=reviewKey(c);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(c);
 }
 const html=[...groups].map(([key,cs])=>{
  const label=cs.length===1?(cs[0].name||'Untitled'):cs.length+' candidates share this duplex';
  const target=intendedGene(cs[0]);
  return '<div class="review-summary-row"><div><strong>'+esc(label)+'</strong><p>'+esc(target?target+' · ':'')+esc(seqStatus(key))+'</p></div><button class="review-action" data-review-id="'+esc(cs[0].id)+'" data-topic="sequence">Review matches</button></div>'+
   '<div class="review-summary-row"><span>Toxicity evidence by variant</span><div class="actions">'+cs.map(c=>'<button class="review-action" data-review-id="'+esc(c.id)+'" data-topic="viability">'+esc(c.name||'Untitled')+' · '+assayChip(c)+'</button>').join('')+'</div></div>';
 }).join('')||'<p>Select candidates to compare their screening records.</p>';
 const el=$('review-summary-rows');
 if(el.dataset.rendered!==html){el.innerHTML=html;el.dataset.rendered=html;}
}
function openReview(topic) {
 const c=active();
 if(!c)return;
 closeMethodHelp();
 const sequence=topic==='sequence';
 const dialog=sequence?$('review-sequence-dialog'):$('review-viability-dialog');
 if(sequence){
  reviewSeqShown='';reviewHitsShown='';
  $('review-gene-details').open=false;
  renderSequenceReview(c);
 }else{
  reviewVariantShown='';
  renderViabilityReview(c);
 }
 if(!dialog.open)dialog.showModal();
 dialog.scrollTop=0;
 dialog.querySelector('h2').focus({preventScroll:true});
}
function renderSequenceReview(c) {
 $('sequence-candidate-name').textContent=c.name||'Untitled candidate';
 const duplex=duplexKey(c);
 if(reviewSeqShown!==duplex){
  $('review-target').value=intendedGene(c);$('review-find').value='';reviewSeqShown=duplex;
 }
 const key=reviewKey(c),result=reviewHits.get(key),summary=state.reviewScreens?.[key];
 const sufficient=/^[ACGUT]{8,25}$/i.test(c.guide.sequence)&&/^[ACGUT]{1,25}$/i.test(c.passenger.sequence);
 $('review-run').disabled=!sufficient||!intendedGene(c)||reviewPending.has(key);
 $('review-run').textContent=reviewPending.has(key)?'Screening…':summary?'Run again':'Run screen';
 let message='';
 if(!sufficient)message='Enter a guide of 8–25 bases and a passenger strand of 1–25 bases (A/C/G/U/T).';
 else if(!intendedGene(c))message='Enter the official gene symbol to run the screen.';
 else if(reviewPending.has(key))message='Screening human reference transcripts…';
 else if(reviewErrors.has(key))message=reviewErrors.get(key);
 $('review-message').hidden=!message;
 $('review-message').textContent=message;
 const counts=result||summary;
 $('review-hits').hidden=!counts;
 if(!counts)return;
 const hasCore=counts.core_strands.length>0;
 const genes=n=>n.toLocaleString('en-US')+(n===1?' gene':' genes');
 $('review-near-count').textContent=hasCore?genes(counts.near_genes):'Not assessed';
 $('review-seed-count').textContent=genes(counts.seed_genes);
 const nearReading=hasCore
  ?(counts.near_genes?'Review near matches expressed in the experimental system.':'No other gene met the 19-nt rule for the strands screened.')
  :'Both strands were too short for the 19-nt screen.';
 const seedReading=counts.seed_genes?'Seed matches nominate possible binding sites. Silencing requires experimental confirmation.':'No complementary guide seed site was found in the annotated 3′ UTRs.';
 $('review-reading').textContent=nearReading+' '+seedReading;
 const coverage=hasCore?' Strands screened for 19-nt matches: '+counts.core_strands.join(' and ')+'.':'';
 $('review-scope').textContent='Excluded '+counts.target+'. Screened '+counts.searched.toLocaleString('en-US')+' reference transcripts, including '+counts.utr_records.toLocaleString('en-US')+' with annotated 3′ UTRs.'+coverage;
 if(reviewHitsShown!==key){
  $('review-match-class').value=counts.near_genes?'near':'seed';
  $('review-find').value='';
  $('review-gene-details').open=false;
  reviewHitsShown=key;
 }
 $('review-list-content').hidden=!result;
 $('review-list-status').textContent=result?'Sites use 1-based mRNA coordinates. Each gene counts once per match class.':
  reviewPending.has(key)?'Loading matched genes…':'Open to load the gene list.';
 if(result && $('review-gene-details').open)renderHitTable();
}
function renderViabilityReview(c) {
 $('viability-candidate-name').textContent=c.name||'Untitled candidate';
 const owner=c.id+'|'+duplexKey(c);
 if(literatureCandidate!==owner){
  resetLiterature();$('literature-gene').value=intendedGene(c);literatureCandidate=owner;
  document.querySelector('.variant-assays').open=false;
 }
 const id=chemicalIdentity(c);
 if(reviewVariantShown!==id){
  $('review-assay-entry').reset();$('review-assay-message').textContent='';$('review-assay-form').open=false;reviewVariantShown=id;
 }
 const g2=sugarAt(c,'guide',2);
 const matched=g2==='2OMe';
 $('review-chem-context').textContent=matched?'This guide has 2′-O-methyl at position 2. In tested siRNAs this change reduced seed-related off-target silencing. This finding does not measure viability for your variant.':'Seed-mediated off-targets contributed to liver injury in a rat GalNAc-siRNA study. The study did not establish a toxicity threshold for this candidate.';
 const link=$('review-chem-source');
 link.href=matched?'https://pubmed.ncbi.nlm.nih.gov/16682562/':'https://pubmed.ncbi.nlm.nih.gov/29459660/';
 link.textContent=matched?'Jackson et al. · RNA (2006) ↗':'Janas et al. · Nature Communications (2018) ↗';
 const records=assaysFor(c);
 const signature=JSON.stringify([id,records]);
 if($('review-assays').dataset.signature===signature)return;
 $('review-assays').dataset.signature=signature;
 $('review-assays').innerHTML=records.length?records.map(r=>{
  const flagged=r.cutoff!==null && r.value<r.cutoff;
  const compare=r.cutoff===null?'No cutoff supplied':(flagged?'Below':'At or above')+' lab cutoff ('+r.cutoff+'%)';
  return '<div class="review-record '+(flagged?'flag':'')+'"><strong>'+esc(r.value.toFixed(1))+'% viability · '+esc(compare)+'</strong><p>'+esc(r.system)+' · '+esc(r.assay)+' · '+r.dose+' nM · '+r.hours+' h</p><details><summary>Raw signals</summary><p>Treated '+r.treated+' · vehicle '+r.vehicle+' · blank '+r.blank+'</p><button type="button" data-assay-remove="'+esc(r.id)+'">Remove this record</button></details></div>';
 }).join(''):'<p class="review-reference">No viability measurement recorded for this variant.</p>';
}
async function runReview(){
 const c=active(),key=reviewKey(c);
 if(reviewPending.has(key))return;
 const input={guide:c.guide.sequence,passenger:c.passenger.sequence,target:intendedGene(c)};
 reviewPending.add(key);reviewErrors.delete(key);updateReview();
 try{
  const result=await api('/api/screening',input);
  if(result.method!==REVIEW_METHOD)throw Error('Screening reference changed. Reload this page.');
  if(reviewHits.size>=16&&!reviewHits.has(key))reviewHits.delete(reviewHits.keys().next().value);
  reviewHits.set(key,result);
  const {rows,...summary}=result;
  (state.reviewScreens??={})[key]=summary;persist();
 }catch(e){reviewErrors.set(key,e.message);}
 finally{reviewPending.delete(key);updateReview();}
}
function renderHitTable(){
 const data=reviewHits.get(reviewKey(active()));
 if(!data)return;
 const near=$('review-match-class').value==='near';
 const term=$('review-find').value.trim().toUpperCase();
 const rows=data.rows.filter(r=>(near?r.near.length:r.seed_sites) && (!term||r.gene.toUpperCase().includes(term)||r.transcript.includes(term)));
 const tableKey=JSON.stringify([reviewKey(active()),near,term,data.rows.length]);
 if($('review-hit-body').dataset.key===tableKey)return;
 $('review-hit-body').dataset.key=tableKey;
 const head=near?['Gene','RefSeq mRNA','Strand · start · mismatches']:['Gene','RefSeq mRNA','Seed sites','First site start'];
 $('review-hit-head').innerHTML='<tr>'+head.map(s=>'<th scope="col">'+s+'</th>').join('')+'</tr>';
 $('review-hit-body').innerHTML=rows.slice(0,15).map(r=>{
  const id=esc(r.transcript);
  const cells=near?'<td>'+r.near.map(([role,pos,dist])=>esc(role)+' · '+pos+' · '+dist).join('<br>')+'</td>':'<td>'+r.seed_sites+'</td><td>'+r.first_seed+'</td>';
  return '<tr><th scope="row">'+esc(r.gene)+'</th><td><a href="https://www.ncbi.nlm.nih.gov/nuccore/'+encodeURIComponent(r.transcript)+'" target="_blank" rel="noopener">'+id+'</a></td>'+cells+'</tr>';
 }).join('')||'<tr><td colspan="'+head.length+'">'+(near&&!data.core_strands.length?'No strand met the 20-base requirement.':'No matching rows in this view.')+'</td></tr>';
 $('review-page-count').textContent='Showing '+Math.min(15,rows.length)+' of '+rows.length+' genes · complete list in CSV';
}
function exportReview(){
 const data=reviewHits.get(reviewKey(active()));if(!data)return;
 const head=['reference','excluded_gene','gene','transcript','class','strand','start_1based','mismatches','seed_site_count'];
 const rows=[head];
 for(const r of data.rows){
  const prefix=[data.reference,data.target,r.gene,r.transcript];
  for(const [strand,start,dist] of r.near)rows.push([...prefix,'core19',strand,start,dist,'']);
  if(r.seed_sites)rows.push([...prefix,'seed7_first_site','guide',r.first_seed,0,r.seed_sites]);
 }
 download('DosiKnit_'+data.target+'_off_target_hits.csv',rows.map(row=>row.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');
}
function addReviewAssay(event){
 event.preventDefault();
 const c=active(),f=new FormData(event.target),system=f.get('system').trim(),assay=f.get('assay').trim();
 const num=k=>Number(f.get(k));
 const [dose,hours,treated,vehicle,blank]=['dose','hours','treated','vehicle','blank'].map(num);
 const cutoff=f.get('cutoff')===''?null:num('cutoff');
 const validation=$('review-assay-message');
 if(!c.guide.sequence||!c.passenger.sequence||!/^[ACGUT]+$/i.test(c.guide.sequence+c.passenger.sequence)){validation.textContent='Enter valid guide and passenger sequences first.';return;}
 if(!system||!assay||![dose,hours,treated,vehicle,blank].every(Number.isFinite)||dose<=0||hours<=0||vehicle<=blank||(cutoff!==null && (!Number.isFinite(cutoff)||cutoff<0||cutoff>100))){validation.textContent='Check cell system, assay, exposure and signals. The vehicle must exceed the blank.';return;}
 const value=100*(treated-blank)/(vehicle-blank);
 if(!Number.isFinite(value)){validation.textContent='Check the signals. The normalized value is outside the numeric range.';return;}
 (state.reviewAssays??=[]).push({id:crypto.randomUUID(),identity:chemicalIdentity(c),system,assay,dose,hours,treated,vehicle,blank,cutoff,value});
 persist();event.target.reset();$('review-assay-form').open=false;validation.textContent='';updateReview();
}
let helpOwner=null,helpPinned=false,helpTimer;
function closeMethodHelp(){
 clearTimeout(helpTimer);
 if(helpOwner)helpOwner.setAttribute('aria-expanded','false');
 helpOwner=null;helpPinned=false;$('review-help').hidden=true;
}
function positionMethodHelp(){
 if(!helpOwner)return;
 const el=$('review-help'),rect=helpOwner.getBoundingClientRect(),h=el.offsetHeight;
 if(rect.bottom<0||rect.top>innerHeight){closeMethodHelp();return;}
 el.style.left=Math.max(10,Math.min(rect.left,innerWidth-el.offsetWidth-10))+'px';
 const top=rect.bottom+6+h<=innerHeight?rect.bottom+6:Math.max(10,rect.top-h-6);
 el.style.top=top+'px';
}
function showMethodHelp(button){
 clearTimeout(helpTimer);
 if(helpOwner!==button){closeMethodHelp();helpOwner=button;}
 const pop=$('review-help');$('review-help-text').innerHTML=quickReviewHelp[button.dataset.help];
 button.setAttribute('aria-expanded','true');pop.hidden=false;positionMethodHelp();
}
function deferHelpClose(){
 clearTimeout(helpTimer);
 helpTimer=setTimeout(()=>{if(!helpPinned&&!$('review-help').matches(':hover')&&!$('review-help').contains(document.activeElement))closeMethodHelp();},160);
}
const literatureCache=new Map();
let lookupTimer, lookupVersion = 0, searchVersion = 0, literatureCandidate = '';
function resetLiterature(clearHints = true) {
 ++searchVersion;
 if(clearHints){clearTimeout(lookupTimer); ++lookupVersion; $('literature-genes').replaceChildren();}
 $('literature-results').hidden=true;
 $('literature-papers').replaceChildren();
 $('literature-feedback').textContent='';
 $('review-literature').hidden=true;
 $('review-literature').open=false;
}
async function geneMatches(term) {
 const response=await fetch('/api/genes?'+new URLSearchParams({q:term}));
 if(!response.ok)throw Error('Gene lookup is unavailable.');
 return response.json();
}
function bindLiterature(){
 const input=$('literature-gene'), hints=$('literature-genes'), status=$('literature-feedback');
 input.addEventListener('input',()=>{
  resetLiterature();
  const token=lookupVersion, term=input.value.trim();
  if(!term)return;
  lookupTimer=setTimeout(async()=>{
   try {
    const matches=await geneMatches(term);
    if(token!==lookupVersion)return;
    hints.replaceChildren(...matches.map(g=>new Option(g.name, g.symbol)));
   } catch { if(token===lookupVersion) status.textContent='Gene lookup is unavailable. Try again.'; }
  },180);
 });
 $('literature-form').addEventListener('submit',async e=>{
  e.preventDefault(); resetLiterature(false);
  const token=searchVersion, term=input.value.trim();
  status.textContent='Finding gene…';
  try{
   const matches=await geneMatches(term);
   if(token!==searchVersion)return;
   const exact=matches.find(g=>g.symbol.toUpperCase()===term.toUpperCase() || g.name.toLowerCase()===term.toLowerCase());
   const gene=exact || (matches.length===1?matches[0]:null);
   if(!gene){status.textContent=matches.length?'Select a gene symbol from the suggestions.':'No matching human gene.';return;}
   input.value=gene.symbol;
   const study=$('review-literature');
   study.hidden=study.dataset.gene!==gene.symbol;
   status.textContent='Searching Europe PMC for '+gene.symbol+'…';
   const url='/api/literature?'+new URLSearchParams({q:gene.symbol});
   let data;
   for(let attempt=0;attempt<2;attempt++){
    const response=await fetch(url);
    if(!response.ok)throw Error('The literature service could not be reached. Try again.');
    data=await response.json();
    if(token!==searchVersion)return;
    if(!data.unavailable)break;
    if(attempt===0)status.textContent='Europe PMC did not respond. Retrying…';
   }
   const saved=literatureCache.get(gene.symbol), offline=data.unavailable && saved;
   if(offline)data=saved.data;
   else if(!data.unavailable)literatureCache.set(gene.symbol,{data,time:new Date().toLocaleTimeString()});
   $('literature-title').textContent='Safety literature · '+data.gene;
   $('literature-all').href=data.url;
   $('literature-results').hidden=false;
   status.textContent=offline?'Europe PMC is unavailable. Showing the search saved at '+saved.time+'.':
    data.unavailable?'Europe PMC could not be reached. Retry or open the index directly.':
    (data.total===0?'No matching indexed articles.':'Europe PMC · '+data.total+' indexed records · showing '+data.papers.length);
   for(const p of data.papers){
    const item=document.createElement('li'), link=document.createElement('a'), meta=document.createElement('small');
    link.href=p.doi?'https://doi.org/'+p.doi:p.url; link.target='_blank';link.rel='noopener';link.textContent=p.title;
    meta.textContent=[p.journal,p.year].filter(Boolean).join(' · ');
    item.append(link,meta);$('literature-papers').append(item);
   }
  }catch(error){if(token===searchVersion)status.textContent=error.message;}
 });
}

function bindReview(){
 bindLiterature();
 $('review-method-sequence').innerHTML=reviewHelpText.sequence;$('review-method-viability').innerHTML=reviewHelpText.viability;
 $('open-sequence-review').onclick=()=>openReview('sequence');$('open-tox-review').onclick=()=>openReview('viability');
 document.querySelectorAll('.review-close').forEach(button=>{button.onclick=()=>button.closest('dialog').close();});
 document.querySelectorAll('dialog.review-dialog').forEach(dialog=>dialog.addEventListener('click',event=>{
  if(event.target!==dialog)return;
  const box=dialog.getBoundingClientRect();
  if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)dialog.close();
 }));
 $('review-gene-details').addEventListener('toggle',()=>{
  if(!$('review-gene-details').open || !$('review-sequence-dialog').open || !active())return;
  if(reviewHits.has(reviewKey(active())))renderHitTable();
  else runReview();
 });
 $('review-target').oninput=e=>{
  (state.reviewTargets??={})[duplexKey(active())]=e.target.value.trim().toUpperCase();reviewHitsShown='';persist();updateReview();
 };
 $('review-run').onclick=runReview;$('review-match-class').onchange=renderHitTable;$('review-find').oninput=renderHitTable;
 $('review-export').onclick=exportReview;$('review-assay-entry').onsubmit=addReviewAssay;
 $('review-assays').addEventListener('click',e=>{
  const id=e.target.closest('[data-assay-remove]')?.dataset.assayRemove;
  if(!id||!window.confirm('Remove this viability measurement from this browser?'))return;
  state.reviewAssays=state.reviewAssays.filter(r=>r.id!==id);persist();updateReview();
 });
 $('review-summary-rows').addEventListener('click',e=>{
  const b=e.target.closest('button[data-review-id]');if(!b)return;
  state.active=b.dataset.reviewId;renderEditor();renderCandidates();persist();openReview(b.dataset.topic);
 });
 const pop=$('review-help');
 for(const button of document.querySelectorAll('.method-help')){
  button.setAttribute('aria-controls','review-help');
  button.setAttribute('aria-describedby','review-help-text');
  button.addEventListener('keydown',e=>{if(e.key==='ArrowDown'){e.preventDefault();showMethodHelp(button);helpPinned=true;pop.querySelector('a')?.focus();}});
  button.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')showMethodHelp(button);});
  button.addEventListener('pointerleave',deferHelpClose);
  button.addEventListener('focus',()=>showMethodHelp(button));
  button.addEventListener('click',()=>{if(helpOwner===button&&helpPinned){closeMethodHelp();return;}showMethodHelp(button);helpPinned=true;});
 }
 pop.addEventListener('pointerenter',()=>clearTimeout(helpTimer));pop.addEventListener('pointerleave',deferHelpClose);
 document.addEventListener('pointerdown',e=>{if(helpOwner&&!helpOwner.contains(e.target)&&!pop.contains(e.target))closeMethodHelp();});
 document.addEventListener('focusin',e=>{if(helpOwner&&e.target!==helpOwner&&!pop.contains(e.target))closeMethodHelp();});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&helpOwner){e.preventDefault();const owner=helpOwner;owner.focus();closeMethodHelp();}});
 new ResizeObserver(positionMethodHelp).observe(pop);
 window.addEventListener('resize',positionMethodHelp);window.addEventListener('scroll',positionMethodHelp,true);
}
