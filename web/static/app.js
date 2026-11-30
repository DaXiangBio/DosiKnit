'use strict';
const $ = id => document.getElementById(id);
const COLORS = ['#4d6881','#806784','#678398','#a58aa3','#354e67','#634e6b'];
const SUGAR_LABELS = {RNA:'RNA', '2OMe':'2′OMe', '2F':'2′F', DNA:'DNA', LNA:'LNA', UNA:'UNA', HNA:'HNA'};
const UI_BUILD='20261120-v18';
document.documentElement.dataset.uiBuild=UI_BUILD;
const STORE = 'modified-sirna-workspace-v1';
let state = {candidates:[],active:null,selected:[],results:{},tab:'design'};
let catalog, service, busy=false, activeJob=null, noticeTimer;
let selectedRole='passenger', selectedPosition=1;
let chartSignature='',tableSignature='',comparisonSignature='',chartController=null;
const clone = x => JSON.parse(JSON.stringify(x));
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const color = id => COLORS[Math.max(0,state.candidates.findIndex(c=>c.id===id))%COLORS.length];
const active = () => state.candidates.find(c=>c.id===state.active);
const doseKey = d => Number(d).toPrecision(12);
const newID = () => 'c-'+crypto.randomUUID().replaceAll('-','').slice(0,16);
const defaults = seq => [...seq].map(b=>[['sugar',b==='T'?'DNA':'RNA']]);
const entries = () => catalog?.entries || [];
const entryFor = (k,v) => entries().find(e=>e.kind===k&&e.value===v);

function notify(message,error=false){
 clearTimeout(noticeTimer);$('notice').hidden=false;$('notice').className='notice'+(error?' error':'');$('notice').textContent=message;
 if(!error)noticeTimer=setTimeout(()=>$('notice').hidden=true,8000);
}
async function api(path,body){
 const response=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const data=await response.json();if(!response.ok)throw Error(data.error||'Request failed.');return data;
}
function persist(){
 if(!workspaceReady||!hasWorkspace)return;
 state.doseSettings={min:$('dose-min').value,max:$('dose-max').value,points:$('dose-points').value,mode:$('dose-mode').value,custom:$('custom-doses').value,single:$('single-dose').value,focus:$('comparison-dose').value,singleExact:readDoseField('single-dose'),focusExact:readDoseField('comparison-dose')};
 try{localStorage.setItem(STORE,JSON.stringify(state));}catch{notify('Browser storage is full. Export inputs to keep this workspace.',true);}
}
function restoreDoseSettings(){
 const s=state.doseSettings;if(!s)return;
 for(const [id,key] of [['dose-min','min'],['dose-max','max'],['dose-points','points'],['custom-doses','custom'],['single-dose','single']])if(typeof s[key]==='string')$(id).value=s[key];
 $('dose-mode').value=(s.mode||s.source)==='custom'?'custom':'range';
 writeDoseField('single-dose',Number.isFinite(s.singleExact)?s.singleExact:Number($('single-dose').value));
 writeDoseField('comparison-dose',Number.isFinite(s.focusExact)?s.focusExact:Number(typeof s.focus==='string'?s.focus:$('single-dose').value));
}
function markEdited(c){
 c.revision=(c.revision||0)+1;c.unsaved=true;delete state.results[c.id];persist();renderCandidates();renderPrediction();renderExplorer();renderCompare();renderExplorationBuilder();renderExploration();
 $('saved-state').textContent='Unsaved changes';$('saved-state').className='unsaved';
}
function point(c,d){
 const r=state.results[c.id];if(c.unsaved||!r||r.revision!==c.revision||r.model_version!==service?.model_version)return null;
 return r.points.find(p=>doseKey(p.dose)===doseKey(d))||null;
}
function currentResult(c){const r=state.results[c.id];return r&&r.revision===c.revision&&!c.unsaved&&r.model_version===service?.model_version?r:null;}
// Published APOC3 example, kept separate from personal candidates and live predictions.
const sample = JSON.parse($('apoc3-snapshot').textContent);
const matchedPairs = [['A','C','guide8'], ['B','D','guide8'], ['A','B','passenger17'], ['C','D','passenger17']];
const sampleById = id => sample.candidates.find(candidate => candidate.id === id);
const chemistryName = value => ({'2OMe':'2′OMe','2F':'2′F'}[value] || value);
let sampleView = 'ranking';
let workspaceReady = false;
let hasWorkspace = false;
const pages = ['home','example','design','results'];

function rankingsAt(index) {
 const reference = sampleById('A').values[index];
 const rows = [...sample.candidates].sort((a,b)=>b.values[index]-a.values[index]);
 return '<table class="rank-table"><thead><tr><th scope="col">Rank</th><th scope="col">Candidate</th><th scope="col">Inhibition</th><th scope="col">Δ vs. si6 (pp)</th></tr></thead><tbody>'+
  rows.map((c,i)=>'<tr><td>'+(i+1)+'</td><th scope="row">'+esc(c.name)+'</th><td>'+c.values[index].toFixed(1)+'%</td><td>'+formatDifference(c.values[index]-reference)+'</td></tr>').join('')+'</tbody></table>';
}

function sampleChart(index,focusId) {
 const doses=sample.doses, W=660, H=258, L=50, R=18, T=15, B=44;
 const low=Math.log10(doses[0]), high=Math.log10(doses[doses.length-1]);
 const x=d=>L+(Math.log10(d)-low)/(high-low)*(W-L-R), y=v=>T+(100-v)/100*(H-T-B);
 const bottom=H-B, dashes=['','6 3','2 3','8 3 2 3'];
 let svg='<svg class="example-chart" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Predicted inhibition by query dose on a logarithmic dose axis"><g font-size="12" fill="#475361">';
 for(const v of [0,25,50,75,100]){
  svg+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+y(v)+'" y2="'+y(v)+'" stroke="#e1e3e8"/><text x="'+(L-8)+'" y="'+(y(v)+4)+'" text-anchor="end">'+v+'%</text>';
 }
 for(const val of [.001,.01,.1,1,10]) svg+='<text x="'+x(val)+'" y="'+(bottom+20)+'" text-anchor="middle">'+formatDose(val)+'</text>';
 svg+='<text x="'+((L+W-R)/2)+'" y="'+(H-3)+'" text-anchor="middle">Dose (nM, log scale)</text><line x1="'+x(doses[index])+'" x2="'+x(doses[index])+'" y1="'+T+'" y2="'+bottom+'" stroke="#756885" stroke-dasharray="4 4"/>';
 const series=sample.candidates.filter(c=>c.id!==focusId).concat(sampleById(focusId));
 for(const c of series){
  const i=sample.candidates.indexOf(c),focus=c.id===focusId;
  const points=doses.map((dose,j)=>x(dose).toFixed(2)+','+y(c.values[j]).toFixed(2)).join(' ');
  svg+='<polyline fill="none" stroke="'+COLORS[i]+'" opacity="'+(focus?1:.52)+'" stroke-width="'+(focus?2.8:1.7)+'" stroke-dasharray="'+dashes[i]+'" points="'+points+'"/>';
  svg+=markerSVG(i,x(doses[index]),y(c.values[index]),focus?4.7:3.2,'stroke="'+COLORS[i]+'" stroke-width="1.8"');
 }
 return svg+'</g></svg>';
}

function renderSample() {
 const index=Number($('example-dose').value),focus=$('example-focus').value;
 for(const view of ['ranking','curves','modification']) $('example-'+view+'-pane').hidden=view!==sampleView;
 document.querySelectorAll('[data-example-view]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.exampleView===sampleView)));
 if(sampleView==='ranking'){
  $('example-ranking').innerHTML=rankingsAt(index);
 }else if(sampleView==='curves'){
  $('example-plot').innerHTML=sampleChart(index,focus);
  $('example-curve-values').innerHTML=sample.candidates.map((c,i)=>'<span><i style="background:'+COLORS[i]+'"></i>'+esc(c.name)+' <strong>'+c.values[index].toFixed(1)+'%</strong></span>').join('');
 }else{
  const [refId,varId,site]=matchedPairs[Number($('example-pair').value)], ref=sampleById(refId), variant=sampleById(varId);
  const where=site==='guide8'?'Guide position 8':'Passenger position 17';
  const delta=variant.values[index]-ref.values[index];
  const card=(c,title)=>'<div><small>'+title+'</small><strong>'+esc(c.name)+'</strong><span>'+chemistryName(c[site])+'</span><b>'+c.values[index].toFixed(1)+'%</b></div>';
  $('example-pair-result').innerHTML='<p>'+where+' · '+chemistryName(ref[site])+' → '+chemistryName(variant[site])+'</p><div class="example-pair-grid">'+card(ref,'Reference')+card(variant,'Variant')+'</div><p class="example-difference"><strong>'+formatDifference(delta)+' pp</strong> predicted difference at '+formatDose(sample.doses[index])+' nM (variant − reference).</p>';
 }
}

function setupSample() {
 $('example-dose').innerHTML=sample.doses.map((d,i)=>'<option value="'+i+'">'+formatDose(d)+'</option>').join('');
 $('example-dose').value=String(sample.defaultIndex);
 $('example-focus').innerHTML=sample.candidates.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+'</option>').join('');
 $('example-pair').innerHTML=matchedPairs.map(([r,v],i)=>'<option value="'+i+'">'+esc(sampleById(r).name)+' → '+esc(sampleById(v).name)+'</option>').join('');
 for(const id of ['example-dose','example-focus','example-pair']) $(id).addEventListener('change',renderSample);
 document.querySelectorAll('[data-example-view]').forEach(b=>b.addEventListener('click',()=>{sampleView=b.dataset.exampleView;renderSample();}));
}

function displayPage(page) {
 const workspace=page==='design'||page==='results';
 for(const name of pages)$('view-'+name).hidden=name!==page;
 document.body.dataset.page=page;
 $('site-editor').hidden=page!=='results'||location.hash!=='#site-comparison';
 document.querySelectorAll('[data-tab]').forEach(link=>{
  const selected=link.dataset.tab===(page==='example'?'home':page);
  link.classList.toggle('active',selected);
  if(selected)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
 });
 if(workspace){
  state.tab=page;
  if(workspaceReady){
   hasWorkspace=true;renderExplorer();renderCompare();persist();
   if(page==='results')chartController?.refresh();
  }
 }else if(page==='example')renderSample();
 const start=$('home-start');
 start.firstChild.textContent=hasWorkspace?'Resume workspace ':'Start prediction ';
 start.setAttribute('href',hasWorkspace&&state.tab==='results'?'#results':'#design');
}

function locationPage(){
 const value=location.hash.slice(1);
 if(value==='off-target'||value==='toxicity')return 'design';
 if(value==='dose-response'||value==='site-comparison')return 'results';
 if(value==='single-site')return state.explorations?.length?'results':'design';
 return pages.includes(value)?value:'home';
}
function followLocation() {
 const route=location.hash.slice(1);
 displayPage(locationPage());
 if(!workspaceReady)return;
 if(route==='off-target'||route==='toxicity'){
  openReview(route==='off-target'?'sequence':'viability');
 }else if(route==='dose-response'||route==='site-comparison'){
  setResultsView('curves');persist();
  if(route==='site-comparison')openSiteEditor();
 }else if(route==='single-site'){
  if(state.explorations?.length){setResultsView('modifications');persist();}
  else{
   $('explore-builder').open=true;
   renderExplorationBuilder();
   $('explore-builder').scrollIntoView({block:'start'});
  }
 }
}
function showTab(page) {
 if(!pages.includes(page))return;
 if(location.hash!=='#'+page)history.pushState(null,'','#'+page);
 displayPage(page);
}

function setResultsView(view){
 state.resultsView=['curves','table','modifications'].includes(view)?view:'curves';
 if(state.resultsView==='modifications'&&!state.explorations?.length)state.resultsView='curves';
 $('results-curves').hidden=state.resultsView!=='curves';$('results-table-panel').hidden=state.resultsView!=='table';
 $('results-modifications').hidden=state.resultsView!=='modifications';
 $('view-results').classList.toggle('modification-mode',state.resultsView==='modifications');
 $('results-data-title').textContent=state.resultsView==='modifications'?'Modification differences':'Dose response';
 $('modifications-tab').hidden=!state.explorations?.length;
 $('export-dose-csv').hidden=state.resultsView==='modifications';
 document.querySelectorAll('[data-results-view]').forEach(b=>{const selected=b.dataset.resultsView===state.resultsView;b.classList.toggle('active',selected);b.setAttribute('aria-pressed',String(selected));});
 $('save-dose-figure').hidden=state.resultsView!=='curves';
 if(state.resultsView==='table')scrollToSelectedDose();else chartController?.refresh();
}
function siteSignature(c,role,i){
 return JSON.stringify([c[role].sequence[i]||'',(c[role].components[i]||[]).filter(p=>p[0]!=='base').map(p=>p.join(':')).sort()]);
}
function varyingSites(candidates=state.candidates){
 if(candidates.length<2)return [];
 const sites=[];for(const role of ['guide','passenger']){
  const n=Math.max(...candidates.map(c=>c[role].sequence.length));
  for(let i=0;i<n;i++)if(new Set(candidates.map(c=>siteSignature(c,role,i))).size>1)sites.push({role,i});
 }return sites;
}
function siteLabel(c,{role,i}){
 if(!c[role].sequence[i])return 'Absent';
 const labels=(c[role].components[i]||[]).filter(p=>p[0]!=='base').map(([kind,value])=>SUGAR_LABELS[value]||(value==='PS_5prime'?`PS ${i}–${i+1}`:entryFor(kind,value)?.label||value));
 if(new Set(state.candidates.map(c=>c[role].sequence[i])).size>1)labels.unshift(c[role].sequence[i]);
 return labels.join(' + ')||'RNA';
}
function differenceBadges(c,sites,limit=4){
 const render=site=>`<span class="difference-badge" data-role="${site.role}" data-position="${site.i+1}"><span>${site.role==='guide'?'Guide':'Passenger'} ${site.i+1}</span><strong>${esc(siteLabel(c,site))}</strong></span>`;
 return sites.slice(0,limit).map(render).join('')+(sites.length>limit?`<span class="difference-count" title="${esc(sites.slice(limit).map(s=>`${s.role} ${s.i+1}: ${siteLabel(c,s)}`).join('; '))}">+${sites.length-limit} sites</span>`:'');
}
function renderCandidates(){
 const sites=varyingSites();
 $('candidate-list').innerHTML=state.candidates.map(c=>`<button class="candidate-chip ${c.id===state.active?'active':''}" data-id="${esc(c.id)}" style="--candidate-color:${color(c.id)}"><span class="candidate-dot"></span><span class="candidate-chip-content"><span class="name">${esc(c.name||'Untitled candidate')}</span><span class="candidate-differences">${differenceBadges(c,sites,2)}</span><small>${c.unsaved?'Unsaved changes':currentResult(c)?'Prediction available':'Ready to predict'}</small></span></button>`).join('');
 $('candidate-list').querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{state.active=b.dataset.id;selectedPosition=1;renderEditor();renderCandidates();persist();}));
}
function renderEditor(){
 updateReview();
 const c=active();if(!c)return;
 $('candidate-name').value=c.name||'';$('guide-sequence').value=c.guide.sequence;$('passenger-sequence').value=c.passenger.sequence;
 $('saved-state').textContent=c.unsaved?'Unsaved changes':'Saved';$('saved-state').className=c.unsaved?'unsaved':'';
 selectedPosition=Math.min(Math.max(1,selectedPosition),Math.max(1,c[selectedRole].sequence.length));
 $('mod-strand').value=selectedRole;$('mod-positions').value=selectedPosition;
 renderDuplex();renderModOptions();renderPrediction();renderCoverage();
}
function siteChemistry(parts,i){
 const labels=[];
 for(const [kind,value] of parts){
  if(kind==='base'&&value==='T')continue;
  const entry=entryFor(kind,value);
  if(kind==='backbone'&&value==='PS_5prime')labels.push(`Backbone: PS bond ${i}–${i+1}`);
  else if(kind==='backbone'&&value==='PS')labels.push('Backbone: PS (site annotation)');
  else labels.push(`${entry?.group||kind}: ${SUGAR_LABELS[value]||entry?.label.split(' · ')[0]||value}`);
 }
 return labels.join(' · ');
}
function renderDuplex(){
 const c=active();if(!c)return;
 const different=new Set(varyingSites().map(s=>s.role+':'+s.i));
 for(const role of ['guide','passenger'])$(role+'-length').textContent=c[role].sequence.length+' nt';
 $('duplex').innerHTML=['guide','passenger'].map(role=>`<div class="strand-row"><span class="strand-tag" title="${role}">${role==='guide'?'G':'P'}</span>${[...c[role].sequence].map((base,i)=>{
  const parts=c[role].components[i]||[];const sugar=parts.find(p=>p[0]==='sugar')?.[1]||'RNA';
  const ps=parts.some(p=>p[0]==='backbone'&&p[1]==='PS_5prime');const psPos=parts.some(p=>p[0]==='backbone'&&p[1]==='PS');const term=parts.some(p=>p[0]==='terminal');
  const baseModified=parts.some(([kind,value])=>entryFor(kind,value)?.group==='Base');
  const label=`${role} ${i+1}, ${base} · ${siteChemistry(parts,i)}`;
  const differs=different.has(role+':'+i);
  const selected=role===selectedRole&&i+1===selectedPosition;
  return `<div class="nucleotide-wrap"><span class="nt-position ${differs?'variable-position':''}">${differs||i===0||(i+1)%5===0||i===c[role].sequence.length-1?i+1:''}</span><button class="nucleotide ${sugar!=='RNA'?'modified-sugar':''} ${selected?'selected':''} ${differs?'variable-site':''}" data-role="${role}" data-pos="${i+1}" aria-pressed="${selected}" title="${esc(label)}${differs?' · differs across candidates':''}" aria-label="${esc(label)}">${esc(base)}${ps?'<span class="ps-before" aria-hidden="true"></span>':''}${psPos?'<span class="ps-position" aria-hidden="true"></span>':''}${baseModified?'<span class="base-marker" aria-hidden="true"></span>':''}${term?'<span class="terminal-marker" aria-hidden="true"></span>':''}</button></div>`;
 }).join('')}</div>`).join('');
 $('duplex').querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{
  selectedRole=b.dataset.role;selectedPosition=Number(b.dataset.pos);
  const keepFocus=document.activeElement===b;
  $('mod-strand').value=selectedRole;$('mod-positions').value=selectedPosition;
  renderDuplex();renderModOptions();
  if(keepFocus)$('duplex').querySelector('[aria-pressed="true"]').focus({preventScroll:true});
 }));
 const base=c[selectedRole].sequence[selectedPosition-1];
 $('selected-position').textContent=base?`Selected: ${selectedRole} ${selectedPosition} · ${base}`:'Select a nucleotide';
 const parts=c[selectedRole].components[selectedPosition-1]||[];
 $('selected-chemistry').textContent=base?`${selectedRole==='guide'?'Guide':'Passenger'} ${selectedPosition} · ${base}  |  ${siteChemistry(parts,selectedPosition-1)}`:'';
 $('selected-chemistry').hidden=!base;
}
function renderModOptions(){
 if(!catalog||!active())return;
 const group=$('mod-category').value,search=$('mod-search').value.trim().toLowerCase();
 const choices=entries().filter(e=>e.group===group&&(!search||`${e.id} ${e.label}`.toLowerCase().includes(search)));
 const parts=active()[selectedRole].components[selectedPosition-1]||[];
 const current=choices.find(e=>parts.some(p=>p[0]===e.kind&&p[1]===e.value))?.id;
 $('mod-type').innerHTML=(group!=='Sugar'?'<option value="">None / standard</option>':'')+choices.map(e=>`<option value="${esc(e.id)}" ${e.enabled?'':'disabled'}>${esc(e.label)}${e.enabled?'':' · unavailable'}</option>`).join('');
 if(current)$('mod-type').value=current;
 renderModDescription();
}
function renderModDescription(){
 const e=entries().find(e=>e.id===$('mod-type').value);let message=e?.partial||e?.reason||'';
 if(e?.id==='PS_5prime')message='Positions identify the nucleotide AFTER each bond (2 means the 1–2 bond). Directed-category coverage is partial.';
 if(e?.group==='Terminal')message='Apply at position 1 only. '+(e.partial||'');
 if(e?.group==='Base')message=`Compatible base: ${e.allowed_bases}. Sugar and backbone annotations are preserved.`;
 $('mod-description').textContent=message;$('mod-description').hidden=!message;$('apply-modification').disabled=!active()||Boolean(e&&!e.enabled)||($('mod-category').value==='Sugar'&&!e);
}
function positions(text,length){
 const result=new Set();for(const token of text.replaceAll('–','-').split(',')){
  if(!/^\s*\d+(?:\s*-\s*\d+)?\s*$/.test(token))throw Error('Use positions such as 1,3–5.');
  const nums=token.split('-').map(Number),start=nums[0],end=nums.at(-1);
  if(start<1||end<start||end>length)throw Error(`Positions must be within 1–${length}.`);
  for(let i=start;i<=end;i++)result.add(i);
 }return [...result];
}
async function applyModification(){
 try{
  const c=active(),before=c.revision,trial=clone(c),group=$('mod-category').value,e=entries().find(e=>e.id===$('mod-type').value);
  const indices=positions($('mod-positions').value,c[selectedRole].sequence.length);
  for(const p of indices){
   let parts=trial[selectedRole].components[p-1].filter(part=>{const old=entryFor(...part);return old?.group!==group;});
   if(e)parts.push([e.kind,e.value]);
   trial[selectedRole].components[p-1]=parts;
  }
  const validated=await api('/api/validate',{candidates:[trial],doses_nM:[0.1]});
  if(!state.candidates.includes(c)||c.revision!==before)throw Error('Input changed while applying chemistry. Select the positions and apply again.');
  const revised=validated.candidates[0];c.guide=revised.guide;c.passenger=revised.passenger;
  selectedPosition=indices[0];markEdited(c);renderDuplex();renderModOptions();renderCoverage();notify(`Updated ${indices.length} position${indices.length===1?'':'s'} on the ${selectedRole}. Save or run prediction to continue.`);
 }catch(e){notify(e.message,true);}
}
function renderCoverage(){
 const c=active();if(!c)return;const messages=[];
 for(const role of ['guide','passenger']){
  const groups={};c[role].components.forEach((parts,i)=>parts.forEach(p=>{const e=entryFor(...p);if(e?.partial)(groups[e.id]??=[]).push(i+1);}));
  for(const [id,ps] of Object.entries(groups)){const e=entries().find(e=>e.id===id);messages.push(`${role} ${ps.join(', ')}: ${e.partial}`);}
 }
 const opened=$('input-coverage').querySelector('details')?.open||false;
 $('input-coverage').hidden=!messages.length;$('input-coverage').innerHTML=`<details ${opened?'open':''}><summary>Partial chemistry coverage · view details</summary>${messages.map(m=>`<p>${esc(m)}</p>`).join('')}</details>`;
}
async function saveCandidate(silent=false){
 const c=active();if(!c)return false;
 try{
  const before=c.revision;const data=await api('/api/validate',{candidates:[c],doses_nM:[0.1]});
  if(c.revision!==before)throw Error('Input changed during validation; save again.');
  Object.assign(c,data.candidates[0],{unsaved:false});persist();renderEditor();renderCandidates();renderExplorer();renderCompare();
  if(!silent)notify('Candidate saved.');return true;
 }catch(e){notify(e.message,true);return false;}
}
function editSequence(role,text){
 const c=active(),seq=text.replace(/\s/g,'').toUpperCase();if(seq===c[role].sequence)return;
 const before=c[role];const parts=[...seq].map((b,i)=>before.sequence[i]===b?clone(before.components[i]||defaults(b)[0]):defaults(b)[0]);
 c[role]={sequence:seq,components:parts,annotation_states:Array(seq.length).fill('source_annotation')};
 markEdited(c);selectedPosition=Math.min(selectedPosition,Math.max(seq.length,1));renderDuplex();renderModOptions();renderCoverage();
}
function newCandidate(){
 if(state.candidates.length>=64)return notify('This workspace supports up to 64 candidates.',true);
 const id=newID();state.candidates.push({id,name:`Candidate ${state.candidates.length+1}`,revision:0,unsaved:true,guide:{sequence:'',components:[]},passenger:{sequence:'',components:[]}});
 state.active=id;state.selected.push(id);selectedPosition=1;renderAll();persist();$('candidate-name').focus();
}
function duplicateCandidate(){
 const c=active();if(!c||state.candidates.length>=64)return;
 const duplicate=clone(c);duplicate.id=newID();duplicate.name=c.name+' copy';duplicate.revision=0;duplicate.unsaved=true;
 state.candidates.push(duplicate);state.selected.push(duplicate.id);state.active=duplicate.id;renderAll();persist();notify('Copied sequence and chemistry. Predictions will be calculated for this candidate when requested.');
}
function removeCandidate(){
 const c=active();if(!c)return;
 state.candidates=state.candidates.filter(x=>x.id!==c.id);state.selected=state.selected.filter(id=>id!==c.id);delete state.results[c.id];state.active=state.candidates[0]?.id;
 if(!state.active)newCandidate();else{renderAll();persist();}
}
async function loadExample(initial=false){
 try{
  const data=await api('/api/example');
  if(!initial&&state.candidates.some(c=>c.unsaved)&&!window.confirm('Replace this workspace with the four APOC3 examples? Export inputs first if you need to keep them.'))return;
  if(!initial&&state.candidates.some(c=>!['A','B','C','D'].includes(c.id))&&!window.confirm('Replace the current candidate list with the example project?'))return;
 state.candidates=data.candidates.map(c=>({...c,unsaved:false}));state.active=state.candidates[0].id;state.selected=state.candidates.map(c=>c.id);state.compareIds=state.selected.slice(0,4);state.referenceId=state.compareIds[0];state.results={};state.explorations=[];state.activeExploration=null;state.exploreDraft=null;renderAll();persist();
  if(!initial)notify('Loaded four APOC3 inputs. Run prediction or a dose sweep to calculate fresh outputs.');
 }catch(e){notify(e.message,true);}
}
function requestedDose(){const d=readDoseField('single-dose');if(!Number.isFinite(d)||d<1e-6||d>1e6)throw Error('Enter a positive dose between 0.000001 and 1000000 nM.');return d;}
function sweepGrid(){
 const lo=Number($('dose-min').value),hi=Number($('dose-max').value),n=Number($('dose-points').value);
 if(!Number.isFinite(lo)||!Number.isFinite(hi)||lo<1e-6||hi>1e6||hi<=lo||!Number.isInteger(n)||n<2||n>101)throw Error('Set an increasing positive dose range and 2–101 points.');
 return Array.from({length:n},(_,i)=>10**(Math.log10(lo)+(Math.log10(hi)-Math.log10(lo))*i/(n-1)));
}
function resultDoses(){
 if($('dose-mode').value==='range')return sweepGrid();
 const tokens=$('custom-doses').value.split(',');if(!tokens.length||tokens.some(t=>!t.trim()))throw Error('Enter comma-separated positive doses.');
 const ds=[...new Set(tokens.map(Number))].sort((a,b)=>a-b);
 if(ds.length>101||ds.some(x=>!Number.isFinite(x)||x<1e-6||x>1e6))throw Error('Use 1–101 positive doses between 0.000001 and 1000000 nM.');return ds;
}
function comparisonDose(){const d=readDoseField('comparison-dose');if(!Number.isFinite(d)||d<1e-6||d>1e6)throw Error('Enter a comparison dose between 0.000001 and 1000000 nM.');return d;}
function comparisonCandidates(){return selectedCandidates().filter(c=>(state.compareIds||[]).includes(c.id));}
function ensureComparisonSelection(){
 const pool=selectedCandidates();
 if(!Array.isArray(state.compareIds))state.compareIds=pool.slice(0,4).map(c=>c.id);
 state.compareIds=state.compareIds.filter(id=>pool.some(c=>c.id===id)).slice(0,4);
 if(!state.compareIds.includes(state.referenceId))state.referenceId=state.compareIds[0]||null;
}
function chooseDose(d,{scroll=false,syncChart=true}={}){
 writeDoseField('comparison-dose',d);writeDoseField('single-dose',d);state.pinnedDose=d;
 if(syncChart)chartController?.select(d);
 renderPrediction();renderResultTable();renderCompare();persist();
 if(scroll)$('dose-comparison').scrollIntoView({block:'start',behavior:'smooth'});
}
function selectedCandidates(){return state.candidates.filter(c=>state.selected.includes(c.id));}
function renderPrediction(){
 const c=active();if(!c)return;let d;try{d=requestedDose();}catch{d=NaN;}
 const p=point(c,d),r=currentResult(c);$('prediction-name').textContent=c.name||'Untitled candidate';
 $('prediction-value').textContent=p?`${p.value.toFixed(1)}%`:'—';$('prediction-state').textContent=p?'COMPUTED':c.unsaved?'INPUT CHANGED':'NOT RUN';
 const ws=p?r.warnings:[],opened=$('prediction-warnings').querySelector('details')?.open||false;
 $('prediction-warnings').hidden=!ws.length;$('prediction-warnings').innerHTML=`<details ${opened?'open':''}><summary>Coverage notes (${ws.length})</summary>${ws.map(w=>`<p>${esc(w.message)}</p>`).join('')}</details>`;
 updateButtons();
}
function updateButtons(){
 for(const id of ['run-prediction','run-sweep','run-comparison'])$(id).disabled=busy||service?.status!=='ready';
 let validGrid=true,validDose=true;try{resultDoses();}catch{validGrid=false;}try{comparisonDose();}catch{validDose=false;}
 $('run-sweep').disabled||=!validGrid||!selectedCandidates().length;
 const count=comparisonCandidates().length;$('run-comparison').disabled||=!validDose||count<2||count>4;
 $('site-run').disabled=busy||sitePending||service?.status!=='ready';
 if($('run-exploration'))$('run-exploration').disabled||=busy||service?.status!=='ready';
}
async function predict(which,doses){
 if(busy)return;
 if(!which.length)return notify('Select at least one candidate.',true);
 busy=true;updateButtons();
 try{
  if(which.some(c=>c.id===state.active&&c.unsaved)&&!(await saveCandidate(true)))return;
  const current=which.map(c=>state.candidates.find(x=>x.id===c.id)).filter(Boolean);
  const normalized=await api('/api/validate',{candidates:current,doses_nM:doses});
  for(const c of normalized.candidates){const live=state.candidates.find(x=>x.id===c.id);if(!live||live.revision!==c.revision)throw Error('Inputs changed during validation. Run again.');Object.assign(live,c,{unsaved:false});}
  busy=true;updateButtons();$('job-progress').hidden=false;$('job-message').textContent='Submitting CPU prediction…';$('progress-bar').value=0;$('job-percent').textContent='0%';
  const response=await api('/api/predict',normalized);activeJob=response.job_id;persist();await pollJob(response.job_id);return response.job_id;
 }catch(e){notify(e.message,true);}finally{busy=false;activeJob=null;$('job-progress').hidden=true;renderAll(false);persist();}
}
async function pollJob(id){
 for(;;){
  await new Promise(r=>setTimeout(r,700));const job=await api('/api/jobs/'+id);
  $('job-message').textContent=job.message||job.status;$('progress-bar').value=job.progress;$('job-percent').textContent=job.progress+'%';
  if(job.status==='failed')throw Error(job.error||'Prediction failed.');
  if(job.status==='complete'){
   let applied=0,stale=0;const at=new Date().toISOString();
   for(const row of job.result.candidates){
    const c=state.candidates.find(c=>c.id===row.id);if(!c||c.revision!==row.revision||c.unsaved){stale++;continue;}
    const old=currentResult(c);const map=new Map((old?.points||[]).map(p=>[doseKey(p.dose),p]));
    job.result.doses_nM.forEach((d,i)=>map.set(doseKey(d),{dose:d,value:row.predictions_pct[i],at,job_id:id,seeds:row.seed_predictions_pct?Object.fromEntries(Object.entries(row.seed_predictions_pct).map(([s,v])=>[s,v[i]])):null}));
    state.results[c.id]={revision:c.revision,input_hash:row.input_hash,model_version:job.result.model_version,source:job.result.source,warnings:row.warnings,points:[...map.values()].sort((a,b)=>a.dose-b.dose)};applied++;
   }
   notify(`${applied} candidate${applied===1?'':'s'} updated (${job.result.seconds.toFixed(1)} s).${stale?' Changed inputs were skipped; run them again.':''}`);return;
  }
 }
}
function setSelected(id,checked){state.selected=checked?[...new Set([...state.selected,id])]:state.selected.filter(x=>x!==id);persist();renderExplorer();renderCompare();}
function renderExplorer(){
 updateReview();
 if(!catalog)return;let grid=[],error='';try{grid=resultDoses();}catch(e){error=e.message;}
 $('range-controls').hidden=$('dose-mode').value!=='range';$('custom-dose-control').hidden=$('dose-mode').value!=='custom';
 $('dose-candidates').innerHTML=state.candidates.map(c=>{
  const complete=grid.length&&grid.every(d=>point(c,d));return `<label class="selection-row"><input type="checkbox" data-id="${esc(c.id)}" ${state.selected.includes(c.id)?'checked':''}><span class="candidate-dot" style="--candidate-color:${color(c.id)}"></span><span class="selection-label">${esc(c.name||'Untitled')}<small>${c.unsaved?'Unsaved inputs':complete?'Results ready':'Not yet calculated'}</small></span></label>`;
 }).join('');
 $('dose-candidates').querySelectorAll('input').forEach(e=>e.addEventListener('change',()=>setSelected(e.dataset.id,e.checked)));
 ensureComparisonSelection();syncChartControls();
 const shown=selectedCandidates().filter(c=>grid.length&&grid.every(d=>point(c,d)));
 $('sweep-status').textContent=grid.length?`${grid.length} doses · ${shown.length}/${selectedCandidates().length} selected candidates ready`:error;
 drawChart(shown,grid);renderResultTable();setResultsView(state.resultsView||'curves');$('save-dose-figure').disabled=!$('response-svg');$('export-dose-csv').disabled=!shown.length;updateButtons();
}
function formatDifference(v){const rounded=Number(v.toFixed(1));return (rounded>0?'+':'')+rounded.toFixed(1);}
function readDoseField(id){const e=$(id);return e.value===e.dataset.displayDose&&e.dataset.exactDose!==undefined?Number(e.dataset.exactDose):Number(e.value);}
function writeDoseField(id,d){const e=$(id);if(!Number.isFinite(d))return;e.value=formatDose(d);e.dataset.displayDose=e.value;e.dataset.exactDose=String(d);}
function forgetExactDose(id){delete $(id).dataset.displayDose;delete $(id).dataset.exactDose;}
function setChartCandidate(id){state.chartCandidate=id;renderExplorer();persist();}
function syncChartControls(){
 const pool=selectedCandidates(),cs=comparisonCandidates();
 if(state.chartLayoutVersion!==2){state.chartMetric='both';state.chartLayoutVersion=2;}
 state.chartMetric=['both','difference','inhibition'].includes(state.chartMetric)?state.chartMetric:'both';
 if(state.chartCandidate!==''&&!pool.some(c=>c.id===state.chartCandidate))state.chartCandidate=pool.some(c=>c.id===state.active)?state.active:(pool[0]?.id||'');
 $('chart-metric').value=state.chartMetric;
 $('chart-candidate').innerHTML='<option value="">All candidates</option>'+pool.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');$('chart-candidate').value=state.chartCandidate;
 $('chart-reference').innerHTML=cs.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');$('chart-reference').value=state.referenceId||'';
 $('chart-reference-control').hidden=state.chartMetric==='inhibition';$('export-delta-csv').hidden=state.chartMetric==='inhibition';
 let ds=[];try{ds=resultDoses();}catch{}
 const ref=cs.find(c=>c.id===state.referenceId);
 $('export-delta-csv').disabled=!ref||!ds.length||!ds.every(d=>point(ref,d))||!pool.some(c=>c.id!==ref.id&&ds.every(d=>point(c,d)));
}
function markerSVG(i,px,py,r,attrs=''){
 const common=`fill="white" ${attrs}`;
 if(i%4===1)return `<rect x="${px-r}" y="${py-r}" width="${r*2}" height="${r*2}" ${common}/>`;
 if(i%4===2)return `<path d="M ${px} ${py-r*1.2} L ${px+r*1.1} ${py+r} L ${px-r*1.1} ${py+r} Z" ${common}/>`;
 if(i%4===3)return `<path d="M ${px} ${py-r*1.3} L ${px+r*1.1} ${py} L ${px} ${py+r*1.3} L ${px-r*1.1} ${py} Z" ${common}/>`;
 return `<circle cx="${px}" cy="${py}" r="${r}" ${common}/>`;
}
function drawChart(candidates,grid){
 const ref=state.candidates.find(c=>c.id===state.referenceId),compact=window.innerWidth<=800,both=state.chartMetric==='both';
 const signature=JSON.stringify([grid,state.chartMetric,state.referenceId,state.chartCandidate,compact,ref?.revision,ref?.unsaved,candidates.map(c=>[c.id,c.name,c.revision,color(c.id),grid.map(d=>point(c,d)?.value)])]);
 if(signature===chartSignature)return;chartSignature=signature;chartController=null;
 if(!candidates.length){$('dose-chart').innerHTML='<div class="empty-state"><strong>Explore the dose response</strong>Select candidates and a dose grid,<br>then run predictions.</div>';$('dose-legend').innerHTML='';return;}
 const referenceReady=ref&&grid.every(d=>point(ref,d));
 const missing='<div class="empty-state"><strong>Reference predictions required</strong>Calculate the reference candidate at every dose<br>to view predicted differences.</div>';
 if(state.chartMetric==='difference'&&!referenceReady){$('dose-chart').innerHTML=missing;$('dose-legend').innerHTML='';return;}
 const configs=[],dashes=['','8 4','9 3 2 3','2 4'];
 function makePlot(isDelta,prefix){
  const valueAt=(c,d)=>point(c,d).value-(isDelta?point(ref,d).value:0);
  const bound=isDelta?Math.max(5,Math.ceil(Math.max(...candidates.flatMap(c=>grid.map(d=>Math.abs(valueAt(c,d)))))/5)*5):100;
  const ymin=isDelta?-bound:0,ymax=bound;
  const W=compact?450:both?520:860,H=compact?345:both?370:435,pad={l:65,r:candidates.length<=8?96:26,t:23,b:60},bottom=H-pad.b;
  const lo=Math.log10(grid[0])-(grid.length===1?.5:0),hi=Math.log10(grid.at(-1))+(grid.length===1?.5:0);
  const x=d=>pad.l+(Math.log10(d)-lo)/(hi-lo)*(W-pad.l-pad.r),y=v=>bottom-(v-ymin)/(ymax-ymin)*(bottom-pad.t);
  const ids=prefix?{svg:'difference-svg',hit:'difference-hit-area',focus:'difference-focus'}:{svg:'response-svg',hit:'dose-hit-area',focus:'chart-focus'};
  const ylabel=isDelta?'Predicted difference (pp)':'Predicted inhibition (%)';
  let svg=`<svg id="${ids.svg}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" data-metric="${isDelta?'difference':'inhibition'}" data-reference="${esc(state.referenceId||'')}" data-y-min="${ymin}" data-y-max="${ymax}" role="img" aria-label="${ylabel} versus dose" style="background:white;font-family:Arial,sans-serif"><title>Modified siRNA — ${ylabel}</title><desc>${esc(candidates.map(c=>c.name).join(', '))}. Mean of 15 frozen models; not measured inhibition.${isDelta?' Difference = candidate minus '+esc(ref.name)+'. Small differences are not validated improvements.':''}</desc>`;
  for(const t of isDelta?[-bound,-bound/2,0,bound/2,bound]:[0,25,50,75,100])svg+=`<line x1="${pad.l}" y1="${y(t)}" x2="${W-pad.r}" y2="${y(t)}" stroke="${isDelta&&t===0?'#9da9b8':'#d8dfe6'}" stroke-dasharray="${isDelta&&t===0?'5 3':''}"/><text x="${pad.l-8}" y="${y(t)+4}" text-anchor="end" font-size="13" fill="#536375">${isDelta?formatDifference(t):t}</text>`;
  let ticks=[];for(let e=Math.ceil(lo);e<=Math.floor(hi);e++)ticks.push(10**e);if(ticks.length<2)ticks=[...new Set([grid[0],grid.at(-1)])];if(ticks.length>6)ticks=ticks.filter((_,i)=>i%Math.ceil(ticks.length/6)===0);
  for(const d of ticks)svg+=`<line x1="${x(d)}" x2="${x(d)}" y1="${bottom}" y2="${bottom+5}" stroke="#aeb7c3"/><text x="${x(d)}" y="${bottom+22}" text-anchor="middle" fill="#536375" font-size="12">${esc(formatDose(d))}</text>`;
  svg+=`<line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${bottom}" stroke="#c0c9d4"/><line x1="${pad.l}" y1="${bottom}" x2="${W-pad.r}" y2="${bottom}" stroke="#c0c9d4"/>`;
  const ordered=[...candidates].sort((a,b)=>Number(a.id===state.chartCandidate)-Number(b.id===state.chartCandidate));
  for(const c of ordered){
   const i=Math.max(0,state.candidates.findIndex(v=>v.id===c.id)),focused=c.id===state.chartCandidate,dimmed=state.chartCandidate&&!focused;
   const points=grid.map(d=>[x(d),y(valueAt(c,d))]);
   svg+=`<g class="curve-series" data-candidate="${esc(c.id)}" data-highlighted="${focused}" opacity="${dimmed?.55:1}"><polyline fill="none" stroke="${color(c.id)}" stroke-width="${focused?3.5:2}" stroke-dasharray="${dashes[i%4]}" points="${points.map(p=>p.map(v=>v.toFixed(3)).join(',')).join(' ')}"/>`;
   points.forEach(([px,py],j)=>{svg+=markerSVG(i,px,py,grid.length>60?1.9:2.6,`class="curve-point" data-candidate="${esc(c.id)}" data-dose-index="${j}" stroke="${color(c.id)}" stroke-width="1.2"`);});svg+='</g>';
  }
  // Separate labels with leader lines; curve coordinates remain unchanged.
  if(candidates.length<=8){
   const labels=candidates.map(c=>({c,actual:y(valueAt(c,grid.at(-1)))})).sort((a,b)=>a.actual-b.actual);
   labels.forEach((q,i)=>q.label=Math.max(q.actual,i?labels[i-1].label+16:pad.t+6));
   const overflow=Math.max(0,labels.at(-1).label-bottom+5);labels.forEach(q=>q.label-=overflow);
   for(const q of labels){const name=q.c.name.length>14?q.c.name.slice(0,13)+'…':q.c.name;
    svg+=`<path d="M ${W-pad.r} ${q.actual} L ${W-pad.r+9} ${q.label} L ${W-pad.r+14} ${q.label}" stroke="${color(q.c.id)}" fill="none" stroke-width=".8"/><text class="curve-end-label" x="${W-pad.r+18}" y="${q.label+4}" fill="#293746" font-size="11" font-weight="${q.c.id===state.chartCandidate?700:400}">${esc(name)}</text>`;
   }
  }
  svg+=`<text x="${(pad.l+W-pad.r)/2}" y="${H-10}" font-size="14" text-anchor="middle" fill="#536375">Dose (nM)</text><text transform="translate(16 ${H/2-12}) rotate(-90)" font-size="14" text-anchor="middle" fill="#536375">${ylabel}</text><g id="${ids.focus}" data-interaction="true" style="pointer-events:none"></g><rect id="${ids.hit}" data-interaction="true" x="${pad.l}" y="${pad.t}" width="${W-pad.l-pad.r}" height="${bottom-pad.t}" fill="transparent" tabindex="0" role="slider" aria-label="Dose selector. Use arrow keys to inspect evaluated doses." aria-valuemin="0" aria-valuemax="${grid.length-1}" aria-valuenow="0" aria-valuetext="${formatDose(grid[0])} nM"/></svg>`;
  configs.push({W,H,pad,x,y,bottom,valueAt,isDelta,ref,ids});return `<section class="curve-panel">${both?`<h3>${isDelta?'Difference vs reference':'Predicted inhibition'}</h3>`:''}<div class="chart-canvas">${svg}</div></section>`;
 }
 let plots=makePlot(state.chartMetric==='difference','');
 if(both)plots+=referenceReady?makePlot(true,'delta'):`<section class="curve-panel"><h3>Difference vs reference</h3>${missing}</section>`;
 const spread=Math.max(...grid.map(d=>Math.max(...candidates.map(c=>point(c,d).value))-Math.min(...candidates.map(c=>point(c,d).value))));
 $('dose-chart').innerHTML=`<div class="curve-plots ${both?'paired':''}">${plots}</div><div id="dose-tooltip" class="dose-tooltip" hidden></div>`;
 $('dose-legend').innerHTML=candidates.map(c=>{const i=state.candidates.findIndex(v=>v.id===c.id);return `<button data-focus-candidate="${esc(c.id)}" aria-pressed="${c.id===state.chartCandidate}" class="${c.id===state.chartCandidate?'highlighted':''}"><svg class="legend-symbol" width="25" height="14" aria-hidden="true"><line x1="0" x2="25" y1="7" y2="7" stroke="${color(c.id)}" stroke-width="1.6" stroke-dasharray="${dashes[i%4]}"/>${markerSVG(i,12,7,3,`stroke="${color(c.id)}" stroke-width="1.2"`)}</svg>${esc(c.name)}${state.chartMetric!=='inhibition'&&ref?.id===c.id?' · ref':''}</button>`;}).join('')+`<span class="curve-spread">Largest spread across doses: ${spread.toFixed(1)} pp</span>`;
 $('dose-legend').querySelectorAll('button').forEach(b=>b.onclick=()=>setChartCandidate(b.dataset.focusCandidate));
 bindChartInteraction(candidates,grid,configs,both);
}
function bindChartInteraction(candidates,grid,configs,both){
 const tooltip=$('dose-tooltip');let index=0,pinned=grid.findIndex(d=>doseKey(d)===doseKey(state.pinnedDose));
 function hide(){tooltip.hidden=true;for(const config of configs)$(config.ids.focus).innerHTML='';}
 function display(i,source=configs[0]){
  index=i;const dose=grid[i];
  for(const config of configs){const {x,y,pad,bottom,valueAt,ids,isDelta}=config,px=x(dose);
   $(ids.focus).innerHTML=`<line x1="${px}" x2="${px}" y1="${pad.t}" y2="${bottom}" stroke="#95869e" stroke-dasharray="3 4"/>`+candidates.map(c=>markerSVG(state.candidates.findIndex(v=>v.id===c.id),px,y(valueAt(c,dose)),c.id===state.chartCandidate?4.8:3.2,`stroke="${color(c.id)}" stroke-width="1.8" opacity="${!state.chartCandidate||c.id===state.chartCandidate?1:.65}"`)).join('');
   $(ids.hit).setAttribute('aria-valuenow',String(i));$(ids.hit).setAttribute('aria-valuetext',`${formatDose(dose)} nM; ${candidates.map(c=>c.name+' '+(isDelta?formatDifference(valueAt(c,dose))+' pp':point(c,dose).value.toFixed(1)+'%')).join('; ')}`);
  }
  const ref=configs[0].ref,refPoint=ref&&point(ref,dose),isDelta=source.isDelta;
  tooltip.hidden=false;tooltip.dataset.dose=String(dose);tooltip.dataset.index=String(i);tooltip.dataset.pinned=String(pinned===i);
  tooltip.innerHTML=`<div class="tooltip-heading"><strong>${formatDose(dose)} <span>nM</span></strong><button type="button" id="clear-dose-point" aria-label="Clear selected dose">×</button></div>${(both||isDelta)&&ref?`<div class="tooltip-reference">Reference: ${esc(ref.name)}</div>`:''}<div class="tooltip-values"><table><thead><tr><th>Candidate</th><th>${both?'Inhibition':isDelta?'Predicted Δ (pp)':'Predicted inhibition'}</th>${both?'<th>Δ (pp)</th>':''}</tr></thead><tbody>${candidates.map(c=>`<tr data-candidate="${esc(c.id)}" data-inhibition="${point(c,dose).value}" data-value="${source.valueAt(c,dose)}"><td><span class="candidate-dot" style="--candidate-color:${color(c.id)}"></span>${esc(c.name)}</td><td>${both||!isDelta?point(c,dose).value.toFixed(1)+'%':formatDifference(source.valueAt(c,dose))}</td>${both?`<td>${refPoint?formatDifference(point(c,dose).value-refPoint.value):'—'}</td>`:''}</tr>`).join('')}</tbody></table></div><button id="compare-dose-point" class="tooltip-action">Compare below ↓</button>`;
  const svg=$(source.ids.svg),pt=svg.createSVGPoint();pt.x=source.x(dose);pt.y=source.pad.t;const bounds=$('dose-chart').getBoundingClientRect(),matrix=svg.getScreenCTM();
  if(matrix&&bounds.width){const client=pt.matrixTransform(matrix);tooltip.style.left=Math.max(8,Math.min(client.x-bounds.left+14,bounds.width-tooltip.offsetWidth-8))+'px';tooltip.style.top='8px';}
  $('clear-dose-point').onclick=()=>{pinned=-1;state.pinnedDose=null;hide();persist();};$('compare-dose-point').onclick=()=>{pin(i,source);$('dose-comparison').scrollIntoView({block:'start',behavior:'smooth'});};
 }
 function pin(i,source){pinned=i;state.pinnedDose=grid[i];display(i,source);chooseDose(grid[i],{syncChart:false});}
 for(const config of configs){
  const area=$(config.ids.hit),svg=$(config.ids.svg);
  function nearest(event){const pt=svg.createSVGPoint();pt.x=event.clientX;pt.y=event.clientY;const local=pt.matrixTransform(svg.getScreenCTM().inverse());return grid.reduce((best,d,i)=>Math.abs(config.x(d)-local.x)<Math.abs(config.x(grid[best])-local.x)?i:best,0);}
  area.addEventListener('pointermove',e=>{if(e.pointerType!=='touch'&&pinned<0)display(nearest(e),config);});area.addEventListener('pointerleave',()=>{if(pinned<0)hide();});area.addEventListener('click',e=>pin(nearest(e),config));area.addEventListener('focus',()=>display(pinned>=0?pinned:index,config));area.addEventListener('blur',()=>{if(pinned<0)hide();});
  area.addEventListener('keydown',e=>{let next=index;if(e.key==='ArrowRight'||e.key==='ArrowUp')next=Math.min(grid.length-1,index+1);else if(e.key==='ArrowLeft'||e.key==='ArrowDown')next=Math.max(0,index-1);else if(e.key==='Home')next=0;else if(e.key==='End')next=grid.length-1;else if(e.key==='Escape'){e.preventDefault();pinned=-1;state.pinnedDose=null;hide();persist();return;}else if(!['Enter',' '].includes(e.key))return;e.preventDefault();pin(next,config);});
 }
 chartController={select:d=>{pinned=grid.findIndex(v=>doseKey(v)===doseKey(d));if(pinned>=0)display(pinned);else hide();},refresh:()=>{if(pinned>=0)display(pinned);}};
 if(pinned>=0)display(pinned);
}
function formatDose(d,digits=4){return Number(d.toPrecision(digits)).toString();}
function renderResultTable(){
 let doses=[],error='',current=NaN;try{doses=resultDoses();}catch(e){error=e.message;}try{current=comparisonDose();}catch{}
 const rows=selectedCandidates(),sites=varyingSites(rows),table=$('comparison-table');
 const signature=JSON.stringify([doses,current,rows.map(c=>[c.id,c.name,c.revision,c.unsaved,doses.map(d=>point(c,d)?.value)])]);
 if(signature===tableSignature)return;tableSignature=signature;
 table.querySelector('thead').innerHTML='<tr><th>Candidate</th>'+doses.map(d=>`<th data-dose="${d}" class="${doseKey(d)===doseKey(current)?'highlight':''}"><button data-pick-dose="${d}" title="Compare at ${formatDose(d)} nM">${formatDose(d)} nM</button></th>`).join('')+'</tr>';
 table.querySelector('tbody').innerHTML=rows.map(c=>`<tr data-candidate="${esc(c.id)}"><td><div class="table-candidate"><span class="candidate-dot" style="--candidate-color:${color(c.id)}"></span><strong>${esc(c.name||'Untitled')}</strong></div><div class="comparison-differences">${differenceBadges(c,sites,2)}</div></td>${doses.map(d=>{const p=point(c,d);return `<td data-dose="${d}" class="${doseKey(d)===doseKey(current)?'highlight':''} ${p?'':'pending-cell'}">${p?p.value.toFixed(1)+'%':'—'}</td>`;}).join('')}</tr>`).join('');
 table.querySelectorAll('[data-pick-dose]').forEach(b=>b.onclick=()=>{chooseDose(Number(b.dataset.pickDose));scrollToSelectedDose();});
 $('table-empty').hidden=Boolean(doses.length&&rows.length);$('table-empty').textContent=error||'Select candidates to view their results.';
}
function renderCompare(){
 ensureComparisonSelection();const pool=selectedCandidates(),cs=comparisonCandidates(),ref=cs.find(c=>c.id===state.referenceId);
 let dose=NaN,error='',grid=[];try{dose=comparisonDose();}catch(e){error=e.message;}try{grid=resultDoses();}catch{}
 const refPoint=ref?point(ref,dose):null,sites=varyingSites(cs);
 const signature=JSON.stringify([$('comparison-dose').value,grid,state.compareIds,state.referenceId,pool.map(c=>[c.id,c.name,c.revision,c.unsaved,c.guide,c.passenger,point(c,dose)?.value])]);
 const ready=cs.length>=2&&cs.every(c=>point(c,dose));$('export-comparison-csv').disabled=!ready;
 updateButtons();if(signature===comparisonSignature)return;comparisonSignature=signature;
 const opened=new Set([...$('comparison-cards').querySelectorAll('details[open]')].map(e=>e.closest('[data-candidate]').dataset.candidate));
 $('reference-candidate').innerHTML=cs.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');$('reference-candidate').value=state.referenceId||'';
 $('focused-dose-state').textContent=error?'Invalid dose':grid.some(d=>doseKey(d)===doseKey(dose))?'From dose grid':'Custom single dose';
 $('comparison-count').textContent=`${cs.length}/4 selected`;
 $('comparison-selection').innerHTML=pool.map(c=>`<label class="comparison-choice ${state.compareIds.includes(c.id)?'checked':''}"><input type="checkbox" data-compare-id="${esc(c.id)}" ${state.compareIds.includes(c.id)?'checked':''}><span class="candidate-dot" style="--candidate-color:${color(c.id)}"></span>${esc(c.name)}</label>`).join('');
 $('comparison-selection').querySelectorAll('input').forEach(input=>input.onchange=()=>{if(input.checked&&state.compareIds.length>=4){input.checked=false;notify('Choose up to four comparison candidates.',true);return;}state.compareIds=input.checked?[...state.compareIds,input.dataset.compareId]:state.compareIds.filter(id=>id!==input.dataset.compareId);renderExplorer();renderCompare();persist();});
 $('comparison-empty').hidden=cs.length>=2&&!error;$('comparison-empty').textContent=error||'Select 2–4 candidates to compare at the same dose.';
 $('comparison-cards').hidden=cs.length<2||Boolean(error);$('comparison-cards').style.setProperty('--comparison-count',String(Math.max(1,cs.length)));
 $('comparison-cards').innerHTML=cs.map(c=>{
  const p=point(c,dose),isRef=c.id===state.referenceId,delta=p&&refPoint?p.value-refPoint.value:null;
  const changes=ref?sites.filter(s=>siteSignature(c,s.role,s.i)!==siteSignature(ref,s.role,s.i)):[];
  const status=isRef?'Reference':changes.length?`${changes.length} different site${changes.length===1?'':'s'}`:'Same sequence & chemistry';
  return `<article class="comparison-card ${isRef?'is-reference':''}" data-candidate="${esc(c.id)}" data-prediction="${p?p.value:''}" data-delta="${delta===null?'':delta}"><div class="comparison-card-heading"><span class="candidate-dot" style="--candidate-color:${color(c.id)}"></span><h3>${esc(c.name)}</h3><button data-edit="${esc(c.id)}">Edit</button></div><span class="comparison-status">${status}</span><div class="comparison-value">${p?p.value.toFixed(1)+'%':'—'}</div><span class="metric-label">Predicted inhibition</span><div class="comparison-delta ${delta>0?'positive':delta<0?'negative':''}"><strong>${delta===null?'—':formatDifference(delta)}</strong><span>pp vs reference</span></div><div class="site-comparison">${sites.length?sites.map(s=>{const changed=ref&&siteSignature(c,s.role,s.i)!==siteSignature(ref,s.role,s.i);return `<div class="site-comparison-row ${changed?'changed':''}" data-role="${s.role}" data-position="${s.i+1}"><span>${s.role==='guide'?'Guide':'Passenger'} ${s.i+1}</span><strong>${esc(siteLabel(c,s))}</strong>${changed?`<small>Ref: ${esc(siteLabel(ref,s))}</small>`:''}</div>`;}).join(''):'<span class="identical-inputs">No sequence or chemistry differences</span>'}</div><details class="candidate-sequences" ${opened.has(c.id)?'open':''}><summary>Sequences</summary><span>Guide</span><code>${esc(c.guide.sequence)}</code><span>Passenger</span><code>${esc(c.passenger.sequence)}</code></details></article>`;
 }).join('');
 $('comparison-cards').querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>{state.active=b.dataset.edit;renderAll();showTab('design');});
}
function scrollToSelectedDose(){
 const cell=$('comparison-table').querySelector('th.highlight'),container=$('comparison-table').parentElement;
 if(!cell)return;
 const box=cell.getBoundingClientRect(),fixed=$('comparison-table').querySelector('th').getBoundingClientRect();
 // Place the complete dose column after the pinned candidate column, including on phones.
 container.scrollLeft+=box.left-fixed.right;
}
function download(name,content,type){const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function csvCell(value){let s=String(value??'');if(typeof value!=='number'&&/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
function modText(strand){const groups={};strand.components.forEach((p,i)=>p.forEach(([k,v])=>{if(k!=='base')(groups[v]??=[]).push(i+1);}));return Object.entries(groups).map(([k,v])=>k+':'+v.join(',')).join(';');}
function exportInputs(){
 const rows=[['name','guide_sequence','passenger_sequence','guide_modifications','passenger_modifications'],...state.candidates.map(c=>[c.name,c.guide.sequence,c.passenger.sequence,modText(c.guide),modText(c.passenger)])];
 download('sirna_candidates.csv','\ufeff'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');
}
function exportResults(){
 try{
  const ds=resultDoses(),cs=selectedCandidates().filter(c=>ds.every(d=>point(c,d)));
  if(!cs.length)throw Error('Run predictions before exporting.');
  const rows=[['candidate_id','name','dose_nM','predicted_inhibition_pct','guide_sequence','passenger_sequence','guide_modifications','passenger_modifications','model_version','job_id','coverage_notes']];
  for(const c of cs)for(const d of ds){const p=point(c,d),r=currentResult(c);rows.push([c.id,c.name,d,p.value,c.guide.sequence,c.passenger.sequence,modText(c.guide),modText(c.passenger),r.model_version,p.job_id,r.warnings.map(w=>w.message).join(' | ')]);}
  download('sirna_results.csv','\ufeff'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');
  if(cs.length<selectedCandidates().length)notify(`Exported ${cs.length} complete candidates. Run missing predictions to include the others.`);
 }catch(e){notify(e.message,true);}
}
function exportDifferences(){
 try{
  const ds=resultDoses(),ref=state.candidates.find(c=>c.id===state.referenceId),cs=selectedCandidates().filter(c=>ds.every(d=>point(c,d)));
  if(!ref||!ds.every(d=>point(ref,d)))throw Error('Calculate the reference at every dose before exporting differences.');
  const rows=[['candidate_id','name','dose_nM','predicted_inhibition_pct','reference_id','reference_name','reference_inhibition_pct','difference_percentage_points','model_version','candidate_job_id','reference_job_id']];
  for(const c of cs)for(const d of ds){const p=point(c,d),rp=point(ref,d);rows.push([c.id,c.name,d,p.value,ref.id,ref.name,rp.value,p.value-rp.value,currentResult(c).model_version,p.job_id,rp.job_id]);}
  download('sirna_prediction_differences.csv','\ufeff'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');
  if(cs.length<selectedCandidates().length)notify(`Exported ${cs.length} complete candidates. Run missing predictions to include the others.`);
 }catch(e){notify(e.message,true);}
}
function exportComparison(){
 try{
  const dose=comparisonDose(),cs=comparisonCandidates(),ref=cs.find(c=>c.id===state.referenceId),rp=ref&&point(ref,dose);
  if(cs.length<2||!rp||cs.some(c=>!point(c,dose)))throw Error('Calculate all comparison candidates at this dose before exporting.');
  const rows=[['candidate_id','name','dose_nM','predicted_inhibition_pct','reference_id','reference_name','reference_inhibition_pct','difference_percentage_points','guide_sequence','passenger_sequence','guide_modifications','passenger_modifications','model_version','candidate_job_id','reference_job_id']];
  for(const c of cs){const p=point(c,dose);rows.push([c.id,c.name,dose,p.value,ref.id,ref.name,rp.value,p.value-rp.value,c.guide.sequence,c.passenger.sequence,modText(c.guide),modText(c.passenger),currentResult(c).model_version,p.job_id,rp.job_id]);}
  download('sirna_selected_dose_comparison.csv','\ufeff'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');
 }catch(e){notify(e.message,true);}
}
function saveSVG(){
 const nodes=[$('response-svg'),$('difference-svg')].filter(Boolean);if(!nodes.length)return;
 const copies=nodes.map(node=>{const copy=node.cloneNode(true);copy.querySelectorAll('[data-interaction]').forEach(e=>e.remove());return copy;});
 const widths=copies.map(c=>Number(c.getAttribute('viewBox').split(' ')[2])),heights=copies.map(c=>Number(c.getAttribute('viewBox').split(' ')[3]));
 const total=widths.reduce((a,b)=>a+b,0),height=Math.max(...heights),root=document.createElementNS('http://www.w3.org/2000/svg','svg');root.setAttribute('xmlns','http://www.w3.org/2000/svg');root.setAttribute('viewBox',`0 0 ${total} ${height}`);
 let offset=0;copies.forEach((copy,i)=>{copy.setAttribute('x',String(offset));copy.setAttribute('y','0');copy.setAttribute('width',String(widths[i]));copy.setAttribute('height',String(heights[i]));root.append(copy);offset+=widths[i];});
 const name=nodes.length===2?'sirna_response_and_differences.svg':state.chartMetric==='difference'?'sirna_prediction_differences.svg':'sirna_dose_response.svg';
 download(name,'<?xml version="1.0" encoding="UTF-8"?>\n'+root.outerHTML,'image/svg+xml');
}
function renderAll(resetEditor=true){renderCandidates();if(resetEditor)renderEditor();else{renderPrediction();renderCoverage();}renderExplorer();renderCompare();renderExplorationBuilder();renderExploration();}

async function health(){
 try{
  service=await api('/api/health');$('service-status').textContent=service.status==='ready'?'CPU · ready':service.status==='loading'?'Loading model…':'Model unavailable';$('service-status').className='status-pill '+(service.status==='ready'?'ready':service.status==='unavailable'?'failed':'');
  for(const [id,r] of Object.entries(state.results))if(r.model_version!==service.model_version)delete state.results[id];
  renderAll(false);
 }catch{$('service-status').textContent='Service disconnected';$('service-status').className='status-pill failed';service={status:'unavailable'};updateButtons();}
}

// Restricted chemistry explorations retain their exact reference and variant identities.
let builderSignature='',scanSignature='',generatingVariants=false;
const chemicalIdentity=c=>JSON.stringify(['guide','passenger'].map(role=>({sequence:c[role].sequence,components:c[role].components.map(parts=>parts.map(p=>p.join(':')).sort())})));
const sugarAt=(c,role,pos)=>c[role].components[pos-1]?.find(p=>p[0]==='sugar')?.[1];
const canSwap=(c,role,pos)=>['2OMe','2F'].includes(sugarAt(c,role,pos));
function explorationDraft(){
 if(!state.exploreDraft)state.exploreDraft={referenceId:state.active,sites:{guide:[],passenger:[]},doses:'0.1, 1, 10'};
 return state.exploreDraft;
}
function explorationDoses(text){
 const tokens=text.split(',');if(tokens.some(t=>!t.trim()))throw Error('Enter one or more comma-separated doses.');
 const doses=[...new Set(tokens.map(Number))].sort((a,b)=>a-b);
 if(!doses.length||doses.length>101||doses.some(d=>!Number.isFinite(d)||d<1e-6||d>1e6))throw Error('Use 1–101 positive doses between 0.000001 and 1000000 nM.');
 return doses;
}
function buildSingleSiteVariants(ref,sites){
 const variants=[];
 for(const role of ['guide','passenger'])for(const pos of [...new Set(sites[role]||[])].sort((a,b)=>a-b)){
  if(!Number.isInteger(pos)||pos<1||pos>ref[role].sequence.length||!canSwap(ref,role,pos))throw Error(`${role} ${pos} is locked: only existing 2′OMe or 2′F sites can be swapped.`);
  const from=sugarAt(ref,role,pos),to=from==='2OMe'?'2F':'2OMe',c=clone(ref);
  c.id=newID();c.name=`${ref.name.slice(0,65)} · ${role==='guide'?'G':'P'}${pos} ${SUGAR_LABELS[from]}→${SUGAR_LABELS[to]}`;
  c.revision=0;c.unsaved=false;c[role].components[pos-1]=c[role].components[pos-1].map(p=>p[0]==='sugar'?['sugar',to]:p);
  variants.push({candidate:c,role,pos,from,to});
 }
 if(!variants.length)throw Error('Select at least one allowed position.');
 return variants;
}
function renderExplorationBuilder(){
 if(!catalog||!$('explore-sites'))return;
 const draft=explorationDraft(),ref=state.candidates.find(c=>c.id===draft.referenceId);
 const sig=JSON.stringify([state.candidates.map(c=>[c.id,c.name,c.revision]),draft,generatingVariants,busy]);
 if(builderSignature===sig)return;builderSignature=sig;
 $('explore-reference').innerHTML='<option value="">Choose reference</option>'+state.candidates.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
 $('explore-reference').value=ref?.id||'';if(document.activeElement!==$('explore-doses'))$('explore-doses').value=draft.doses;
 $('explore-sites').innerHTML=ref?['guide','passenger'].map(role=>`<div class="explore-strand"><div class="explore-strand-heading"><strong>${role==='guide'?'Guide':'Passenger'} <small>5′ → 3′</small></strong><div class="actions"><button type="button" data-all-sites="${role}">Select eligible</button><button type="button" data-clear-sites="${role}">Clear</button></div></div><div class="explore-position-row">${[...ref[role].sequence].map((base,i)=>{
  const pos=i+1,sugar=sugarAt(ref,role,pos),eligible=canSwap(ref,role,pos),on=draft.sites[role].includes(pos);
  return `<button type="button" class="explore-site ${on?'allowed':''}" data-explore-role="${role}" data-explore-pos="${pos}" aria-pressed="${on}" ${eligible?'':'disabled'} title="${role} ${pos}: ${sugar||'RNA'} · ${eligible?on?'Allowed to change':'Locked; click to allow':'Locked; not a 2′OMe/2′F site'}"><small>${pos}</small><strong>${base}</strong><span>${esc(SUGAR_LABELS[sugar]||sugar||'RNA')}</span></button>`;
 }).join('')}</div><label class="explore-range">Allow positions<input data-site-range="${role}" value="${draft.sites[role].join(',')}" placeholder="e.g. 6–12" aria-label="Allowed ${role} positions"></label></div>`).join(''):'<p class="muted">Choose a reference candidate to select positions.</p>';
 $('explore-sites').querySelectorAll('[data-explore-pos]').forEach(b=>b.onclick=()=>{const role=b.dataset.exploreRole,pos=Number(b.dataset.explorePos);draft.sites[role]=draft.sites[role].includes(pos)?draft.sites[role].filter(p=>p!==pos):[...draft.sites[role],pos].sort((a,b)=>a-b);builderSignature='';renderExplorationBuilder();persist();});
 $('explore-sites').querySelectorAll('[data-all-sites]').forEach(b=>b.onclick=()=>{const role=b.dataset.allSites;draft.sites[role]=[...ref[role].sequence].map((_,i)=>i+1).filter(p=>canSwap(ref,role,p));renderExplorationBuilder();persist();});
 $('explore-sites').querySelectorAll('[data-clear-sites]').forEach(b=>b.onclick=()=>{draft.sites[b.dataset.clearSites]=[];renderExplorationBuilder();persist();});
 $('explore-sites').querySelectorAll('[data-site-range]').forEach(input=>input.onchange=()=>{try{const role=input.dataset.siteRange,ps=input.value.trim()?positions(input.value,ref[role].sequence.length):[];
  const locked=ps.filter(p=>!canSwap(ref,role,p));if(locked.length)throw Error(`Locked ${role} positions: ${locked.join(', ')}. Select only 2′OMe / 2′F sites.`);
  draft.sites[role]=ps.sort((a,b)=>a-b);builderSignature='';renderExplorationBuilder();persist();
 }catch(e){$('explore-error').hidden=false;$('explore-error').textContent=e.message;input.value=draft.sites[input.dataset.siteRange].join(',');}});
 let problem='',count=0,reused=0,doses=[];
 try{if(!ref)throw Error('Choose a reference candidate.');doses=explorationDoses(draft.doses);const vars=buildSingleSiteVariants(ref,draft.sites);count=vars.length;reused=vars.filter(v=>state.candidates.some(c=>chemicalIdentity(c)===chemicalIdentity(v.candidate))).length;
  if(state.candidates.length+count-reused>64)throw Error(`This selection needs ${count-reused} new candidates; ${64-state.candidates.length} spaces remain. No variants will be omitted.`);
 }catch(e){problem=e.message;}
 $('explore-summary').textContent=count?`${count} single-site variants · ${reused} existing inputs reused · ${doses.length} dose${doses.length===1?'':'s'}`:'Select positions to allow changes. All other positions stay locked.';
 $('explore-error').hidden=!problem||problem==='Select at least one allowed position.';$('explore-error').textContent=problem;
 $('generate-variants').disabled=Boolean(problem)||generatingVariants||busy;
}
async function generateExploration(){
 if(generatingVariants||busy)return;
 generatingVariants=true;renderExplorationBuilder();
 try{
  const draft=clone(explorationDraft()),ref=state.candidates.find(c=>c.id===draft.referenceId);if(!ref)throw Error('Choose a reference.');
  const original=chemicalIdentity(ref),rev=ref.revision,doses=explorationDoses(draft.doses),variants=buildSingleSiteVariants(ref,draft.sites);
  const data=await api('/api/validate',{candidates:[ref,...variants.map(v=>v.candidate)],doses_nM:doses});
  if(!state.candidates.includes(ref)||chemicalIdentity(ref)!==original||ref.revision!==rev||JSON.stringify(draft)!==JSON.stringify(explorationDraft()))throw Error('Reference or exploration settings changed. Generate again.');
  const fresh=[],rows=[];
  variants.forEach((v,i)=>{const normalized=data.candidates[i+1],signature=chemicalIdentity(normalized),existing=state.candidates.find(c=>chemicalIdentity(c)===signature);let candidate=existing||normalized;
   if(!existing)fresh.push({...normalized,unsaved:false});rows.push({candidateId:candidate.id,signature,role:v.role,pos:v.pos,from:v.from,to:v.to});});
  if(state.candidates.length+fresh.length>64)throw Error('This would exceed 64 candidates. Reduce the allowed positions; no variants were generated.');
  Object.assign(ref,data.candidates[0],{unsaved:false});state.candidates.push(...fresh);
  const group={id:newID(),referenceId:ref.id,referenceSignature:chemicalIdentity(ref),doses:data.doses_nM,rows,createdAt:new Date().toISOString(),testList:[],selectedDose:data.doses_nM[0],sort:'position',focusId:rows[0].candidateId};
  (state.explorations??=[]).push(group);state.activeExploration=group.id;
  state.selected=[ref.id,...rows.map(r=>r.candidateId)];state.compareIds=[ref.id,...rows.slice(0,3).map(r=>r.candidateId)];state.referenceId=ref.id;
  $('dose-mode').value='custom';$('custom-doses').value=group.doses.join(', ');writeDoseField('comparison-dose',group.selectedDose);
  state.resultsView='modifications';showTab('results');renderAll();persist();notify(`Prepared ${rows.length} single-site variants. Predict variants to compare them with the reference.`);
 }catch(e){notify(e.message,true);}finally{generatingVariants=false;renderExplorationBuilder();}
}
function activeExploration(){return state.explorations?.find(g=>g.id===state.activeExploration)||state.explorations?.at(-1);}
function groupReference(g){const c=state.candidates.find(c=>c.id===g.referenceId);return c&&chemicalIdentity(c)===g.referenceSignature?c:null;}
function groupVariant(row){const c=state.candidates.find(c=>c.id===row.candidateId);return c&&chemicalIdentity(c)===row.signature?c:null;}
function pairReading(g,row,dose){
 const ref=groupReference(g),c=groupVariant(row);if(!ref||!c)return null;const rp=point(ref,dose),p=point(c,dose);if(!p||!rp)return null;
 const seeds=p.seeds&&rp.seeds?Object.keys(p.seeds).filter(s=>Object.hasOwn(rp.seeds,s)).sort().map(seed=>({seed,delta:p.seeds[seed]-rp.seeds[seed]})):[];
 return {c,ref,p,rp,delta:p.value-rp.value,seeds};
}
function seedAgreement(seeds){
 if(seeds.length!==3)return 'Seed detail unavailable';
 const up=seeds.filter(s=>s.delta>0).length,down=seeds.filter(s=>s.delta<0).length;
 return up===3?'3/3 seeds higher':down===3?'3/3 seeds lower':up===0&&down===0?'3/3 unchanged':`${up} higher · ${down} lower${3-up-down?' · '+(3-up-down)+' unchanged':''}`;
}
async function runExploration(){
 const g=activeExploration();if(!g||busy)return;
 const ref=groupReference(g),vars=g.rows.map(groupVariant);if(!ref||vars.some(c=>!c))return notify('Exploration inputs changed or were removed. Generate a new exploration from the current reference.',true);
 // Only missing results (or missing seed details when supported) need inference.
 const candidates=[ref,...vars].filter(c=>g.doses.some(d=>!point(c,d)||(service?.features?.includes('seed_predictions_pct')&&!point(c,d).seeds)));
 if(!candidates.length)return notify('All exploration predictions are current.');
 await predict(candidates,g.doses);renderExploration();
}
function explorationExport(g,onlyList=false){
 const pairs=onlyList?(g.testList||[]):g.rows.flatMap(row=>g.doses.map(dose=>({candidateId:row.candidateId,dose})));
 if(!pairs.length)throw Error('Select at least one variant and dose for the test list.');
 const rows=[['exploration_id','candidate_id','name','strand','position_5prime','sugar_from','sugar_to','dose_nM','predicted_inhibition_pct','reference_id','reference_name','reference_inhibition_pct','difference_pp','guide_sequence','passenger_sequence','guide_modifications','passenger_modifications','reference_guide_modifications','reference_passenger_modifications','model_version','candidate_job_id','reference_job_id','seed_differences_pp_json','seed_agreement','coverage_notes','selected_for_testing']];
 for(const item of pairs){const row=g.rows.find(r=>r.candidateId===item.candidateId),v=row&&pairReading(g,row,item.dose);if(!v)throw Error('Some selected inputs changed or predictions are missing. Recalculate before exporting; no rows were omitted.');
  const chosen=(g.testList||[]).some(s=>s.candidateId===row.candidateId&&doseKey(s.dose)===doseKey(item.dose));
  rows.push([g.id,v.c.id,v.c.name,row.role,row.pos,row.from,row.to,item.dose,v.p.value,v.ref.id,v.ref.name,v.rp.value,v.delta,v.c.guide.sequence,v.c.passenger.sequence,modText(v.c.guide),modText(v.c.passenger),modText(v.ref.guide),modText(v.ref.passenger),currentResult(v.c).model_version,v.p.job_id,v.rp.job_id,JSON.stringify(Object.fromEntries(v.seeds.map(s=>[s.seed,s.delta]))),seedAgreement(v.seeds),[...new Set([...currentResult(v.c).warnings,...currentResult(v.ref).warnings].map(w=>w.message))].join(' | '),chosen]);
 }return rows;
}
function exportExploration(onlyList){try{const rows=explorationExport(activeExploration(),onlyList);download(onlyList?'sirna_modification_test_list.csv':'sirna_single_site_comparisons.csv','\ufeff'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');}catch(e){notify(e.message,true);}}
function renderExploration(){
 if(!catalog||!$('scan-table'))return;const g=activeExploration();$('modifications-tab').hidden=!state.explorations?.length;if(!g)return;
 const ref=groupReference(g),dose=g.selectedDose??g.doses[0];
 const signature=JSON.stringify([g,state.explorations.map(x=>x.id),state.candidates.map(c=>[c.id,c.name,c.revision,c.unsaved]),g.rows.map(row=>g.doses.map(d=>{const v=pairReading(g,row,d);return v?[v.p.value,v.rp.value,v.seeds,v.p.job_id,v.rp.job_id]:null;})),busy,service?.features]);
 if(scanSignature===signature)return;scanSignature=signature;
 $('scan-select').innerHTML=state.explorations.map((x,i)=>`<option value="${esc(x.id)}">${i+1}. ${esc(state.candidates.find(c=>c.id===x.referenceId)?.name||'Removed reference')} · ${x.rows.length} variants</option>`).join('');$('scan-select').value=g.id;
 $('scan-dose').innerHTML=g.doses.map(d=>`<option value="${d}">${formatDose(d)} nM</option>`).join('');$('scan-dose').value=String(dose);$('scan-sort').value=g.sort||'position';
 const readings=g.rows.flatMap(row=>g.doses.map(d=>pairReading(g,row,d))),count=readings.filter(Boolean).length,total=g.rows.length*g.doses.length,invalid=!ref||g.rows.some(r=>!groupVariant(r));
 $('scan-context').innerHTML=`<strong>Reference: ${esc(ref?.name||'Input changed / removed')}</strong><span>${g.rows.length} single-site variants · ${g.doses.length} doses · sequence &amp; other chemistry locked</span>`;
 $('scan-status').textContent=invalid?'Inputs changed or removed. Generate a new exploration to preserve single-site comparisons.':`${count}/${total} variant–dose comparisons ready${count===total?'':' · predict to fill missing values'}`;
 const needsSeeds=service?.features?.includes('seed_predictions_pct')&&readings.some(v=>v&&v.seeds.length!==3);
 $('run-exploration').disabled=busy||service?.status!=='ready'||invalid||(count===total&&!needsSeeds);$('run-exploration').textContent=needsSeeds&&count===total?'Calculate seed details':'Predict variants';
 const limit=Math.max(5,Math.ceil(Math.max(0,...readings.filter(Boolean).map(v=>Math.abs(v.delta)))));$('heatmap-scale-label').textContent=`−${limit} / 0 / +${limit} pp`;
 const ordered=[...g.rows];if(g.sort==='difference')ordered.sort((a,b)=>(pairReading(g,b,dose)?.delta??-Infinity)-(pairReading(g,a,dose)?.delta??-Infinity)||g.rows.indexOf(a)-g.rows.indexOf(b));
 $('scan-table').querySelector('thead').innerHTML='<tr><th>Test list</th><th>Single-site change</th>'+g.doses.map(d=>`<th class="${doseKey(d)===doseKey(dose)?'selected-scan-dose':''}"><button data-scan-pick-dose="${d}">${formatDose(d)} nM</button></th>`).join('')+'</tr>';
 $('scan-table').querySelector('tbody').innerHTML=ordered.map(row=>{const v=pairReading(g,row,dose),chosen=(g.testList||[]).some(s=>s.candidateId===row.candidateId&&doseKey(s.dose)===doseKey(dose));
  return `<tr data-scan-candidate="${esc(row.candidateId)}"><td><input type="checkbox" data-test-candidate="${esc(row.candidateId)}" aria-label="Add ${row.role} ${row.pos} at ${formatDose(dose)} nM to test list" ${chosen?'checked':''} ${v?'':'disabled'}></td><td><strong>${row.role==='guide'?'Guide':'Passenger'} ${row.pos}</strong><small>${SUGAR_LABELS[row.from]} → ${SUGAR_LABELS[row.to]}</small></td>${g.doses.map(d=>{const value=pairReading(g,row,d),strength=value?Math.min(1,Math.abs(value.delta)/limit):0,rgb=value?.delta>=0?'104,127,151':'149,124,150';
   return `<td class="${doseKey(d)===doseKey(dose)?'selected-scan-dose':''}"><button class="heat-cell ${g.focusId===row.candidateId&&doseKey(d)===doseKey(dose)?'focused':''}" data-inspect-candidate="${esc(row.candidateId)}" data-inspect-dose="${d}" data-delta="${value?value.delta:''}" style="background:${value?`rgba(${rgb},${.06+.5*strength})`:'#f3f5f5'}" aria-label="${row.role} ${row.pos}, ${formatDose(d)} nM, ${value?formatDifference(value.delta)+' percentage points':'not calculated'}">${value?formatDifference(value.delta):'—'}</button></td>`;}).join('')}</tr>`;
 }).join('');
 $('scan-table').querySelectorAll('[data-inspect-candidate]').forEach(b=>b.onclick=()=>{g.focusId=b.dataset.inspectCandidate;g.selectedDose=Number(b.dataset.inspectDose);renderExploration();persist();});
 $('scan-table').querySelectorAll('[data-scan-pick-dose]').forEach(b=>b.onclick=()=>{g.selectedDose=Number(b.dataset.scanPickDose);renderExploration();persist();});
 $('scan-table').querySelectorAll('[data-test-candidate]').forEach(input=>input.onchange=()=>{g.testList=(g.testList||[]).filter(s=>!(s.candidateId===input.dataset.testCandidate&&doseKey(s.dose)===doseKey(dose)));if(input.checked)g.testList.push({candidateId:input.dataset.testCandidate,dose});renderExploration();persist();});
 const row=g.rows.find(r=>r.candidateId===g.focusId)||g.rows[0],v=pairReading(g,row,dose),panel=$('scan-detail');panel.hidden=false;
 const warnings=v?[...new Set([...currentResult(v.c).warnings,...currentResult(v.ref).warnings].map(w=>w.message))]:[];
 const detailsOpen=panel.querySelector('details')?.open||false;
 panel.innerHTML=`<div class="scan-detail-heading"><strong>${row.role==='guide'?'Guide':'Passenger'} ${row.pos} · ${SUGAR_LABELS[row.from]} → ${SUGAR_LABELS[row.to]}</strong><span>${formatDose(dose)} nM</span></div>${v?`<div class="scan-readings"><div><small>Reference</small><strong>${v.rp.value.toFixed(1)}%</strong></div><div><small>Variant</small><strong>${v.p.value.toFixed(1)}%</strong></div><div><small>Predicted difference</small><strong>${formatDifference(v.delta)} <span>pp</span></strong></div></div><div class="scan-tags"><span>${esc(seedAgreement(v.seeds))}</span>${warnings.length?'<span>Coverage notes</span>':''}<button id="inspect-in-curves">View this pair in curves →</button></div><details ${detailsOpen?'open':''}><summary>Model &amp; input details</summary>${v.seeds.length===3?`<div class="seed-values">${v.seeds.map(s=>`<span>Seed ${s.seed}<strong>${formatDifference(s.delta)} pp</strong></span>`).join('')}</div><p>Five folds averaged within each seed; these are model differences, not experimental confidence intervals.</p>`:'<p>These cached predictions contain the ensemble mean only. Seed agreement is not inferred from the mean.</p>'}${warnings.map(w=>`<p>${esc(w)}</p>`).join('')}</details>`:'<p class="muted">Current reference and variant predictions are required at this dose.</p>'}`;
 if($('inspect-in-curves'))$('inspect-in-curves').onclick=()=>{state.selected=[v.ref.id,v.c.id];state.compareIds=[v.ref.id,v.c.id];state.referenceId=v.ref.id;$('dose-mode').value='custom';$('custom-doses').value=g.doses.join(', ');state.resultsView='curves';chooseDose(dose);renderAll();persist();};
 $('export-exploration').disabled=invalid||count!==total;
 const selected=g.testList||[],stale=selected.filter(s=>{const r=g.rows.find(r=>r.candidateId===s.candidateId);return !r||!pairReading(g,r,s.dose);}).length;
 $('test-list-entries').innerHTML=selected.map((s,i)=>{const r=g.rows.find(r=>r.candidateId===s.candidateId),label=`${r?.role==='guide'?'G':'P'}${r?.pos??'?'} · ${formatDose(s.dose)} nM`,valid=r&&pairReading(g,r,s.dose);return `<span class="test-entry"><button data-inspect-test="${i}">${label}${valid?'':' · needs update'}</button><button data-remove-test="${i}" aria-label="Remove ${label} from test list">×</button></span>`;}).join('');
 $('test-list-entries').querySelectorAll('[data-inspect-test]').forEach(b=>b.onclick=()=>{const s=g.testList[Number(b.dataset.inspectTest)];g.focusId=s.candidateId;g.selectedDose=s.dose;renderExploration();persist();});
 $('test-list-entries').querySelectorAll('[data-remove-test]').forEach(b=>b.onclick=()=>{g.testList.splice(Number(b.dataset.removeTest),1);renderExploration();persist();});
 $('shortlist-count').textContent=`${selected.length} variant–dose entries selected${stale?' · '+stale+' need current predictions':''}`;
 $('export-shortlist').disabled=!selected.length||stale>0;
}
function bindExploration(){
 $('explore-open').onclick=()=>{const draft=explorationDraft();draft.referenceId=state.active;draft.sites={guide:[],passenger:[]};$('explore-builder').open=true;renderExplorationBuilder();persist();$('explore-builder').scrollIntoView({block:'start',behavior:'smooth'});};
 $('explore-reference').onchange=()=>{state.exploreDraft={...explorationDraft(),referenceId:$('explore-reference').value,sites:{guide:[],passenger:[]}};renderExplorationBuilder();persist();};
 $('explore-doses').oninput=()=>{explorationDraft().doses=$('explore-doses').value;renderExplorationBuilder();persist();};
 $('generate-variants').onclick=generateExploration;$('run-exploration').onclick=runExploration;
 $('scan-select').onchange=()=>{state.activeExploration=$('scan-select').value;renderExploration();persist();};
 $('scan-dose').onchange=()=>{activeExploration().selectedDose=Number($('scan-dose').value);renderExploration();persist();};
 $('scan-sort').onchange=()=>{activeExploration().sort=$('scan-sort').value;renderExploration();persist();};
 $('export-exploration').onclick=()=>exportExploration(false);$('export-shortlist').onclick=()=>exportExploration(true);
}
// One explicit edit, evaluated against an unchanged reference at one dose.
let siteGeneration=0, sitePending=false;
function siteReference(){return state.candidates.find(c=>c.id===$('site-ref').value);}
function clearSiteOutput(){
 ++siteGeneration;
 $('site-output').hidden=true;
 $('site-readings').replaceChildren();
 $('site-message').textContent='';
}
function updateSiteChemistry(){
 clearSiteOutput();
 const ref=siteReference(),role=$('site-strand').value,field=$('site-position');
 const pos=field.valueAsNumber,seq=ref?.[role].sequence||'';
 field.max=seq.length;
 const base=Number.isInteger(pos)&&pos>=1?seq[pos-1]:null;
 const from=base?sugarAt(ref,role,pos):'';
 $('site-before').textContent=base?(SUGAR_LABELS[from]||from||'RNA')+' · '+base:'—';
 const select=$('site-after');
 select.replaceChildren(new Option('Choose sugar',''));
 if(base)for(const e of entries().filter(e=>e.kind==='sugar'&&e.enabled&&e.allowed_bases.includes(base)&&e.value!==from)){
  select.add(new Option(SUGAR_LABELS[e.value]||e.label,e.value));
 }
 select.disabled=!base;
}
function openSiteEditor(){
 const ref=active();if(!ref)return;
 const select=$('site-ref');
 select.replaceChildren(...state.candidates.map(c=>new Option(c.name||'Untitled',c.id)));
 select.value=ref.id;
 $('site-strand').value=selectedRole;$('site-position').value='';
 $('site-dose').value=$('single-dose').value||'0.1';
 updateSiteChemistry();
 $('site-editor').scrollIntoView({block:'start'});
}
function bindSiteEditor(){
 for(const id of ['site-ref','site-strand'])$(id).addEventListener('change',updateSiteChemistry);
 $('site-position').addEventListener('input',updateSiteChemistry);
 $('site-after').addEventListener('change',clearSiteOutput);
 $('site-dose').addEventListener('input',clearSiteOutput);
 $('site-edit-form').addEventListener('submit',async event=>{
  event.preventDefault();if(sitePending||busy)return;
  clearSiteOutput();
  const token=siteGeneration,ref=siteReference(),role=$('site-strand').value,pos=$('site-position').valueAsNumber;
  const to=$('site-after').value,dose=$('site-dose').valueAsNumber;
  if(!ref||!Number.isInteger(pos)||pos<1||pos>ref[role].sequence.length||!to||!Number.isFinite(dose))return;
  const refKey=chemicalIdentity(ref),trial=clone(ref);
  trial.id=newID();trial.revision=0;trial.name=ref.name.slice(0,58)+' · '+(role==='guide'?'G':'P')+pos+' '+(SUGAR_LABELS[to]||to);
  trial[role].components[pos-1]=[...trial[role].components[pos-1].filter(p=>p[0]!=='sugar'),['sugar',to]];
  sitePending=true;$('site-run').disabled=true;$('site-message').textContent='Checking the single-site edit…';
  const stillCurrent=()=>token===siteGeneration&&state.candidates.includes(ref)&&refKey===chemicalIdentity(ref);
  try{
   const valid=await api('/api/validate',{candidates:[trial],doses_nM:[dose]});
   if(!stillCurrent())return;
   const normalized=valid.candidates[0],key=chemicalIdentity(normalized);
   let edited=state.candidates.find(c=>chemicalIdentity(c)===key);
   if(!edited){
    if(state.candidates.length>=64)throw Error('The workspace is full. Remove a candidate before adding this edit.');
    edited={...normalized,unsaved:false};state.candidates.push(edited);persist();renderCandidates();
   }
   $('site-message').textContent='Predicting the reference and edited duplex…';
   const job=await predict([ref,edited],[dose]);
   if(!stillCurrent())return;
   const a=point(ref,dose),b=point(edited,dose);
   if(!job||a?.job_id!==job||b?.job_id!==job)throw Error('Comparison incomplete. Review the inputs and run again.');
   const delta=b.value-a.value;
   const values=[[ref.name,a.value.toFixed(1)+'%'],[edited.name,b.value.toFixed(1)+'%'],['Difference',formatDifference(delta)+' pp']];
   for(const [name,value] of values){
    const box=document.createElement('div'),label=document.createElement('small'),reading=document.createElement('strong');
    label.textContent=name;reading.textContent=value;box.append(label,reading);$('site-readings').append(box);
   }
   $('site-output').hidden=false;$('site-message').textContent='Compared at '+formatDose(dose)+' nM.';
  }catch(error){if(stillCurrent())$('site-message').textContent=error.message;}
  finally{sitePending=false;updateButtons();}
 });
}

async function init(){
 bindSiteEditor();
 bindReview();
 bindExploration();
 setupSample();
 let saved=null;
 try{saved=JSON.parse(localStorage.getItem(STORE)||'null');}catch{}
 hasWorkspace=Boolean(saved&&Array.isArray(saved.candidates)&&saved.candidates.length&&saved.candidates.length<=64&&Array.isArray(saved.selected)&&saved.results);
 if(hasWorkspace){
  state=saved;
  state.active=state.candidates.some(c=>c.id===state.active)?state.active:state.candidates[0].id;
  if(!state.resultsView)state.resultsView=state.tab==='compare'?'table':'curves';
  if(['dose','compare'].includes(state.tab))state.tab='results';
  restoreDoseSettings();
 }
 if(!location.hash)history.replaceState(null,'','#'+(hasWorkspace?(state.tab==='results'?'results':'design'):'home'));
 displayPage(locationPage());
 window.addEventListener('hashchange',()=>{
  for(const dialog of document.querySelectorAll('.review-dialog[open]'))dialog.close();
  window.scrollTo(0,0);followLocation();
 });
 document.querySelectorAll('[data-open]').forEach(b=>b.addEventListener('click',()=>showTab(b.dataset.open)));
 document.querySelectorAll('[data-results-view]').forEach(b=>b.addEventListener('click',()=>{setResultsView(b.dataset.resultsView);persist();}));
 $('new-candidate').addEventListener('click',newCandidate);$('duplicate').addEventListener('click',duplicateCandidate);$('remove-candidate').addEventListener('click',removeCandidate);
 $('save-candidate').addEventListener('click',()=>saveCandidate());$('load-example').addEventListener('click',()=>loadExample());$('export-inputs').addEventListener('click',exportInputs);
 $('candidate-name').addEventListener('input',e=>{const c=active();c.name=e.target.value;markEdited(c);});
 for(const role of ['guide','passenger'])$(role+'-sequence').addEventListener('input',e=>editSequence(role,e.target.value));
 $('mod-strand').addEventListener('change',e=>{selectedRole=e.target.value;selectedPosition=1;$('mod-positions').value=1;renderDuplex();renderModOptions();});
 $('mod-category').addEventListener('change',()=>{$('mod-search').value='';renderModOptions();});$('mod-search').addEventListener('input',renderModOptions);$('mod-type').addEventListener('change',renderModDescription);
 $('all-positions').addEventListener('click',()=>{$('mod-positions').value='1-'+active()[selectedRole].sequence.length;});$('apply-modification').addEventListener('click',applyModification);
 $('single-dose').addEventListener('input',()=>{forgetExactDose('single-dose');renderPrediction();persist();});
 for(const id of ['single-dose','comparison-dose'])$(id).addEventListener('blur',()=>{const d=readDoseField(id);if(Number.isFinite(d)&&d>0)writeDoseField(id,d);persist();});
 $('run-prediction').addEventListener('click',()=>{try{predict([active()],[requestedDose()]);}catch(e){notify(e.message,true);}});
 $('run-sweep').addEventListener('click',()=>{try{predict(selectedCandidates(),resultDoses());}catch(e){notify(e.message,true);}});
 $('run-comparison').addEventListener('click',()=>{try{predict(comparisonCandidates(),[comparisonDose()]);}catch(e){notify(e.message,true);}});
 function gridChanged(){
  state.pinnedDose=null;
  try{const grid=resultDoses();let d;try{d=comparisonDose();}catch{d=grid[0];}const nearest=grid.reduce((best,x)=>Math.abs(Math.log10(x/d))<Math.abs(Math.log10(best/d))?x:best,grid[0]);writeDoseField('comparison-dose',nearest);writeDoseField('single-dose',nearest);}catch{}
  renderExplorer();renderCompare();renderPrediction();persist();
 }
 for(const id of ['dose-min','dose-max','dose-points','custom-doses'])$(id).addEventListener('input',gridChanged);
 $('dose-mode').addEventListener('change',gridChanged);
 $('comparison-dose').addEventListener('input',()=>{forgetExactDose('comparison-dose');try{const d=comparisonDose();state.pinnedDose=d;writeDoseField('single-dose',d);chartController?.select(d);}catch{state.pinnedDose=null;chartController?.select(NaN);}renderPrediction();renderResultTable();renderCompare();persist();});
 for(const id of ['reference-candidate','chart-reference'])$(id).addEventListener('change',()=>{state.referenceId=$(id).value;renderExplorer();renderCompare();persist();});
 $('chart-metric').addEventListener('change',()=>{state.chartMetric=$('chart-metric').value;renderExplorer();persist();});
 $('chart-candidate').addEventListener('change',()=>setChartCandidate($('chart-candidate').value));
 $('export-delta-csv').addEventListener('click',exportDifferences);
 $('save-dose-figure').addEventListener('click',saveSVG);$('export-dose-csv').addEventListener('click',exportResults);$('export-comparison-csv').addEventListener('click',exportComparison);
 $('import-csv').addEventListener('click',()=>$('csv-file').click());$('csv-file').addEventListener('change',async e=>{
  const file=e.target.files[0];if(!file)return;
  try{const result=await api('/api/import',{csv:await file.text()});if(state.candidates.length+result.candidates.length>64)throw Error('Import would exceed 64 candidates.');
   const added=result.candidates.map(c=>({...c,id:newID(),unsaved:false}));state.candidates.push(...added);state.selected.push(...added.map(c=>c.id));state.active=added[0].id;persist();renderAll();notify(`Imported ${added.length} candidates. Existing candidates were retained.`);
  }catch(err){notify(err.message,true);}finally{e.target.value='';}
 });
 try{
  catalog=await api('/api/catalog');await health();
  if(!hasWorkspace)await loadExample(true);
  workspaceReady=true;renderAll();followLocation();
  if(location.hash==='#design'){
   const review=new URLSearchParams(location.search).get('review');
   if(review==='screening')requestAnimationFrame(()=>$('safety-review').scrollIntoView({block:'center'}));
   if(review==='offtarget'||review==='toxicity')openReview(review==='offtarget'?'sequence':'viability');
  }
 }catch(e){notify(e.message,true);}
 setInterval(health,5000);
 let resizeTimer;window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>renderExplorer(),120);});
}
init();
