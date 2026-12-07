/* MMWFX: replays the Unity ParticleSystem exports in assets/mmw/effects/<n>/*.json on the HUD canvas.
   Stateless: an effect instance {fx,t0,X,wx,seed,tEnd?} drawn at time tc is a pure function of (instance, tc), because the HUD
   seeks to arbitrary frames. Every particle gets its own seeded RNG; motion is integrated from age 0 up to its current age.
   World = "lane space": X lateral (1 unit = 1 lane width), Y up, Z away from the camera, origin on the judge line.
   Unity axes/rotations are kept inside each effect ("effect space"): rotation = Ry*Rx*Rz, root `base` is rotated (90,0,0). */
const MMWFX=(()=>{
const NAMES=['fx_lane_critical','fx_lane_critical_flick','fx_lane_default','fx_note_critical_flick_aura','fx_note_critical_flick_flash','fx_note_critical_flick_gen',
  'fx_note_critical_long_aura','fx_note_critical_long_gen','fx_note_critical_long_hold_gen','fx_note_critical_long_hold_gen_aura','fx_note_critical_long_hold_via_aura',
  'fx_note_critical_normal_aura','fx_note_critical_normal_gen','fx_note_critical_trace_aura','fx_note_flick_aura','fx_note_flick_flash','fx_note_flick_gen',
  'fx_note_hold_aura','fx_note_long_aura','fx_note_long_gen','fx_note_long_hold_gen','fx_note_long_hold_via_aura','fx_note_normal_aura','fx_note_normal_gen','fx_note_trace_aura'];
let QROWS=40,QS=1,LA=null,LB=null;const DEG=Math.PI/180,lib={};let atlas=null,AW=1024,AH=1024;
const api={ready:false,failed:[],lib,debug:false,setQuality(q){QROWS=q==='high'?90:40}};

/* ---------- small math ---------- */
const mul=(A,B)=>{const C=new Array(9);for(let i=0;i<3;i++)for(let j=0;j<3;j++)C[i*3+j]=A[i*3]*B[j]+A[i*3+1]*B[3+j]+A[i*3+2]*B[6+j];return C};
const mv=(A,v)=>[A[0]*v[0]+A[1]*v[1]+A[2]*v[2],A[3]*v[0]+A[4]*v[1]+A[5]*v[2],A[6]*v[0]+A[7]*v[1]+A[8]*v[2]];
const mvT=(A,v)=>[A[0]*v[0]+A[3]*v[1]+A[6]*v[2],A[1]*v[0]+A[4]*v[1]+A[7]*v[2],A[2]*v[0]+A[5]*v[1]+A[8]*v[2]];
function eul(x,y,z){x*=DEG;y*=DEG;z*=DEG;const cx=Math.cos(x),sx=Math.sin(x),cy=Math.cos(y),sy=Math.sin(y),cz=Math.cos(z),sz=Math.sin(z);
  return mul([cy,0,sy,0,1,0,-sy,0,cy],mul([1,0,0,0,cx,-sx,0,sx,cx],[cz,-sz,0,sz,cz,0,0,0,1]))}
const v3=o=>[o.x,o.y,o.z];

/* ---------- Unity curve / gradient evaluation ---------- */
function curve(k,t){const n=k.length;if(!n)return 0;if(n===1||t<=k[0].time)return k[0].value;if(t>=k[n-1].time)return k[n-1].value;
  let i=0;while(i<n-2&&t>k[i+1].time)i++;const a=k[i],b=k[i+1],dt=b.time-a.time;if(dt<=0)return b.value;
  const wo=a.outWeight,wi=b.inWeight;
  if(Math.abs(wo-1/3)<.003&&Math.abs(wi-1/3)<.003){const s=(t-a.time)/dt,s2=s*s,s3=s2*s;
    return (2*s3-3*s2+1)*a.value+(s3-2*s2+s)*dt*a.outTangent+(-2*s3+3*s2)*b.value+(s3-s2)*dt*b.inTangent}
  const x0=a.time,x3=b.time,x1=x0+dt*wo,x2=x3-dt*wi,y0=a.value,y3=b.value,y1=y0+dt*wo*a.outTangent,y2=y3-dt*wi*b.inTangent;
  let lo=0,hi=1,s=.5;for(let it=0;it<22;it++){s=(lo+hi)/2;const m=1-s,x=m*m*m*x0+3*m*m*s*x1+3*m*s*s*x2+s*s*s*x3;if(x<t)lo=s;else hi=s}
  const m=1-s;return m*m*m*y0+3*m*m*s*y1+3*m*s*s*y2+s*s*s*y3}
function sv(m,u,r){if(!m)return 0;switch(m.mode){case 1:return curve(m.curveMin,u);case 2:{const a=curve(m.curveMin,u),b=curve(m.curveMax,u);return a+(b-a)*r}
  case 3:return m.randomMin+(m.randomMax-m.randomMin)*r;default:return m.constant}}
const G=[0,0,0,0];
function grad(k,u,out){out=out||G;const n=k.length;if(!n){out[0]=out[1]=out[2]=out[3]=1;return out}
  if(n===1||u<=k[0].time){const a=k[0];out[0]=a.r;out[1]=a.g;out[2]=a.b;out[3]=a.a;return out}
  if(u>=k[n-1].time){const a=k[n-1];out[0]=a.r;out[1]=a.g;out[2]=a.b;out[3]=a.a;return out}
  let i=0;while(i<n-2&&u>k[i+1].time)i++;const a=k[i],b=k[i+1],f=(u-a.time)/Math.max(1e-9,b.time-a.time);
  out[0]=a.r+(b.r-a.r)*f;out[1]=a.g+(b.g-a.g)*f;out[2]=a.b+(b.b-a.b)*f;out[3]=a.a+(b.a-a.a)*f;return out}
const vmax=m=>{if(!m)return 0;switch(m.mode){case 0:return m.constant;case 3:return Math.max(m.randomMin,m.randomMax);
  default:return Math.max(...(m.curveMin||[]).map(k=>k.value),...(m.curveMax||[]).map(k=>k.value),0)}};

/* ---------- RNG ---------- */
function hash(a,b,c){let h=(a|0)^Math.imul((b|0)+0x9e3779b9,0x85ebca6b)^Math.imul((c|0)+0x7f4a7c15,0xc2b2ae35);h=Math.imul(h^h>>>16,0x85ebca6b);h=Math.imul(h^h>>>13,0xc2b2ae35);return (h^h>>>16)>>>0}
function mk(seed){let s=seed|0;return()=>{s=s+0x6D2B79F5|0;let t=Math.imul(s^s>>>15,1|s);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}

/* ---------- compile an effect tree ---------- */
function compile(name,root){
  const S=[];
  (function walk(o,par){const idx=S.length,p=par>=0?S[par]:null,R=eul(o.transform.rotation.x,o.transform.rotation.y,o.transform.rotation.z),sc=v3(o.transform.scale),ps=v3(o.transform.position);
    const s={o,idx,par,name:o.name,R,sc,
      Rw:p?mul(p.Rw,R):R,                                             /* accumulated rotation */
      tw:p?mv(p.Rw,[ps[0]*p.scAcc[0],ps[1]*p.scAcc[1],ps[2]*p.scAcc[2]]).map((v,i)=>v+p.tw[i]):ps, /* origin in effect space */
      scAcc:p?[p.scAcc[0]*sc[0],p.scAcc[1]*sc[1],p.scAcc[2]*sc[2]]:sc};
    s.sw=o.scalingMode===0?s.scAcc:sc;                                 /* scale applied to particles (hierarchy vs local) */
    const L=o.startLifetime;s.maxLife=Math.max(.01,vmax(L));s.delay=Math.max(0,o.startDelay.constant||0);
    const ts=o.textureSheetAnimation;s.nx=ts.numTilesX||1;s.ny=ts.numTilesY||1;
    s.add=o.customData&&o.customData.blend>=.5;{const ss=o.startSize;s.beam=name.indexOf('fx_lane')===0||(o.renderer.mode===0&&ss&&ss.is3D&&vmax(ss.y)>=1.5*Math.max(.01,vmax(ss.x)))}   /* beam = light pillar: scales with the note width */
    s.order=o.renderer.order||0;s.mode=o.renderer.mode;s.loop=!!o.loop;
    S.push(s);for(const c of o.children||[])walk(c,idx)})(root,-1);
  /* total length of a one-shot instance */
  let end=0;for(const s of S){const o=s.o,bursts=o.emission.bursts||[];let last=0;
    for(const b of bursts){const cyc=b.cycleCount>0?b.cycleCount:1;last=Math.max(last,b.time+(cyc-1)*b.repeatInterval)}
    const rate=o.emission.rateOverTime;if(rate&&rate.constant>0&&!s.loop)last=Math.max(last,o.duration);
    end=Math.max(end,s.delay+last+s.maxLife)}
  return {name,S,dur:end,hasLoop:S.some(s=>s.loop)}}

/* ---------- emission schedule: list of {t, k, n, id}; t = seconds since the system started (before its startDelay) ---------- */
function schedule(s,seed,tEnd){
  const o=s.o,dur=Math.max(.01,o.duration||1),ev=[],rate=o.emission.rateOverTime?o.emission.rateOverTime.constant:0;
  const loops=s.loop?Math.max(1,Math.ceil((tEnd===undefined?dur:tEnd)/dur)):1;let id=0;
  for(let r=0;r<loops&&ev.length<1500;r++){const base=r*dur;
    (o.emission.bursts||[]).forEach((b,bi)=>{const inf=b.cycleCount<=0,cyc=inf?(s.loop?Math.ceil(dur/Math.max(.02,b.repeatInterval)):1):b.cycleCount;
      for(let c=0;c<cyc;c++){const t=b.time+c*Math.max(.001,b.repeatInterval);if(inf&&t>=dur)break;
        const R=mk(hash(seed,s.idx*131+bi,r*977+c));if(R()>b.probability)continue;
        const n=b.countMin+Math.floor(R()*(b.countMax-b.countMin+1));
        for(let k=0;k<n;k++)ev.push({t:base+t,k,n,id:id++})}});
    if(rate>0){const cnt=Math.floor(dur*rate);for(let j=0;j<cnt;j++)ev.push({t:base+j/rate,k:j,n:cnt,id:id++})}}
  if(tEnd!==undefined)return ev.filter(e=>e.t<=tEnd);return ev}

/* ---------- emitter shape ---------- */
function shapeSample(sh,rs,k,n){
  if(!sh.enabled)return [0,0,0,0,0,1];
  const R=sh.radius,th=sh.radiusThickness,ri=R*(1-th);let px=0,py=0,pz=0,dx=0,dy=0,dz=1;
  const arc=(sh.arc||360)*DEG,ang=sh.arcMode===3?(n>1?k/n:0)*arc:rs[7]*arc;
  switch(sh.shapeType){
    case 10:{const r=Math.sqrt(ri*ri+(R*R-ri*ri)*rs[8]),c=Math.cos(ang),s=Math.sin(ang);px=r*c;py=r*s;dx=c;dy=s;dz=0;break}
    case 4:{const r=Math.sqrt(ri*ri+(R*R-ri*ri)*rs[8]),c=Math.cos(ang),s=Math.sin(ang),f=R>1e-6?Math.min(1,r/R):Math.sqrt(rs[8]),a=sh.angle*DEG*f;
      px=r*c;py=r*s;dx=Math.sin(a)*c;dy=Math.sin(a)*s;dz=Math.cos(a);break}
    case 5:{px=rs[9]-.5;py=rs[10]-.5;pz=rs[11]-.5;break}
    default:{const z=rs[9]*2-1,ph=rs[10]*Math.PI*2,q=Math.sqrt(1-z*z);let ux=q*Math.cos(ph),uy=q*Math.sin(ph),uz=z;if(sh.shapeType===2)uz=Math.abs(uz);
      const r=R*Math.cbrt(Math.pow(1-th,3)+(1-Math.pow(1-th,3))*rs[8]);px=ux*r;py=uy*r;pz=uz*r;dx=ux;dy=uy;dz=uz}}
  if(sh.randomizeDirection>0){const z=rs[12]*2-1,ph=rs[13]*Math.PI*2,q=Math.sqrt(1-z*z),f=sh.randomizeDirection;dx+=(q*Math.cos(ph)-dx)*f;dy+=(q*Math.sin(ph)-dy)*f;dz+=(z-dz)*f}
  const t=sh.transform;if(t){const sc=v3(t.scale),R3=eul(t.rotation.x,t.rotation.y,t.rotation.z),p=mv(R3,[px*sc[0],py*sc[1],pz*sc[2]]),d=mv(R3,[dx,dy,dz]);
    return [p[0]+t.position.x,p[1]+t.position.y,p[2]+t.position.z,d[0],d[1],d[2]]}
  return [px,py,pz,dx,dy,dz]}

/* ---------- one particle at a given age ---------- */
const DT=1/45;
function pinit(s,seed,e){const o=s.o,R=mk(hash(seed,s.idx*7919+e.id,12345)),rs=new Array(16);for(let i=0;i<16;i++)rs[i]=R();
  return {rs,life:Math.max(.01,sv(o.startLifetime,0,rs[0])),speed:sv(o.startSpeed,0,rs[1]),sh:shapeSample(o.shape,rs,e.k,e.n)}}
function particle(s,I,age,out){
  const o=s.o,rs=I.rs,life=I.life;if(age<0||age>life)return false;
  const speed=I.speed;let [px,py,pz,dx,dy,dz]=I.sh;const dl=Math.hypot(dx,dy,dz)||1;let vx=dx/dl*speed,vy=dy/dl*speed,vz=dz/dl*speed;
  const vol=o.velocityOverLifetime,lim=o.limitVelocityOverLifetime,frc=o.forceOverLifetime,rol=o.rotationOverLifetime,gm=sv(o.gravityModifier,0,0);
  const g=gm?mvT(s.Rw,[0,-9.81*gm,0]):null,steps=Math.min(64,Math.ceil(age/DT));let rot=0;
  const sr=o.startRotation;rot=sv(sr.is3D?sr.z:sr.x,0,rs[3]);
  const rolZ=rol?(rol.is3D?rol.z:rol.x):null;
  if(steps>0){const dt=age/steps;for(let i=0;i<steps;i++){const u=Math.min(1,(i+.5)*dt/life);
    if(g){vx+=g[0]*dt;vy+=g[1]*dt;vz+=g[2]*dt}
    if(frc){const fv=frc.value,fx=sv(fv.x,u,rs[13]),fy=sv(fv.y,u,rs[14]),fz=sv(fv.z,u,rs[15]);
      if(fx||fy||fz){if(frc.space===1){const f=mvT(s.Rw,[fx,fy,fz]);vx+=f[0]*dt;vy+=f[1]*dt;vz+=f[2]*dt}else{vx+=fx*dt;vy+=fy*dt;vz+=fz*dt}}}
    if(lim){const sp=lim.speed,k=1-Math.pow(1-Math.min(.999,lim.dampen),dt*60);
      if(sp.is3D){const lx=sv(sp.x,u,rs[13]),ly=sv(sp.y,u,rs[14]),lz=sv(sp.z,u,rs[15]);
        if(Math.abs(vx)>lx)vx+=(Math.sign(vx)*lx-vx)*k;if(Math.abs(vy)>ly)vy+=(Math.sign(vy)*ly-vy)*k;if(Math.abs(vz)>lz)vz+=(Math.sign(vz)*lz-vz)*k}
      else{const l=sv(sp,u,rs[13]),m=Math.hypot(vx,vy,vz);if(m>l&&m>0){const f=1+(l/m-1)*k;vx*=f;vy*=f;vz*=f}}}
    let ex=0,ey=0,ez=0,sm=1;
    if(vol){const L=vol.linear,lx=sv(L.x,u,rs[13]),ly=sv(L.y,u,rs[14]),lz=sv(L.z,u,rs[15]);
      if(vol.space===1){const w=mvT(s.Rw,[lx,ly,lz]);ex=w[0];ey=w[1];ez=w[2]}else{ex=lx;ey=ly;ez=lz}
      if(vol.speedModifier)sm=sv(vol.speedModifier,u,rs[13])||1}
    px+=(vx+ex)*sm*dt;py+=(vy+ey)*sm*dt;pz+=(vz+ez)*sm*dt;
    if(rolZ)rot+=sv(rolZ,u,rs[3])*dt}}
  const u=Math.min(1,age/life),ss=o.startSize,sol=o.sizeOverLifetime;
  let w=sv(ss.x,0,rs[2]),h=ss.is3D?sv(ss.y,0,rs[2]):w;
  if(sol){const f=sol.is3D?[sv(sol.x,u,rs[4]),sv(sol.y,u,rs[4])]:[sv(sol.x,u,rs[4]),sv(sol.x,u,rs[4])];w*=f[0];h*=f[1]}
  let c0=o.startColor,r=1,gg=1,b=1,a=1;
  if(c0.mode===4){const q=grad(c0.gradientKeysMin,rs[5]);r=q[0];gg=q[1];b=q[2];a=q[3]}
  else if(c0.mode===2||c0.mode===3){const A=c0.colorMin,B=c0.colorMax||A;r=A.r+(B.r-A.r)*rs[5];gg=A.g+(B.g-A.g)*rs[5];b=A.b+(B.b-A.b)*rs[5];a=A.a+(B.a-A.a)*rs[5]}
  else if(c0.colorMin){r=c0.colorMin.r;gg=c0.colorMin.g;b=c0.colorMin.b;a=c0.colorMin.a}
  const co=o.colorOverLifetime;
  if(co&&co.gradientKeysMin){const q=grad(co.gradientKeysMin,u,[0,0,0,0]);
    if(co.mode===3&&co.gradientKeysMax){const q2=grad(co.gradientKeysMax,u),f=rs[6];q[0]+=(q2[0]-q[0])*f;q[1]+=(q2[1]-q[1])*f;q[2]+=(q2[2]-q[2])*f;q[3]+=(q2[3]-q[3])*f}
    r*=q[0];gg*=q[1];b*=q[2];a*=q[3]}
  const ts=o.textureSheetAnimation,n=s.nx*s.ny;let fr=sv(ts.startFrame,0,rs[11]);if(ts.frameOverTime&&(ts.frameOverTime.mode!==0||ts.frameOverTime.constant))fr+=sv(ts.frameOverTime,u,rs[11]);
  out.frame=Math.max(0,Math.min(n-1,Math.floor(fr*n+1e-4)));
  out.p=[px,py,pz];out.v=[vx,vy,vz];out.w=w;out.h=h;out.rot=rot;out.r=r;out.g=gg;out.b=b;out.a=a;out.u=u;out.life=life;return true}

/* ---------- sprites (tile of the atlas, optionally tinted) ---------- */
const SPC=new Map();
function sprite(s,frame,r,g,b){const q=v=>Math.round(Math.min(1,Math.max(0,v))*15),qr=q(r),qg=q(g),qb=q(b),key=((s.nx*64+s.ny)*1024+frame)*4096+qr*256+qg*16+qb;
  let sp=SPC.get(key);if(sp)return sp;
  const tw=AW/s.nx,th=AH/s.ny,sx=(frame%s.nx)*tw,sy=Math.floor(frame/s.nx)*th;
  if(qr===15&&qg===15&&qb===15)sp={src:atlas,sx,sy,sw:tw,sh:th};
  else{const cv=document.createElement('canvas'),w=Math.ceil(tw),h=Math.ceil(th);cv.width=w;cv.height=h;const X=cv.getContext('2d');
    X.drawImage(atlas,sx,sy,tw,th,0,0,w,h);X.globalCompositeOperation='multiply';X.fillStyle='rgb('+qr*17+','+qg*17+','+qb*17+')';X.fillRect(0,0,w,h);
    X.globalCompositeOperation='destination-in';X.drawImage(atlas,sx,sy,tw,th,0,0,w,h);sp={src:cv,sx:0,sy:0,sw:w,sh:h}}
  if(SPC.size>1500)SPC.clear();SPC.set(key,sp);return sp}

/* ---------- drawing ---------- */
function drawBill(c,sp,x,y,wp,hp,rot){if(rot){const a=rot*DEG,ca=Math.cos(a),sa=Math.sin(a),q=QS;c.setTransform(ca*q,sa*q,-sa*q,ca*q,x*q,y*q);c.drawImage(sp.src,sp.sx,sp.sy,sp.sw,sp.sh,-wp/2,-hp/2,wp,hp);c.setTransform(q,0,0,q,0,0)}
  else c.drawImage(sp.src,sp.sx,sp.sy,sp.sw,sp.sh,x-wp/2,y-hp/2,wp,hp)}
/* Flat quad on the ground plane: one strip per screen row; inside a row, ground depth is constant so the texture mapping is affine. */
let RT=null;
function drawGround(c,cam,sp,X,Z,Y,w,l,rotDeg,H){
  /* a rotated quad is first rotated into a small axis-aligned texture, so the perspective pass below never needs a clip per row */
  if(Math.abs(rotDeg%360)>.05){const a=rotDeg*DEG,ca=Math.cos(a),sa=Math.sin(a),W2=w*Math.abs(ca)+l*Math.abs(sa),L2=w*Math.abs(sa)+l*Math.abs(ca);
    if(!(w>0&&l>0))return;if(!RT){const cv=document.createElement('canvas');cv.width=cv.height=256;RT=cv.getContext('2d')}
    const k=Math.min(sp.sw/w,256/Math.max(W2,L2)),Tw=Math.max(2,Math.ceil(W2*k)),Tl=Math.max(2,Math.ceil(L2*k));
    RT.setTransform(1,0,0,1,0,0);RT.clearRect(0,0,Tw,Tl);RT.setTransform(ca,-sa,sa,ca,Tw/2,Tl/2);
    RT.drawImage(sp.src,sp.sx,sp.sy,sp.sw,sp.sh,-w*k/2,-l*k/2,w*k,l*k);RT.setTransform(1,0,0,1,0,0);
    return drawGround(c,cam,{src:RT.canvas,sx:0,sy:0,sw:Tw,sh:Tl},X,Z,Y,W2,L2,0,H)}
  const a=rotDeg*DEG,ca=Math.cos(a),sa=Math.sin(a),pts=[[-w/2,-l/2],[w/2,-l/2],[w/2,l/2],[-w/2,l/2]].map(q=>[X+q[0]*ca-q[1]*sa,Z+q[0]*sa+q[1]*ca]);
  /* parts of a quad behind the camera (e.g. the lane glow starts 20 units back) must not enter the screen-range maths: clamp depth to what the bottom screen row sees */
  const sH=cam.sRow(H,Y),zN=sH>0?cam.zOfS(sH):-1e9;
  let y0=1e9,y1=-1e9;for(const p of pts){const y=cam.p(p[0],Y,Math.max(p[1],zN))[1];if(y<y0)y0=y;if(y>y1)y1=y}
  y0=Math.max(0,Math.floor(y0));y1=Math.min(H,Math.ceil(y1));if(y1-y0<2)return;
  const axis=Math.abs(sa)<1e-4&&ca>0,hh=y1-y0,STEP=(()=>{if(hh<=26)return hh;   /* rows: enough that the trapezoid's edge moves <=3px per row, and the depth foreshortening stays smooth */
    let xm=1e9,xM=-1e9;for(const p of pts){if(p[0]<xm)xm=p[0];if(p[0]>xM)xM=p[0]}
    const sa0=cam.sRow(y0,Y),sa1=cam.sRow(y1,Y),dW=(sa0>0&&sa1>0)?Math.abs(cam.kOf(sa1)-cam.kOf(sa0))*(xM-xm):hh;
    return Math.max(2,Math.ceil(hh/Math.max(Math.ceil(dW/3),Math.ceil(hh/QROWS),1)))})();
  const tex=(px,pz)=>{const dx=px-X,dz=pz-Z;return [((dx*ca+dz*sa)/w+.5)*sp.sw,(.5-(-dx*sa+dz*ca)/l)*sp.sh]};
  c.save();
  for(let y=y0;y<y1;y+=STEP){const s=cam.sRow(y+STEP/2,Y),s2=cam.sRow(y+STEP,Y);if(!(s>0)||!(s2>0))continue;
    const Zr=cam.zOfS(s),Z2=cam.zOfS(s2);let xa=1e9,xb=-1e9;
    for(let i=0;i<4;i++){const p=pts[i],q=pts[(i+1)&3];if((p[1]-Zr)*(q[1]-Zr)<=0&&p[1]!==q[1]){const xx=p[0]+(q[0]-p[0])*(Zr-p[1])/(q[1]-p[1]);if(xx<xa)xa=xx;if(xx>xb)xb=xx}}
    if(!(xb>xa))continue;const k=cam.kOf(s),k2=cam.kOf(s2),sxa=cam.x0+xa*k,sxb=cam.x0+xb*k,ym=y+STEP/2;
    const T0=tex(xa,Zr),T1=tex(xb,Zr),T2=tex((sxa-cam.x0)/k2,Z2);
    if(axis){const sx=Math.max(0,Math.min(sp.sw-.01,T0[0])),sw=Math.max(.01,Math.min(sp.sw-sx,T1[0]-T0[0])),sy=Math.max(0,Math.min(sp.sh-.01,T0[1])),sh=Math.max(.01,Math.min(sp.sh-sy,(T2[1]-T0[1])*1.0));
      c.drawImage(sp.src,sp.sx+sx,sp.sy+sy,sw,sh,sxa,y,sxb-sxa,STEP);continue}
    const d1x=T1[0]-T0[0],d1y=T1[1]-T0[1],d2x=T2[0]-T0[0],d2y=T2[1]-T0[1],det=d1x*d2y-d1y*d2x;if(Math.abs(det)<1e-9)continue;
    const px=sxb-sxa,qy=STEP;
    /* P-P0 = M (T-T0), with dP1=(px,0), dP2=(0,qy):  M = [dP1 dP2] * inv([dT1 dT2]) */
    const m00=(px*d2y)/det,m01=(-px*d2x)/det,m10=(-qy*d1y)/det,m11=(qy*d1x)/det;
    c.save();c.beginPath();c.rect(sxa,y,px,STEP);c.clip();
    c.transform(m00,m10,m01,m11,sxa-(m00*T0[0]+m01*T0[1]),y-(m10*T0[0]+m11*T0[1]));
    c.drawImage(sp.src,sp.sx,sp.sy,sp.sw,sp.sh,0,0,sp.sw,sp.sh);c.restore()}
  c.restore()}

/* ---------- public API ---------- */
api.load=async function(base,img){
  atlas=img;AW=img.naturalWidth||img.width;AH=img.naturalHeight||img.height;api.failed=[];
  await Promise.all(NAMES.map(async n=>{try{const r=await fetch(base+n+'.json');if(!r.ok)throw new Error(r.status);lib[n]=compile(n,await r.json())}catch(e){api.failed.push(n+' ('+e.message+')')}}));
  api.ready=Object.keys(lib).length>0;return api.ready};
api.duration=n=>lib[n]?lib[n].dur:0;
api.names=()=>Object.keys(lib);
/* insts: [{fx, t0, X, wx, seed, tEnd}]; cam: {x0,p(X,Y,Z)->[x,y,k],sRow(y,Y),zOfS(s),kOf(s)}; fs = global scale */
api.draw=function(c,cam,insts,tc,fs,H){
  fs=fs||1;const items=[];
  for(const inst of insts){const E=lib[inst.fx];if(!E)continue;const lt=tc-inst.t0;if(lt<0)continue;
    if(!E.hasLoop&&lt>E.dur)continue;if(inst.tEnd!==undefined&&lt>inst.tEnd-inst.t0+E.dur)continue;
    const sched=inst._sc||(inst._sc={}),pc=inst._pc||(inst._pc=new Map());
    for(const s of E.S){const tau=lt-s.delay;if(tau<0)continue;
      const ev=sched[s.idx]||(sched[s.idx]=schedule(s,inst.seed,inst.tEnd!==undefined?inst.tEnd-inst.t0:undefined));
      for(const e of ev){const age=tau-e.t;if(age<0||age>s.maxLife)continue;
        const key=s.idx*100003+e.id;let I=pc.get(key);if(!I){I=pinit(s,inst.seed,e);pc.set(key,I)}
        const P={};if(!particle(s,I,age,P))continue;if(P.a<.02)continue;
        /* local -> effect space (hierarchy rotation + scale), then lane space */
        const q=mv(s.Rw,[P.p[0]*s.sw[0],P.p[1]*s.sw[1],P.p[2]*s.sw[2]]),wv=mv(s.Rw,[P.v[0]*s.sw[0],P.v[1]*s.sw[1],P.v[2]*s.sw[2]]);
        const wx=(s.beam&&inst.wb)?inst.wb:(inst.wx||1);
        let ox=s.tw[0]+q[0],oy=s.tw[1]+q[1],vx=wv[0],vy=wv[1],tr=0;
        if(inst.tilt){const g=inst.tilt*DEG,cg=Math.cos(g),sg=Math.sin(g);   /* lean the whole effect sideways (flick direction): rotate about the depth axis */
          [ox,oy]=[ox*cg+oy*sg,-ox*sg+oy*cg];[vx,vy]=[vx*cg+vy*sg,-vx*sg+vy*cg];tr=inst.tilt}
        items.push({s,P,order:s.order,t0:inst.t0,tr,
          X:inst.X+ox*wx*fs,Y:oy*fs,Z:(s.tw[2]+q[2])*fs,
          vx:vx*wx*fs,vy:vy*fs,vz:wv[2]*fs,wx})}}}
  items.sort((a,b)=>a.order-b.order||a.t0-b.t0||a.s.idx-b.s.idx);
  const q=api.fast?.5:1;QS=q;let CA=c,CB=c;
  if(q<1){const w=Math.round(1920*q),h=Math.round((H||1080)*q);if(!LA){LA=document.createElement('canvas').getContext('2d');LB=document.createElement('canvas').getContext('2d')}
    for(const L of [LA,LB]){if(L.canvas.width!==w||L.canvas.height!==h){L.canvas.width=w;L.canvas.height=h}L.setTransform(1,0,0,1,0,0);L.clearRect(0,0,w,h);L.setTransform(q,0,0,q,0,0)}
    LA.globalCompositeOperation='lighter';LB.globalCompositeOperation='source-over';CA=LA;CB=LB}
  let bx0=1e9,by0=1e9,bx1=-1e9,by1=-1e9;const grow=(x0,y0,x1,y1)=>{if(x0<bx0)bx0=x0;if(y0<by0)by0=y0;if(x1>bx1)bx1=x1;if(y1>by1)by1=y1};
  let add=false;c.save();
  for(const it of items){const s=it.s,P=it.P,R=s.o.renderer;
    const cc=q<1?(s.add?CA:CB):c;
    if(q<1){if(s.mode===2){const r=Math.hypot(P.w*s.sw[0]*fs*it.wx,P.h*s.sw[1]*fs)/2+.01,A1=cam.p(it.X-r,it.Y,it.Z-r),A2=cam.p(it.X+r,it.Y,it.Z+r),A3=cam.p(it.X-r,it.Y,it.Z+r),A4=cam.p(it.X+r,it.Y,it.Z-r);grow(Math.min(A1[0],A2[0],A3[0],A4[0]),Math.min(A1[1],A2[1],A3[1],A4[1]),Math.max(A1[0],A2[0],A3[0],A4[0]),Math.max(A1[1],A2[1],A3[1],A4[1]))}
      else{const A=cam.p(it.X,it.Y,it.Z),r=Math.max(P.w*s.sw[0]*it.wx,P.h*s.sw[1],2)*fs*A[2]*(s.mode===1?3:1)+4;grow(A[0]-r,A[1]-r,A[0]+r,A[1]+r)}}if(q>=1&&s.add!==add){c.globalCompositeOperation=s.add?'lighter':'source-over';add=s.add}
    cc.globalAlpha=Math.max(0,Math.min(1,P.a));const sp=sprite(s,P.frame,P.r,P.g,P.b);
    const sw=P.w*s.sw[0]*fs,sh=P.h*s.sw[1]*fs;
    if(s.mode===2){drawGround(cc,cam,sp,it.X,it.Z,it.Y,sw*it.wx,sh,P.rot,H)}
    else if(s.mode===1){const A=cam.p(it.X,it.Y,it.Z),B=cam.p(it.X+it.vx*.03,it.Y+it.vy*.03,it.Z+it.vz*.03);
      let dx=B[0]-A[0],dy=B[1]-A[1];const dl=Math.hypot(dx,dy);if(dl<1e-6){dx=0;dy=-1}else{dx/=dl;dy/=dl}
      const spd=Math.hypot(it.vx,it.vy,it.vz),len=(sh*R.lengthScale+spd*R.speedScale)*A[2],wd=sw*A[2];
      cc.save();cc.translate(A[0],A[1]);cc.rotate(Math.atan2(dx,-dy));cc.drawImage(sp.src,sp.sx,sp.sy,sp.sw,sp.sh,-wd/2,-len,wd,len);cc.restore()}
    else{const A=cam.p(it.X,it.Y,it.Z),wp=sw*A[2]*(s.beam?it.wx:1),hp=sh*A[2];if(A[0]+wp<0||A[0]-wp>1920||A[1]+hp<0||A[1]-hp>1080||hp<.5)continue;drawBill(cc,sp,A[0],A[1],wp,hp,P.rot+it.tr)}}
  c.restore();
  if(q<1){c.save();c.setTransform(1,0,0,1,0,0);c.globalAlpha=1;c.globalCompositeOperation='source-over';const X0=Math.max(0,Math.floor(bx0)),Y0=Math.max(0,Math.floor(by0)),X1=Math.min(1920,Math.ceil(bx1)),Y1=Math.min(H||1080,Math.ceil(by1));
    if(X1>X0&&Y1>Y0){const sx=X0*q,sy=Y0*q,sw=(X1-X0)*q,sh=(Y1-Y0)*q;c.drawImage(LB.canvas,sx,sy,sw,sh,X0,Y0,X1-X0,Y1-Y0);c.globalCompositeOperation='lighter';c.drawImage(LA.canvas,sx,sy,sw,sh,X0,Y0,X1-X0,Y1-Y0)}c.restore()}
  QS=1;return items.length};
return api})();