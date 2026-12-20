// SPDX-License-Identifier: MIT
// Keep tickets in memory. Never send song data to a third-party origin.
const fallback='The music pool could not be reached. Check your connection and try again.';
const messages={
 offline:'No music node is online. Save the brief and try again later.',
 busy:'The pool is temporarily unavailable. Try again shortly.',
 invalid:'Check your track settings and try again.',
 active:'This connection already has a track in progress.',
 full:'The music queue is full. Save your brief and try later.',
 limit:'This connection has reached the free limit of three renders per hour.',
 gone:'This track is no longer available.',
 audio:'This WAV could not be verified. Try downloading again.'
};
const error=code=>new Error(Object.hasOwn(messages,code)?messages[code]:fallback);
async function request(op,body={}){
 const base=document.querySelector('meta[name="opdis-pool"]')?.content||'/wp-json/opdis-music/v1/';
 const url=new URL(base,location.origin);
 if(url.origin!==location.origin)throw error();
 if(url.searchParams.has('rest_route'))url.searchParams.set('rest_route',url.searchParams.get('rest_route')+op);
 else url.pathname+=op;
 const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),25000);
 let response,data;
 try{
  response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    mode:'same-origin',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:abort.signal});
  data=await response.json()
 }catch{throw error()}
 finally{clearTimeout(timer)}
 if(!response.ok||data?.error||typeof data!=='object'||!data)throw error(data?.error);
 return data
}
export async function poolStatus(){
 const d=await request('status');
 if(![d.online,d.busy,d.queued].every(n=>Number.isSafeInteger(n)&&n>=0)||d.busy>d.online)throw error();
 return d
}
export async function submitSong({style,lyrics,seconds,seed,instrumental}){
 const d=await request('submit',{style,lyrics,seconds,seed,instrumental,consent:true});
 if(d.state!=='queued'||!/^[0-9a-f]{64}$/.test(d.ticket))throw error();
 return d
}
export async function songStatus(ticket){
 const d=await request('poll',{ticket});
 if(!['queued','running','done','failed','expired','cancelled'].includes(d.state))throw error();
 return d
}
export async function cancelSong(ticket){
 const d=await request('cancel',{ticket});
 if(!['cancelled','expired'].includes(d.state))throw error();
 return d
}
const part=196608,max=90*192000+44;
export async function fetchSong(ticket,chunks){
 if(!Number.isInteger(chunks)||chunks<1||chunks>Math.ceil(max/part))throw error('audio');
 const results=new Array(chunks);
 let next=0;
 async function receive(){
  while(next<chunks){
   const index=next++;
   const {data}=await request('chunk',{ticket,index});
   if(!data||typeof data!=='string'||data.length>262144)throw error('audio');
   let raw;
   try{raw=atob(data)}catch{throw error('audio')}
   if(raw.length%4||(index<chunks-1&&raw.length!==part))throw error('audio');
   const a=results[index]=new Uint8Array(raw.length);
   for(let j=0;j<a.length;j++)a[j]=raw.charCodeAt(j);
  }
 }
 await Promise.all(Array.from({length:Math.min(chunks,3)},receive));
 const file=new Blob(results,{type:'audio/wav'});
 if(file.size>max||file.size<48||results[0].length<44)throw error('audio');
 const v=new DataView(results[0].buffer),n=i=>v.getUint32(i,true),w=i=>v.getUint16(i,true);
 const id=i=>String.fromCharCode(...results[0].subarray(i,i+4));
 if(id(0)!=='RIFF'||n(4)!==file.size-8||id(8)!=='WAVE'||id(12)!=='fmt '||n(16)!==16||
   w(20)!==1||w(22)!==2||n(24)!==48000||n(28)!==192000||w(32)!==4||w(34)!==16||
   id(36)!=='data'||n(40)!==file.size-44)throw error('audio');
 return file
}
