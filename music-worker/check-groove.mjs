import assert from 'node:assert/strict';
import {renderLoop} from './workspace/assets/groove.js';

async function inspect(style,bpm,seed){
 const tic=performance.now();
 const out=await renderLoop({style,bpm,seed});
 const ms=Math.round(performance.now()-tic);
 const w=new DataView(await out.arrayBuffer());
 const n=Math.round(44100*16*60/bpm);
 assert.equal(out.type,'audio/wav');
 assert.equal(w.byteLength,n*4+44);
 assert.equal(w.getUint32(0),0x52494646);
 assert.equal(w.getUint32(4,true),w.byteLength-8);
 assert.equal(w.getUint32(8),0x57415645);
 assert.equal(w.getUint32(16,true),16);
 assert.equal(w.getUint16(20,true),1);
 assert.equal(w.getUint16(22,true),2);
 assert.equal(w.getUint32(24,true),44100);
 assert.equal(w.getUint32(28,true),176400);
 assert.equal(w.getUint16(34,true),16);
 assert.equal(w.getUint32(36),0x64617461);
 assert.equal(w.getUint32(40,true),n*4);
 let side=0,left=0,right=0,peak=0,sum=0,maxStep=0,join;
 const x=new Int16Array(w.buffer,44);
 for(let i=0;i<n;i++){
  const l=x[i*2]/32768,r=x[i*2+1]/32768;
  left+=l*l;right+=r*r;side+=(l-r)**2;
  peak=Math.max(peak,Math.abs(l),Math.abs(r));
  sum+=l+r;
  const j=(i+n-1)%n, step=Math.max(Math.abs(l-x[j*2]/32768),Math.abs(r-x[j*2+1]/32768));
  maxStep=Math.max(maxStep,step);
  if(!i)join=step;
 }
 const rms=Math.sqrt((left+right)/(n*2)), width=Math.sqrt(side/n)/rms;
 console.log(style,bpm,{ms,peak,rms,dc:sum/(n*2),width,join,maxStep});
 assert(peak>.85&&peak<.87&&rms>.065&&rms<.43);
 assert(width>.02&&width<1);
 assert(Math.abs(sum/(n*2))<.02);
 assert(join<.07);
 return x;
}
for (const [style,bpm] of [['Detroit hip-hop',88],['Neo soul',82],['Cinematic',74],['House',124],['Piano',40],['Techno',240]])await inspect(style,bpm,882);
assert.deepEqual(await inspect('soul',130,'1'),await inspect('soul',130,1));
assert.notDeepEqual(await inspect('club',120,1),await inspect('club',120,2));
await assert.rejects(renderLoop({style:'soul',bpm:39,seed:1}));
await assert.rejects(renderLoop({style:'soul',bpm:241,seed:1}));
await assert.rejects(renderLoop({style:'soul',bpm:122,seed:0}));
