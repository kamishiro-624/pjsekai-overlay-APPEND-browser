/* ---------- MMW hit effects: glue between the stage data and MMWFX ---------- */
const FX_BASE='/assets/mmw/effects/0/',FX_RHO=.40;   /* RHO = assumed ground foreshortening of the game camera (unverified) */
/* pinhole camera derived from the lane geometry: ground point at depth Z has scale s = D/(D+Z); height Y lifts the point by Y lane-widths * s */
function fxCam(){const u=LANE.laneW*LANE.S,a=H/2+LANE.oy+(LANE.vpY-588)*LANE.S,b=(LANE.yj-LANE.vpY)*LANE.S,D=((LANE.yj-LANE.vpY)/LANE.laneW)/FX_RHO;
  return {x0:W/2,
    p:(X,Y,Z)=>{const s=D/(D+Z);return [W/2+X*u*s,a+(b-Y*u)*s,u*s]},
    sRow:(y,Y)=>{const d=b-Y*u;return d>1e-6?(y-a)/d:-1},
    zOfS:s=>D/s-D,kOf:s=>u*s}}
/* Beams (lane pillar, tall aura billboards; flagged `beam` in the engine) are scaled to the full note width: wb = width in lanes.
   Everything else keeps wx = max(1, half-width). */
/* which effect files a note triggers (guessed from the file names) */
function fxNames(n){
  const c=n.crit,lane=n.flick&&c?'fx_lane_critical_flick':c?'fx_lane_critical':'fx_lane_default';
  if(n.flick)return [lane,c?'fx_note_critical_flick_gen':'fx_note_flick_gen',c?'fx_note_critical_flick_aura':'fx_note_flick_aura',c?'fx_note_critical_flick_flash':'fx_note_flick_flash'];
  if(n.trace)return [lane,c?'fx_note_critical_trace_aura':'fx_note_trace_aura'];
  if(n.slide)return [lane,c?'fx_note_critical_long_gen':'fx_note_long_gen',c?'fx_note_critical_long_aura':'fx_note_long_aura'];
  return [lane,c?'fx_note_critical_normal_gen':'fx_note_normal_gen',c?'fx_note_critical_normal_aura':'fx_note_normal_aura']}
const fxSeed=(t,l)=>Math.floor(t*1000)*31+Math.round((l+8)*100);
const FX_FLICK_TILT=30;   /* degrees a left/right flick's beam leans from vertical (unverified; tune against the game) */
function fxHitInsts(n){if(n._fxi)return n._fxi;const wx=Math.max(1,n.size),dir=n.dir===1?-1:n.dir===2?1:0;   /* same dir convention as the flick arrow */
  return n._fxi=fxNames(n).filter(f=>MMWFX.lib[f]).map(f=>({fx:f,t0:n.t,X:n.lane,wx,wb:Math.max(.5,n.size*2),seed:fxSeed(n.t,n.lane),
    tilt:(n.flick&&!n.trace&&dir&&/flick_(flash|aura)$/.test(f))?dir*FX_FLICK_TILT:0}))}
function holdPos(h,tc){let sg=h.segs[0];for(const s of h.segs){if(tc<s.a.t)break;sg=s;if(tc<=s.b.t)break}
  const u=Math.max(0,Math.min(1,(tc-sg.a.t)/(sg.b.t-sg.a.t))),e=easeFn(sg.ease,u);
  return {lane:sg.a.lane+(sg.b.lane-sg.a.lane)*e,size:sg.a.size+(sg.b.size-sg.a.size)*e}}
function fxHoldInsts(h){if(h._fxi)return h._fxi;
  const f=h.crit?['fx_note_critical_long_hold_gen','fx_note_critical_long_hold_gen_aura']:['fx_note_long_hold_gen','fx_note_hold_aura'];
  return h._fxi=f.filter(n=>MMWFX.lib[n]).map(n=>({fx:n,t0:h.start,tEnd:h.end,X:0,wx:1,seed:fxSeed(h.start,h.segs[0].a.lane)+7}))}
function fxTickInst(k){if(k._fxi)return k._fxi;const f=k.crit?'fx_note_critical_long_hold_via_aura':'fx_note_long_hold_via_aura';
  return k._fxi=MMWFX.lib[f]?[{fx:f,t0:k.t,X:k.lane,wx:Math.max(1,k.size),wb:Math.max(.5,k.size*2),seed:fxSeed(k.t,k.lane)+3}]:[]}
let fxMaxDur=0;
function drawMmwFx(c,tc,o){
  if(!fxMaxDur)for(const n of MMWFX.names()){if(!MMWFX.lib[n].hasLoop)fxMaxDur=Math.max(fxMaxDur,MMWFX.duration(n))}
  const win=fxMaxDur+.05,insts=[],push=a=>{for(const i of a)insts.push(i)};
  const bs=(A,t)=>{let lo=0,hi=A.length;while(lo<hi){const m=(lo+hi)>>1;if(A[m].t<t)lo=m+1;else hi=m}return lo};
  const Hh=STAGE.hits||[];for(let i=bs(Hh,tc-win);i<Hh.length&&Hh[i].t<=tc;i++)push(fxHitInsts(Hh[i]));
  const Tk=STAGE.vias||STAGE.ticks||[];for(let i=bs(Tk,tc-win);i<Tk.length&&Tk[i].t<=tc;i++)push(fxTickInst(Tk[i]));
  for(const h of STAGE.holds||[]){if(h.start>tc||h.end+win<tc)continue;const p=holdPos(h,Math.min(tc,h.end));
    for(const i of fxHoldInsts(h)){i.X=p.lane;i.wx=Math.max(1,p.size);i.wb=Math.max(.5,p.size*2);insts.push(i)}}
  MMWFX.fast=!!o.fxfast;MMWFX.draw(c,fxCam(),insts,tc,o.fxscale,H)}
