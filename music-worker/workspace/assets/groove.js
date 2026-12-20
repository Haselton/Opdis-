// SPDX-License-Identifier: MIT
// Four-bar local synthesizer. Pattern, key, dynamics and performance depend on the seed.
// Only the preset vocabulary, tempo and seed affect the sound. No inference or uploads.
const hz = 44100, tau = 2 * Math.PI;
const wave = Float64Array.from({length:8193}, (_,i)=>Math.sin(tau*i/8192));
function sin(phase) {
  const x=phase*8192, i=Math.floor(x), p=i&8191;
  return wave[p]+(x-i)*(wave[p+1]-wave[p]);
}
function pcm(left,right) {
  const n=left.length, bytes=new ArrayBuffer(44+4*n), v=new DataView(bytes);
  function tag(p,s){for(const c of s)v.setUint8(p++,c.charCodeAt(0))}
  function u32(p,x){v.setUint32(p,x,true)}
  function u16(p,x){v.setUint16(p,x,true)}
  tag(0,'RIFF');u32(4,bytes.byteLength-8);tag(8,'WAVEfmt ');u32(16,16);
  u16(20,1);u16(22,2);u32(24,hz);u32(28,hz*4);u16(32,4);u16(34,16);
  tag(36,'data');u32(40,n*4);
  let peak=0,dcL=0,dcR=0;
  for(let i=0;i<n;i++){dcL+=left[i];dcR+=right[i]}
  dcL/=n;dcR/=n;
  for(let i=0;i<n;i++){
    const l=left[i]=Math.tanh((left[i]-dcL)*1.02);
    const r=right[i]=Math.tanh((right[i]-dcR)*1.02);
    peak=Math.max(peak,Math.abs(l),Math.abs(r))
  }
  const gain=28200/Math.max(.01,peak);
  for(let i=0;i<n;i++){
    v.setInt16(44+4*i,Math.round(left[i]*gain),true);
    v.setInt16(46+4*i,Math.round(right[i]*gain),true)
  }
  return new Blob([bytes],{type:'audio/wav'})
}
// Bass, then close inversions from low to high, in MIDI semitones.
const scores=[
 [[38,53,57,60,64],[34,53,57,60,62],[31,53,57,58,62],[33,52,55,58,61]],
 [[36,51,55,58,62,65],[41,51,55,57,62,65],[34,50,53,57,60,65],[31,50,53,56,59,63]],
 [[38,50,57,62,65],[34,53,58,62,65],[41,53,57,60,65],[36,52,55,60,62]],
 [[30,52,56,57,61],[33,52,56,59,61],[38,52,54,57,61],[37,52,56,59,63]]
];
export async function renderLoop({style='',bpm,seed}={}) {
  bpm=Number(bpm);seed=Number(seed);
  if(!Number.isInteger(bpm)||bpm<40||bpm>240||!Number.isInteger(seed)||seed<1||seed>2147483646)throw Error('Check tempo and seed.');
  const type=/^\s*(?:detroit|hip[ -]?hop|boom[ -]?bap|trap)/i.test(style)?0:
     /^\s*(?:neo[ -]?soul|soul|jazz)/i.test(style)?1:/^\s*(?:deep )?house/i.test(style)?3:
     /cinema|orchestr|score|strings?|ambient|film|epic|trailer/i.test(style)?2:
     /house|techno|disco|club|dance|edm|garage/i.test(style)?3:/soul|jazz|r\s*(?:&|n)\s*b|funk|smooth/i.test(style)?1:0;
  const soul=type===1, film=type===2, club=type===3;
  const step=15/bpm, n=Math.round(64*step*hz);
  const l=new Float32Array(n),r=new Float32Array(n),send=new Float32Array(n);
  function rnd(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
  rnd();rnd();
  const transpose=Math.floor(rnd()*5)-2, swing=[.09,.17,0,.045][type]+.03*rnd();
  const start=s=>((Math.round((s+(s%2===1?swing:0))*step*hz)%n)+n)%n;
  const variant=rnd()<.5;
  // Every voice wraps back to the downbeat, preserving tails and early pickups.
  function note(s,pitch,steps,volume,pan,voice='keys') {
    const f=440*2**((pitch+transpose-69)/12)/hz;
    const bass=voice==='bass', pad=voice==='pad', top=voice==='top';
    const dur=step*steps, release=pad ? 0.52:bass ? 0.045:top ? 0.34:.20;
    const count=Math.round(hz*(dur+release));
    const attack=1/(hz*(pad ? 0.36:bass ? 0.005:film ? 0.009:.003));
    const drop=Math.exp(-(pad ? 0.24:bass?(soul?1.55:.55):top?2.25:film?1.28:soul?1.74:2.75)/hz);
    const bright=Math.exp(-(soul?10:6)/hz);
    const wet=pad ? 0.38:bass?0:film ? 0.67:top ? 0.56:.25;
    let pos=(start(s)+Math.floor((bass?0:rnd()*.008)*hz))%n;
    let decay=volume, bite=1;
    const pl=Math.sqrt(1-pan),pr=Math.sqrt(1+pan);
    for(let i=0;i<count;i++){
      const a=i*f, env=decay*Math.min(1,i*attack,(count-i)/(release*hz));
      let x;
      if(bass){
        const b=a+.024*(1-bite);
        x=sin(b)+(.24+.31*bite)*sin(2*b)+(.08+(soul ? 0.31:.09)*bite)*sin(3*b)+.08*bite*sin(5*b)
      }else if(pad){
        x=.46*sin(a*.996)+.44*sin(a*1.004)+.24*sin(2.003*a)+.17*sin(2.992*a)+.10*sin(4.008*a)+.045*sin(a*5.013)
      }else if(soul||club){
        const mod=(club ? 0.14:.067)*bite*sin(2.006*a);
        x=.8*sin(a+mod)+.22*sin(a*1.003+mod)+.22*sin(2*a)+.16*bite*sin(4.003*a)
      }else{
        x=.64*sin(a)+.37*sin(a*1.0017)+(.22+.22*bite)*sin(a*2.0013)+.23*bite*sin(3.005*a)+.12*bite*bite*sin(5.018*a)
      }
      x*=env;l[pos]+=x*pl;r[pos]+=x*pr;send[pos]+=x*wet;
      decay*=drop;bite*=bright;if(++pos===n)pos=0
    }
  }
  function kick(s,vol) {
    const frames=Math.round(Math.min(.62,step*3.7)*hz);
    let p=start(s), freq=film?47:club?53:56, a=0, sweep=1, body=1;
    const decay=Math.exp(-(film?5.7:club?9:10.5)/hz);
    for(let i=0;i<frames;i++) {
      a+=(freq+174*sweep)/hz;
      const x=vol*Math.min(1,i/42,(frames-i)/580)*body*(sin(a)+.19*sin(2*a)+.115*sweep*(rnd()*2-1));
      l[p]+=x;r[p]+=x;if(film)send[p]+=.29*x;
      sweep*=.99805;body*=decay;if(++p===n)p=0
    }
  }
  function noise(s,kind,v,pan=0){
    const sn=kind==='snare',open=kind==='open';
    const count=Math.round(hz*(sn ? 0.31:open?Math.min(.32,step*1.8):.087));
    const fade=Math.exp(-(sn?17:open?14:66)/hz);
    let p=start(s),low=0,band=0,body=1;
    for(let i=0;i<count;i++){
      const white=2*rnd()-1;
      low+=(white-low)*(sn ? 0.12:.68);
      band+=(white-band)*(sn ? 0.63:.97);
      const a=i/hz;
      let x=sn?1.46*(band-low)+.52*sin(192*a+.87*(1-body))+.31*sin(337*a):
         1.9*(band-low)+.099*sin(6630*a+.29*sin(3821*a))+.07*sin(9440*a);
      if(sn&&club&&i<1340)x*=.5+.55*sin(a*96);
      x*=v*body*Math.min(1,i/27,(count-i)/128);
      l[p]+=x*(1-pan);r[p]+=x*(1+pan);send[p]+=x*(sn ? 0.37:.11);
      body*=fade;if(++p===n)p=0
    }
  }
  const motif=variant?[3,2,1,3,0]:[1,3,2,1,0];
  for(let bar=0;bar<4;bar++){
    // Yield between bars so smaller devices can update the controls.
    await new Promise(resolve=>setTimeout(resolve,0));
    const t=bar*16,[root,...chord]=scores[type][bar];
    const wide=bar%2===1;
    if(film){
      kick(t,.48);if(wide)kick(t+10,.27);
      note(t,root,15.7,.28,0,'bass');
      chord.forEach((k,j)=>note(t+j*.14,k-(j<2?12:0),15,.15,(j%2?1:-1)*.64,'pad'));
      [0,3,6,10,12].forEach((s,i)=>note(t+s,chord[motif[i]]+(i===1?12:0),6,i===0 ? 0.23:.155,(i-2)*.22,'top'));
      if(bar===3)note(t+14,chord[2]+12,4,.12,.25,'top');
      continue
    }
    const kicks=club?[0,4,8,12]:soul?(wide?[0,6,9,11]:[0,7,10]):wide?[0,3,7,10,14]:[0,6,10];
    kicks.forEach((s,i)=>kick(t+s,(club ? 0.82:.87)*(i===0?1:.84+.14*rnd())));
    for(const s of [4,12])noise(t+s+(club?0:.06),'snare',soul ? 0.29:.38);
    if(wide&&!club)noise(t+15,'snare',.067,-.12);
    for(let s=0;s<16;s++) {
      if(s%2===1&&rnd()>(soul ? 0.51:.24))continue;
      const open=club?s%4===2:wide&&s===14;
      noise(t+s,open?'open':'hat',(open ? 0.14:s%2 ? 0.046:s%4 ? 0.119:.085)*(.8+.27*rnd()),rnd()*.56-.28)
    }
    if(club){
      for(const s of [2,6,10,14])note(t+s,root+(s===10&&wide?12:0),1.72,.36,0,'bass');
      note(t+7,root+12,.72,.17,0,'bass')
    }else if(soul){
      note(t,root,5,.4,0,'bass');note(t+6,root+7,1.4,.28,0,'bass');
      note(t+8,root+12,1.1,.23,0,'bass');note(t+10,root,3.4,.36,0,'bass');
      note(t+15,scores[type][(bar+1)%4][0]-1,.8,.23,0,'bass')
    }else{
      note(t+.29,root,5.54,.45,0,'bass');note(t+6.32,root,2.21,.33,0,'bass');
      note(t+10.24,root,wide?3.36:5.22,.42,0,'bass');
      if(wide)note(t+14.2,root+12,1.55,.24,0,'bass')
    }
    const hits=club?[2,5,10,14]:soul?[0,7,10]:[0,wide?7:10];
    hits.forEach((s,i)=>chord.forEach((pitch,j)=>{
      note(t+s+.026*j,pitch,club?1.6:soul?(i===0?5.9:2.2):5,(i ? 0.084:.127)*(.88+.18*rnd()),(j-1.7)*.33)
    }));
    if(club||bar===2)note(t,chord[2],15,.058,.32,'pad');
    const phrase=wide?[2,6,9,14]:variant?[3,6,11]:[2,7,13];
    phrase.forEach((s,i)=>note(t+s,chord[motif[(i+bar%2)%5]]+12,club?1.22:2.7,(club ? 0.089:.099)*(1-.11*i),.42-.23*i,'top'))
  }
  // Decorrelated room reflections and tempo-synced stereo throws.
  const taps=[[.025,.18,.08],[.043,.094,.16],[.063,-.1,.075],[.081,.07,-.11],[.109,.098,.04],[.157,.033,.09],
    [step*3,.28,.06],[step*6,.04,.18],[step*9,.107,.028],[step*12,.02,.067]];
  for(const [time,vl,vr] of taps){
    let j=(n-Math.round(time*hz))%n;
    for(let i=0;i<n;i++){l[i]+=send[j]*vl;r[i]+=send[j]*vr;if(++j===n)j=0}
  }
  return pcm(l,r)
}
