import {icon as I} from './ui.js?v=130';
import {poolStatus,submitSong,songStatus,fetchSong,cancelSong} from './pool-client.js?v=130';

// Session-only state. The ticket is never included in a URL, project or chat.
const seed=()=>1+crypto.getRandomValues(new Uint32Array(1))[0]%2147483646;
const fresh=()=>({style:'',lyrics:'',seconds:30,bpm:92,seed:seed(),instrumental:true});
let draft=fresh(),incoming='',job=null,sketch=null,view=null,disconnect=()=>{};
const editor=new URL('opdis-wav-studio.html',import.meta.url).href;
const styles=[
 ['Detroit hip-hop','Detroit hip-hop, deep sub-bass, clipped snares, dark piano, sparse late-night groove',88],
 ['Neo soul','Neo soul, warm electric piano, live bass, shuffled drums, intimate and unhurried',82],
 ['Cinematic','Cinematic, felt piano, swelling low strings, distant brass and a slow, tense build',74],
 ['House','Deep house, syncopated bass, crisp hats, luminous pads, steady four-on-the-floor rhythm',124]
];
const length=s=>Array.from(s).length;
const numeric=(s,lo,hi)=>Number.isSafeInteger(Number(s))&&Number(s)>=lo&&Number(s)<=hi;
const combined=d=>d.style.trim()+', '+Number(d.bpm)+' BPM';
const valid=d=>typeof d?.style==='string'&&length(d.style)<=470&&typeof d.lyrics==='string'&&(d.instrumental||length(d.lyrics)<=2800)&&
 [30,60,90].includes(d.seconds)&&typeof d.instrumental==='boolean'&&numeric(d.bpm,40,240)&&numeric(d.seed,1,2147483646);
const ready=d=>valid(d)&&d.style.trim()&&(d.instrumental||d.lyrics.trim())&&length(combined(d))<=480;
const data=d=>({style:combined(d),lyrics:d.instrumental?'':d.lyrics.trim(),seconds:d.seconds,seed:Number(d.seed),instrumental:d.instrumental});
function save(blob,file){
 const a=document.createElement('a'),url=URL.createObjectURL(blob);
 a.download=file;a.href=url;document.body.append(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),60000)
}
function brief(d){
 const {style,lyrics,seconds,bpm,seed,instrumental}=d;
 return new Blob([JSON.stringify({format:'OPDIS Music 1',style,lyrics:instrumental?'':lyrics,seconds,bpm:Number(bpm),seed:Number(seed),instrumental},null,2)],{type:'application/json'})
}
export function setMusicPrompt(text){
 incoming=String(text||'').trim()
}
function arrangement(raw){
 const d=fresh(),tempo=raw.match(/\b([0-9]{2,3})\s*bpm\b/i);
 if(tempo&&numeric(tempo[1],40,240)){
  d.bpm=Number(tempo[1]);raw=raw.replace(tempo[0],'').replace(/\s+(at|in)\s*([,.!?]|$)/ig,'$2').replace(/\s+([,.!?])/g,'$1')
 }
 const seconds=raw.match(/\b(30|60|90)[ -]*(?:s|sec|seconds?)\b/i);
 if(seconds)d.seconds=Number(seconds[1]);
 d.instrumental=/\binstrumental|no vocals|without vocals/i.test(raw)||!/\b(?:lyrics?|song|singer|singing|vocals?|verse|chorus)\b/i.test(raw);
 d.style=Array.from(raw).slice(0,470).join('');
 return d
}
function grooves(){
 // Decorative record sleeve. No generated audio is implied by the illustration.
 let circles='',bars='';
 for(let i=0;i<21;i++)circles+='<circle cx="285" cy="83" r="'+(34+2.6*i)+'"/>';
 for(let i=0;i<76;i++){
  const h=Math.round(3+Math.pow(Math.sin(i/5.32),2)*(16+15*Math.cos(i/9.48))*(.45+.55*Math.abs(Math.cos(i*1.7))));
  bars+='M'+(4*i)+' '+(83-h)+'v'+2*h
 }
 return '<svg class="om-art" viewBox="0 0 374 166" aria-hidden="true"><defs><linearGradient id="omDisc" x2="1" y2="1"><stop stop-color="#67fff1"/><stop offset=".44" stop-color="#279eb8"/><stop offset="1" stop-color="#8870e8"/></linearGradient><linearGradient id="omFade"><stop stop-color="#87eef5" stop-opacity="0"/><stop offset=".77" stop-color="#84ffe6"/><stop offset="1" stop-color="#91baff" stop-opacity="0"/></linearGradient></defs><g fill="none" stroke="url(#omDisc)" stroke-width="1" opacity=".62">'+circles+'</g><circle cx="285" cy="83" r="29" fill="url(#omDisc)"/><circle cx="285" cy="83" r="5" fill="#0d1b29"/><g stroke="url(#omFade)" stroke-width="2.2" stroke-linecap="round"><path d="'+bars+'"/></g></svg>'
}
function render(){
 return `<header class="om-head"><div><div class="om-eyebrow">Free · Noncommercial · No signup</div>
 <h1>OPDIS <span>Music</span></h1><p>Sketch a song or an instrumental. Render it on the shared GPU pool.</p></div>${grooves()}</header>
 <div id="om-incoming" class="om-inline" hidden><span>Keep this project or start from your new chat prompt.</span><button id="om-use">Use new prompt</button><button id="om-keep">Keep project</button></div>
 <div id="om-info" role="status" hidden></div>
 <div class="om-grid">
 <div class="om-left">
 <section class="om-box om-controls">
 <div class="om-line"><h2>Track settings</h2><button class="om-text" id="om-import">${I('file',15)}Load brief</button>
 <input type="file" id="om-file" accept=".json,application/json" hidden></div>
 <fieldset id="om-field"><legend class="om-sr">Track details</legend>
 <div class="om-toggle" role="group" aria-label="Track type"><button data-kind="inst">${I('music',17)}Instrumental</button><button data-kind="song">${I('voice',17)}Song</button></div>
 <div class="om-line"><label for="om-style">Describe the sound</label><span class="om-count" id="om-count"></span></div>
 <textarea id="om-style" rows="3" aria-describedby="om-count" maxlength="942" placeholder="Dusty drums, a deep warm bassline and a lonely piano. Late-night drive through the city."></textarea>
 <div class="om-ideas" role="group" aria-label="Try a style">${styles.map(([label],i)=>'<button data-preset="'+i+'">'+label+'</button>').join('')}</div>
 <div id="om-vocals" hidden><div class="om-line"><label for="om-lyrics">Your lyrics</label><span class="om-count" id="om-words"></span></div>
 <textarea id="om-lyrics" rows="5" maxlength="5602" aria-describedby="om-words" placeholder="[Verse]&#10;One sung line at a time&#10;&#10;[Chorus]"></textarea>
 <div class="om-note">Try [Verse] and [Chorus] on their own lines. Put the language and vocal style in the description.</div></div>
 <div class="om-knobs"><div><div class="om-label">Maximum length</div>
 <div class="om-length" role="group" aria-label="Maximum length">${[30,60,90].map(n=>'<button data-sec="'+n+'">'+n+' s</button>').join('')}</div></div>
 <div><label for="om-bpm">Tempo</label><div class="om-tempo"><input id="om-bpm" type="number" min="40" max="240" step="1" inputmode="numeric"><span>BPM</span></div></div></div>
 <details class="om-seed"><summary>Variation seed</summary>
 <p class="om-note">Change the seed for a new take. The same settings can still produce small differences.</p>
 <div class="om-line"><input aria-label="Variation seed" id="om-seed" type="number" min="1" max="2147483646" step="1" inputmode="numeric"><button class="om-btn" id="om-roll">${I('again',15)}Randomize</button></div></details>
 </fieldset>
 </section>
 <section class="om-box om-sketch">
 <div class="om-line"><h2>Beat sketch</h2><span class="om-local">${I('cpu',14)}On device</span></div>
 <p class="om-note">Synthesize a free four-bar loop using the closest style preset, tempo and seed. This local sketch has no vocals and runs separately from the GPU render.</p>
 <button class="om-btn" id="om-beat">${I('music',17)}Make beat sketch</button>
 <p class="om-note" id="om-beat-status" role="status" hidden></p>
 <div id="om-loop" hidden>
 <audio id="om-player" aria-label="Local beat sketch" loop controls preload="metadata"></audio>
 <div class="om-line"><button class="om-text" id="om-beat-wav">${I('export',16)}Save WAV</button>
 <button class="om-text" id="om-beat-edit">Edit in WAV Studio ${I('link',14)}</button></div>
 </div></section>
 </div>
 <div class="om-right">
 <section class="om-box om-pool"><div class="om-line"><h2>Shared GPU pool</h2>
 <button class="om-text" id="om-refresh" aria-label="Refresh pool status">${I('again',16)}Refresh</button></div>
 <div class="om-network" id="om-network" role="status"><b id="om-state">Checking availability…</b><div id="om-detail"></div></div>
 <button class="om-text" id="om-jump" hidden>${I('music',16)}Try a beat sketch on this device ${I('arrow',14)}</button>
 <div id="om-submitbox">
 <p class="om-note om-limits">Up to 3 tracks per hour per IP address, one at a time.</p>
 <label class="om-check" for="om-consent"><input id="om-consent" type="checkbox"><span>I have rights to this material and agree to send my track settings and any lyrics to HMG and a trusted GPU operator.</span></label>
 <p id="om-privacy" class="om-note">Keep private details out. Pool jobs and audio expire one hour after submission. You can delete them sooner.</p>
 <button class="om-btn om-main" id="om-generate" disabled>${I('spark',18)}Generate music</button>
 <p class="om-note" id="om-hint" aria-live="polite"></p></div>
 <div id="om-run" hidden><div id="om-progress" role="status"></div>
 <audio id="om-audio" aria-label="Rendered track" controls preload="metadata" hidden></audio>
 <button class="om-btn om-main" id="om-wav" hidden>${I('export',17)}Download WAV</button>
 <button class="om-btn" id="om-edit" hidden>${I('music',17)}Edit in WAV Studio</button>
 <button class="om-btn" id="om-zip" hidden>${I('file',17)}Download project ZIP</button>
 <div class="om-line"><button class="om-text" id="om-retry">Check again</button><button class="om-text" id="om-remove">Cancel job</button></div>
 <div class="om-inline" id="om-confirm" hidden><span id="om-warning"></span><button id="om-yes">Confirm</button><button id="om-no">Go back</button></div>
 <p class="om-note">Keep this tab open. You can return here from chat. The pool copy expires after one hour.</p></div>
 <p class="om-error" id="om-error" role="alert" hidden></p></section>
 <section class="om-box om-save"><h2>Keep your project</h2>
 <p class="om-note">Your draft stays in this tab until you reload or close it. Save the settings and active lyrics to resume later with <strong>Load brief</strong>.</p>
 <button class="om-btn" id="om-brief">${I('export',16)}Save brief</button>
 <a id="om-studio" target="_blank" rel="noopener noreferrer" href="${editor}">${I('music',16)}Open WAV Studio ${I('link',14)}</a>
 <p class="om-note">Open a downloaded WAV there to trim, fade or reverse it.</p></section>
 </div></div>`
}

const active=j=>j&&['queued','running','done'].includes(j.state)&&!j.blob;
function privateText(d){
 const text=d.style+'\n'+(d.instrumental?'':d.lyrics);
 return window.HMGOpdisGuide?.sensitive(text)||/[^\s@]+@[^\s@]+\.[^\s@]+|\b(?:passcode|password|private key|api key|auth token)\s*(?:is\b|[:=])/i.test(text)
}
function problem(d){
 if(!numeric(d.bpm,40,240))return 'Use a whole tempo from 40 to 240 BPM.';
 if(!numeric(d.seed,1,2147483646))return 'Use a seed from 1 to 2147483646 or randomize it.';
 if(!d.style.trim())return 'Describe your sound or choose a style.';
 if(!d.instrumental&&!d.lyrics.trim())return 'Add your lyrics or switch to Instrumental.';
 if(!ready(d))return 'Shorten your description or lyrics.';
 if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(d.style+(d.instrumental?'':d.lyrics)))return 'Remove control characters from the text.';
 if(privateText(d))return 'Remove private or account details before sending.';
 return ''
}
async function checkJob(){
 const j=job;
 if(!active(j)||j.checking||j.removing||!view||document.hidden)return;
 j.checking=true;j.error='';view.paint();
 try{
  const result=await songStatus(j.ticket);
  if(job!==j||j.removing)return;
  j.state=result.state;view?.paint();
  if(j.state==='done'&&view&&!document.hidden){
   const blob=await fetchSong(j.ticket,result.chunks);
   if(job!==j||j.removing)return;
   j.blob=blob;j.url=URL.createObjectURL(blob)
  }
 }catch(e){
  if(!j.removing)j.error=e.message||'Could not check this job. Try again.'
 }finally{
  j.checking=false;if(job===j)view?.paint()
 }
}
function clearJob(j){
 if(job!==j)return;
 if(j.url)URL.revokeObjectURL(j.url);
 job=null;view?.paint();view?.refresh()
}
async function removeJob(){
 const j=job;
 if(!j||j.removing||!j.ticket)return;
 j.removing=true;j.error='';view?.paint();
 try{await cancelSong(j.ticket);clearJob(j)}
 catch(e){j.error=e.message||'Could not confirm deletion. Try again.'}
 finally{j.removing=false;if(job===j)view?.paint()}
}
async function project(j){
 if(!j?.blob||j.packing)return;
 j.packing=true;j.error='';view?.paint();
 try{
  const {makeZIP}=await import('./files.js?v=130');
  const files=[{name:'track.wav',blob:j.blob},{name:'brief.json',blob:brief(j.draft)}];
  if(!j.draft.instrumental)files.push({name:'lyrics.txt',blob:new Blob([j.draft.lyrics],{type:'text/plain;charset=utf-8'})});
  const zip=await makeZIP(files);
  if(j===job)save(zip,'OPDIS-Music.zip')
 }catch{j.error='Could not package the project. Try again or download the WAV and brief separately.'}
 finally{j.packing=false;if(job===j)view?.paint()}
}
export function showMusic(container,tab,api){
 api=api||tab||{};
 disconnect();
 const root=document.createElement('div');
 root.className='om';root.innerHTML=render();container.replaceChildren(root);
 const $=id=>root.querySelector('#om-'+id),all=s=>root.querySelectorAll(s);
 const consent=$('consent'),audio=$('audio'),player=$('player');
 let pool=null,checking=false,verifying=false,issue='',loopURL='';
 const live=()=>view===here&&root.isConnected;
 const loopSettings=()=>({style:draft.style.trim(),bpm:Number(draft.bpm),seed:Number(draft.seed)});
 function releaseLoop(){
  if(!loopURL)return;
  player.pause();player.removeAttribute('src');player.load();
  URL.revokeObjectURL(loopURL);loopURL=''
 }
 function paintLoop(){
  if(sketch&&sketch.key!==JSON.stringify(loopSettings()))sketch=null;
  const playable=!!sketch?.blob;
  if(!playable)releaseLoop();
  if(playable&&!loopURL){loopURL=URL.createObjectURL(sketch.blob);player.src=loopURL}
  const validNumbers=numeric(draft.bpm,40,240)&&numeric(draft.seed,1,2147483646);
  $('loop').hidden=!playable;$('beat').hidden=playable;
  $('beat').disabled=!!sketch?.working||!validNumbers;
  $('beat-edit').hidden=!api.editAudio;
  const status=$('beat-status');
  status.textContent=!validNumbers?'Check your tempo and seed.':sketch?.working?'Synthesizing a loop…':
   playable?'Play on repeat. Change the sound, tempo or seed for a new sketch.':sketch?.error||'';
  status.hidden=!status.textContent
 }
 $('beat').onclick=async()=>{
  if(!live()||$('beat').disabled||sketch?.blob)return;
  const settings=loopSettings(),current=sketch={key:JSON.stringify(settings),working:true};
  paintLoop();
  try{
   const {renderLoop}=await import('./groove.js?v=130');
   if(current===sketch)current.blob=await renderLoop(settings)
  }catch{current.error='Could not make a sketch on this device. Try again.'}
  finally{current.working=false;if(current===sketch)view?.paint()}
 };
 $('beat-wav').onclick=()=>{if(sketch?.blob)save(sketch.blob,'OPDIS-Beat-Sketch.wav')};
 $('beat-edit').onclick=()=>{if(sketch?.blob)api.editAudio(sketch.blob)};
 $('jump').onclick=()=>{
  const target=sketch?.blob?player:$('beat');
  root.querySelector('.om-sketch').scrollIntoView({block:'center'});target.focus({preventScroll:true})
 };
 player.onplay=()=>audio.pause();audio.onplay=()=>player.pause();
 function note(text){
  $('info').textContent=text;$('info').hidden=!text
 }
 function reset(){
  for(const key of ['style','lyrics','bpm','seed'])$(key).value=draft[key];
  consent.checked=false;issue='';paint()
 }
 function setPrompt(){
  if(!incoming||job||verifying)return;
  const raw=incoming;draft=arrangement(raw);incoming='';reset();
  note('Review your chat prompt and settings before sending.'+(length(raw)>470?' The description may have been shortened.':''))
 }
 function paint(){
  if(!live())return;
  paintLoop();
  const locked=!!job||verifying;
  $('incoming').hidden=!incoming;$('use').disabled=locked;
  $('field').disabled=locked;$('import').disabled=locked;
  $('brief').disabled=!valid(draft);
  $('count').textContent=length(draft.style)+' / 470';
  $('words').textContent=length(draft.lyrics)+' / 2800';
  $('style').setAttribute('aria-invalid',length(draft.style)>470);
  $('lyrics').setAttribute('aria-invalid',length(draft.lyrics)>2800);
  $('vocals').hidden=draft.instrumental;
  all('[data-kind]').forEach(b=>b.setAttribute('aria-pressed',(b.dataset.kind==='inst')===draft.instrumental));
  all('[data-sec]').forEach(b=>b.setAttribute('aria-pressed',Number(b.dataset.sec)===draft.seconds));
  all('[data-preset]').forEach(b=>b.setAttribute('aria-pressed',styles[b.dataset.preset][1]===draft.style));
  $('refresh').disabled=checking||verifying;
  $('submitbox').hidden=!!job;$('run').hidden=!job;
  const online=pool?.online>0,why=problem(draft);
  $('jump').hidden=!!(online||job||!$('network').dataset.up);
  if(job||why||!online)consent.checked=false;
  consent.disabled=!!why||!online||locked;
  $('generate').disabled=locked||!!why||!online||checking||!consent.checked;
  $('hint').textContent=verifying?'Confirming availability…':why||(!online?'Save your brief below while you wait.':consent.checked?'Ready to send your track to the pool.':'Review and agree above to generate.');
  $('error').textContent=job?.error||issue;
  $('error').hidden=!$('error').textContent;
  if(!job){
   if(audio.hasAttribute('src')){audio.pause();audio.removeAttribute('src');audio.load()}
   $('confirm').hidden=true;return
  }
  const j=job,done=!!j.blob,finished=['expired','cancelled'].includes(j.state);
  const labels={sending:'Sending your track…',queued:'Queued · Waiting for a GPU',running:'Rendering your track…',done:done?'Your track is ready':j.error?'WAV transfer interrupted':'Receiving your WAV…',failed:'Render failed. Delete this job to try again.',expired:'This job has expired.',cancelled:'Job cancelled.'};
  $('progress').textContent=j.removing?'Removing your job…':labels[j.state]||'Check your job again.';
  $('retry').hidden=!active(j);$('retry').disabled=!!(j.checking||j.removing);
  $('remove').disabled=!j.ticket||!!j.removing||!!j.packing;
  $('remove').textContent=finished?'Back to settings':j.state==='failed'||j.state==='done'?'Delete job':'Cancel job';
  for(const key of ['audio','wav','zip','edit'])$(key).hidden=!done;
  $('edit').hidden=!done||!api.editAudio;
  $('zip').disabled=!!(j.packing||j.removing);
  if(done&&audio.src!==j.url)audio.src=j.url;
  $('warning').textContent=(j.state==='done'?'Delete the pool copy and clear audio from this tab? Save downloads first.':'Remove this job from the pool?')+' Your settings will stay here.'
 }
 async function refresh(){
  if(!live()||checking||document.hidden)return false;
  checking=true;paint();
  try{
   const info=await poolStatus();
   if(!live())return false;
   if(!['online','busy','queued'].every(k=>Number.isSafeInteger(info[k])&&info[k]>=0))throw Error();
   pool=info;
   const {online,busy,queued}=pool;
   $('network').dataset.up=online?'yes':'no';
   $('state').textContent=online?online+' music node'+(online===1?'':'s')+' online':'No music nodes online';
   $('detail').textContent=online?busy+' busy · '+queued+' queued'+(busy>=online?' · New jobs will wait.':''):'You can still write and save a brief. Rendering opens when a trusted GPU connects.';
   return online>0
  }catch{
   if(!live())return false;
   pool=null;$('network').dataset.up='no';
   $('state').textContent='Pool status unavailable';
   $('detail').textContent='Refresh to try again. You can keep working on your brief.';
   return false
  }finally{checking=false;paint()}
 }
 $('generate').onclick=async()=>{
  if(!live()||$('generate').disabled||!consent.checked||job||problem(draft))return;
  issue='';verifying=true;paint();
  const available=await refresh();verifying=false;
  if(!live()||document.hidden||!available||!consent.checked||job||problem(draft)){paint();return}
  const j=job={state:'sending',draft:{...draft}};paint();
  try{
   const {ticket,state}=await submitSong(data(j.draft));
   j.ticket=ticket;j.state=state
  }catch(e){
   job=null;
   if(view)view.showError(e.message||'Request interrupted. Check the pool before trying again.')
  }
  view?.paint();view?.refresh()
 };
 $('retry').onclick=checkJob;
 $('remove').onclick=()=>{
  if(!job)return;
  if(['expired','cancelled'].includes(job.state)){clearJob(job);return}
  $('confirm').hidden=false;$('no').focus()
 };
 $('yes').onclick=()=>{$('confirm').hidden=true;removeJob()};
 $('no').onclick=()=>{$('confirm').hidden=true;$('remove').focus()};
 $('wav').onclick=()=>{if(job?.blob)save(job.blob,'OPDIS-Music.wav')};
 $('edit').onclick=()=>{if(job?.blob)api.editAudio(job.blob)};
 $('zip').onclick=()=>project(job);
 $('brief').onclick=()=>{if(valid(draft))save(brief(draft),'OPDIS-Music-brief.json')};
 $('import').onclick=()=>$('file').click();
 $('file').onchange=async()=>{
  const file=$('file').files[0];$('file').value='';
  if(!file||job||verifying)return;
  try{
   if(file.size>32768)throw Error();
   const o=JSON.parse(await file.text());
   if(!live()||job||verifying)return;
   if(o?.format!=='OPDIS Music 1'||!valid(o)||!Number.isInteger(o.bpm)||!Number.isInteger(o.seed))throw Error();
   const {style,lyrics,bpm,seconds,seed,instrumental}=o;
   draft={style,lyrics:instrumental?'':lyrics,bpm,seconds,seed,instrumental};
   reset();note('Brief loaded in this tab. Review the settings before generating.')
  }catch{note('Choose an OPDIS Music brief saved as JSON. Your settings are unchanged.')}
 };
 $('use').onclick=setPrompt;$('keep').onclick=()=>{incoming='';paint()};
 $('refresh').onclick=refresh;consent.onchange=paint;
 function change(patch){
  if(job||verifying)return;
  Object.assign(draft,patch);issue='';note('');consent.checked=false;paint()
 }
 for(const key of ['style','lyrics','seed','bpm'])$(key).oninput=()=>change({[key]:$(key).value});
 $('roll').onclick=()=>{change({seed:seed()});$('seed').value=draft.seed};
 all('[data-kind]').forEach(b=>b.onclick=()=>change({instrumental:b.dataset.kind==='inst'}));
 all('[data-sec]').forEach(b=>b.onclick=()=>change({seconds:Number(b.dataset.sec)}));
 all('[data-preset]').forEach(b=>b.onclick=()=>{
  const [,style,bpm]=styles[b.dataset.preset];
  change({style,bpm});$('style').value=style;$('bpm').value=bpm
 });
 const here=view={paint,refresh,showError:s=>{issue=s;paint()}};
 const resume=()=>{if(!document.hidden&&live()){refresh();checkJob()}};
 const poolTimer=setInterval(refresh,30000);
 const jobTimer=setInterval(()=>{if(live()&&!job?.error)checkJob()},6000);
 document.addEventListener('visibilitychange',resume);
 const observer=new MutationObserver(()=>{if(!root.isConnected&&view===here)disconnect()});
 observer.observe(container,{childList:true});
 disconnect=()=>{
  clearInterval(poolTimer);clearInterval(jobTimer);observer.disconnect();
  document.removeEventListener('visibilitychange',resume);
  audio.pause();releaseLoop();view=null;disconnect=()=>{}
 };
 if(incoming&&!job&&!draft.style.trim()&&!draft.lyrics.trim())setPrompt();else reset();
 resume()
}
