(() => {
const $ = id => document.getElementById(id);
const {sin,cos,PI,floor,abs} = Math;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
// Keep the race, seek thumbnails and Nightshift on the same set of shots.
const tracks = [
  ['Sunrise circuit',0], ['Coastal sprint',1], ['Canyon run',2],
  ['Alpine pass',3], ['Tunnel run',6], ['Neon district',8],
  ['City sprint',4], ['Harbor bridge',5], ['Midnight final',7]
];
// The sample broadcast cuts between courses, finishing on the bridge and finish line.
function stage(t){
  if(t>=10797)return 8;
  if(t>=10785)return 7;
  const cut=floor(t/15);
  return (cut+floor(cut/8)+floor(cut/120))%8;
}
const speed = t => Math.round(218 + 23*sin(t*.7) + 11*cos(t*1.8));
const time = n => new Date(floor(n)*1000).toISOString().slice(11,19);
const random = i => (sin(i*93.71)*7813.9 % 1 + 1)%1;
const shots=Array.from({length:9},(_,i)=>{
  const img=new Image();
  img.src=i===8?'drift.webp':'course'+i+'.webp';
  return img;
});
const emitters=[[480,365],[400,387],[430,351],[455,339],[576,365],[492,361],[150,310],[460,334],[558,334]];
function race(canvas,t,shot=tracks[stage(t)][1]){
  const img=shots[shot];
  if(!img.naturalWidth)return;
  const c=canvas.getContext('2d');
  const w=canvas.width,h=canvas.height;
  const scale=Math.max(w/828,h/464);
  const left=(w-828*scale)/2,top=(h-464*scale)/2;
  c.setTransform(scale,0,0,scale,left,top);
  c.drawImage(img,0,0,828,464);
  const [x,y]=emitters[shot];
  const snow=shot===3, sparks=shot===6, wet=shot>=4&&!sparks;
  c.save();
  c.globalCompositeOperation='screen';
  // Trailing spray, gravel and sparks have different velocities and falloff.
  for(let i=1;i<=154;i++){
    const age=(t*(1.3+random(i)*1.7)+random(i+30))%1;
    const vx=(shot===4?1:shot===5?Math.sign(sin(i)):-1)*(60+random(i+8)*190);
    const vy=35-random(i+12)*(sparks?160:100);
    const px=x+vx*age,py=y+vy*age+82*age*age;
    c.globalAlpha=(1-age)*(.1+random(i+19)*.8);
    c.strokeStyle=sparks?'#ffb445':wet||snow?'#d6eaff':'#f6b27f';
    c.lineWidth=.5+random(i+18);
    c.beginPath();c.moveTo(px,py);c.lineTo(px+vx*(sparks?.042:.012),py+(vy+164*age)*.012);c.stroke();
  }
  if(snow||wet){
    for(let i=0;i<130;i++){
      const a=(t*(snow?.3:.9)+random(i+15))%1;
      const px=(random(i)*1100+1100-t*74%1100)%1100;
      c.globalAlpha=(snow?.75:.34)*random(i+4);
      c.fillStyle='#dceaff';c.fillRect(px,a*470,snow?2.8:1,snow?3:11);
    }
  }
  if(shot===7){
    for(let j=0;j<4;j++){
      const life=(t*.65+j*.27)%1;
      c.globalAlpha=(1-life)*.95;
      c.fillStyle=j%2?'#81efff':'#ffabe6';
      for(let i=0;i<70;i++){
        const r=(65+random(i)*65)*life;
        c.fillRect(148+j*193+cos(i*17)*r,65+sin(i*17)*r+45*life*life,2,2);
      }
    }
  }
  // Roadside light trails converge toward the vanishing point.
  for(let i=0;i<24;i++){
    const z=(random(i)+t*(.68+random(i+4)*.5))%1;
    const side=i%2?1:-1;
    const slope=random(i+33)*430-155;
    c.globalAlpha=.28*sin(z*PI);
    c.strokeStyle=wet&&i%3?'#ff8bc9':'#fff7d1';
    c.beginPath();c.moveTo(414+side*(280+z*170),219+slope*(.6+z*.4));
    c.lineTo(414+side*(310+z*170),219+slope*(.67+z*.4));c.stroke();
  }
  c.restore();
}

const raceView=$('race'),play=$('playRace'),peek=$('peek');
const player=raceView.closest('.live-demo');
const bufferSeconds=120;
const earliest=()=>recording.checked?0:liveEdge-bufferSeconds;
let playing=!reduced,position=0,liveEdge=Number(scrub.max),scrubbing=false;
function resizeCanvas(canvas) {
  const scale=Math.min(2,devicePixelRatio);
  canvas.width=Math.round(canvas.clientWidth*scale);
  canvas.height=Math.round(canvas.clientHeight*scale);
}
function renderRace(){
  const seconds=floor(position),lag=liveEdge-seconds;
  scrub.max=liveEdge;
  scrub.min=earliest();
  const label=lag===10800?'3 hours behind live':lag===5?'5 seconds behind live':lag?time(lag)+' behind live':'● LIVE';
  scrub.value=seconds;
  scrub.setAttribute('aria-valuetext',time(seconds)+' · '+label);
  scrub.style.setProperty('--played',(seconds-scrub.min)/(liveEdge-scrub.min)*100+'%');
  $('behind').textContent=label;
  $('elapsed').textContent=time(seconds);
  $('live-time').textContent=time(liveEdge);
  $('live-title').textContent=tracks[stage(position)][0];
  $('mph').textContent=speed(position)+' km/h';
  for(const [id,disabled] of [['back',seconds<=Number(scrub.min)],['forward',!lag],['edge',!lag&&playing]]){
    if(disabled && document.activeElement===$(id))player.focus({preventScroll:true});
    $(id).disabled=disabled;
  }
  play.textContent=playing?'Pause':'Play';
  race(raceView,position);
}
function seekTo(value){
  position=Math.max(earliest(),Math.min(liveEdge,value));
  renderRace();
}
let feedbackTimer;
function skip(seconds){
  const before=floor(position);
  seekTo(position+seconds);
  const delta=floor(position)-before;
  const feedback=$('seek-feedback');
  const action=delta ? (delta>0?'+' : '−')+abs(delta)+'s' :
    seconds>0?'Live':recording.checked?'Start':'Buffer start';
  feedback.textContent=action+'  ·  '+time(position);
  clearTimeout(feedbackTimer);
  feedbackTimer=setTimeout(()=>{feedback.textContent=''},950);
}
function togglePlay(){playing=!playing;renderRace()}
play.onclick=togglePlay;
raceView.onclick=()=>{player.focus({preventScroll:true});togglePlay()};
$('begin').onclick=()=>seekTo(Number(scrub.min));
$('back').onclick=()=>skip(-5);
$('forward').onclick=()=>skip(5);
$('edge').onclick=()=>{playing=true;seekTo(liveEdge)};
function updateWindow(){
  const full=recording.checked;
  player.classList.toggle('buffer-only',!full);
  $('dvr-mode').textContent=full?'Full stream':'2-minute buffer';
  $('range-label').textContent=full?'From start':'Last 2 min';
  $('begin').textContent=full?'Start':'−2 min';
  $('begin').setAttribute('aria-label',full?'Jump to stream start':'Jump to buffer start');
  clearTimeout(feedbackTimer);
  $('seek-feedback').textContent='';
  peek.hidden=true;
  seekTo(earliest());
}
recording.onchange=updateWindow;
const replay=seek.closest('.vod');
function shortcutPlayer(target){
  if(target.isContentEditable || target.closest('textarea,select,[role="textbox"]'))return null;
  if(target.matches('input') && ![recording,scrub,seek].includes(target)){
    const rect=target.getBoundingClientRect();
    if(target.type!=='range'||(rect.bottom>0 && rect.top<innerHeight))return null;
  }
  // A click on the artwork or page background can leave focus on the body.
  // Prefer focused controls while visible, then the player nearest the viewport center.
  let closest=null, distance=Infinity;
  for(const panel of [player,replay]){
    const rect=panel.getBoundingClientRect();
    const visibleHeight=Math.min(rect.bottom,innerHeight)-Math.max(0,rect.top);
    if(visibleHeight<=0)continue;
    if(panel.matches(':hover'))return panel;
    if(panel.contains(target))return panel;
    const offset=Math.abs((rect.top+rect.bottom-innerHeight)/2);
    if(visibleHeight>=Math.min(rect.height,innerHeight)*.45 && offset<distance){
      closest=panel;
      distance=offset;
    }
  }
  return closest;
}
document.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.isComposing)return;
  const key=event.key.toLowerCase();
  const arrow=event.shiftKey?10:5;
  const onTimeline=event.target===scrub||event.target===seek;
  const step={arrowleft:-arrow,arrowright:arrow,j:-10,l:10}[key] ||
    (onTimeline && {arrowup:arrow,arrowdown:-arrow}[key]);
  if(!step&&!['home','end','k',' '].includes(key))return;
  const panel=shortcutPlayer(event.target);
  if(!panel)return;
  if(!step && (!panel.contains(event.target)||event.target===recording))return;
  if(panel===replay){
    if(!step)return;
    seek.value=seek.valueAsNumber+step;
    updateReplay();
  }
  else if(step)skip(step);
  else if(key==='home')seekTo(Number(scrub.min));
  else if(key==='end')$('edge').click();
  else if(key==='k'||key===' '){
    if(!event.repeat)togglePlay();
  }else return;
  event.preventDefault();
},{capture:true});
scrub.oninput=()=>seekTo(scrub.valueAsNumber);
scrub.onpointerdown=()=>{scrubbing=true};
window.addEventListener('pointerup',()=>{scrubbing=false});
scrub.onpointercancel=()=>{scrubbing=false};
scrub.onpointermove=e=>{
  if(e.pointerType==='touch')return;
  const r=scrub.getBoundingClientRect();
  const pct=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));
  const t=Number(scrub.min)+(liveEdge-scrub.min)*pct;
  peek.hidden=false;
  peek.style.left=Math.max(99,Math.min(r.width-99,pct*r.width))+'px';
  peek.querySelector('b').textContent=time(t)+' · '+tracks[stage(t)][0];
  race(peek.querySelector('canvas'),t);
};
scrub.onpointerleave=()=>{peek.hidden=true};
new ResizeObserver(()=>{resizeCanvas(raceView);renderRace()}).observe(raceView);
updateWindow();

// Independent motion layers for the four sample channels.
let moving=!reduced,seconds=0,dragged;
const volume=$('volume'),sound=$('sound'),solo=$('solo');
const levels=[45,30,35,45];
let audio,gain,filter,engine,enabled=false;
const visible=new Set();
const observer=new IntersectionObserver(entries=>{
  for(const entry of entries) {
    if(entry.isIntersecting)visible.add(entry.target);
    else visible.delete(entry.target);
  }
  mix();
});
observer.observe(streams);
observer.observe(raceView);
function mix(){
  if(!audio)return;
  const audible=enabled&&moving&&visible.has(streams)&&!document.hidden;
  const now=audio.currentTime;
  gain.gain.setTargetAtTime(audible?levels[selected]*.002:0,now,.04);
  filter.frequency.setTargetAtTime([680,220,1750,4200][selected],now,.1);
  engine.gain.setTargetAtTime(selected===1?.27:0,now,.06);
}
document.addEventListener('visibilitychange',mix);
sound.onclick=()=>{
  if(!audio){
    audio=new AudioContext();
    gain=audio.createGain();gain.gain.value=0;gain.connect(audio.destination);
    filter=audio.createBiquadFilter();filter.type='lowpass';filter.connect(gain);
    const noise=audio.createBuffer(1,audio.sampleRate*4,audio.sampleRate);
    const samples=noise.getChannelData(0);
    for(let i=0;i<samples.length;i++)samples[i]=(Math.random()*2-1)*(.68+.25*sin(i/audio.sampleRate*PI));
    const wind=audio.createBufferSource();wind.buffer=noise;wind.loop=true;wind.connect(filter);wind.start();
    engine=audio.createGain();engine.connect(gain);
    const motor=audio.createOscillator();motor.type='sawtooth';motor.frequency.value=72;motor.connect(engine);motor.start();
    const modulation=audio.createOscillator(),depth=audio.createGain();
    modulation.frequency.value=.18;depth.gain.value=18;modulation.connect(depth);depth.connect(motor.frequency);modulation.start();
  }
  audio.resume();enabled=!enabled;
  if(enabled&&!moving)toggleMotion();
  sound.textContent=enabled?'Sound on':'Sound off';
  sound.setAttribute('aria-pressed',enabled);mix();
};
volume.oninput=()=>{
  levels[selected]=Number(volume.value);
  if(!enabled&&levels[selected])sound.click();
  mix();
};
function focusChannel(){
  $('listening').textContent=tiles[selected].querySelector('span').textContent;
  volume.value=levels[selected];
  mix();
}
function maximize(on){
  streams.classList.toggle('solo',on);
  solo.setAttribute('aria-pressed',on);
  solo.textContent=on?'Restore':'Maximize';
}
solo.onclick=()=>maximize(!streams.classList.contains('solo'));
controls.forEach(control=>control.addEventListener('click',()=>maximize(false)));
function toggleMotion(){
  moving=!moving;
  $('motion').textContent=moving?'Pause streams':'Play streams';mix();
}
$('motion').onclick=toggleMotion;
$('motion').textContent=moving?'Pause streams':'Play streams';
const layers=tiles.map((tile,i)=>{
  const canvas=document.createElement('canvas');
  tile.prepend(canvas);
  tile.querySelector('img').draggable=false;
  tile.draggable=true;
  tile.ondragstart=e=>{dragged=tile;e.dataTransfer.setData('text/plain',String(i))};
  tile.ondragover=e=>{if(dragged)e.preventDefault()};
  tile.ondrop=e=>{
    e.preventDefault();
    if(!dragged||dragged===tile)return;
    const marker=document.createComment('swap');
    dragged.replaceWith(marker);tile.replaceWith(dragged);marker.replaceWith(tile);
    dragged=null;
  };
  tile.ondragend=()=>{dragged=null};
  tile.addEventListener('click',focusChannel);
  tile.ondblclick=()=>solo.click();
  new ResizeObserver(()=>{
    if(canvas.clientWidth){resizeCanvas(canvas);draw(canvas,i,seconds)}
  }).observe(canvas);
  return canvas;
});
function draw(canvas,i,t){
  if(!canvas.clientWidth)return;
  if(i===1){race(canvas,t,[8,4,6,5,7][floor(t/12)%5]);return}
  const c=canvas.getContext('2d');
  c.setTransform(canvas.width/640,0,0,canvas.height/360,0,0);c.clearRect(0,0,640,360);
  if(i===0){
    for(let j=0;j<11;j++){
      const x=(t*42+j*34)%940-180,y=83+27*sin(t*.7+j*.5),wing=7*cos(t*6+j);
      c.strokeStyle='#242840';c.lineWidth=2;c.beginPath();
      c.moveTo(x-9,y-wing);c.lineTo(x,y);c.lineTo(x+9,y-wing);c.stroke();
    }
    for(let j=0;j<38;j++){
      c.fillStyle=j%2?'#ffda6d':'#b8ea69';
      c.beginPath();c.ellipse((random(j)*700+t*40)%700-30,(random(j+2)*400+t*28+sin(j+t)*12)%400-20,4,1.8,t*2+j,0,2*PI);c.fill();
    }
  }else if(i===2){
    const x=320+125*sin(t*1.7),y=164+48*cos(t*2);
    c.strokeStyle='#5affdd';c.lineWidth=3;
    c.beginPath();c.arc(x,y,14,0,2*PI);c.stroke();
    c.fillStyle='#fff';c.fillRect(x-2,y-2,4,4);
    const shot=t%1.4;
    if(shot<.25){
      c.strokeStyle='#ffeb88';c.beginPath();c.moveTo(385,246);c.lineTo(x,y);c.stroke();
      c.beginPath();c.arc(x,y,shot*140,0,2*PI);c.stroke();
    }
    for(let j=0;j<3;j++){
      c.fillStyle='#132537aa';c.fillRect(230+j*61,12,56,25);
      c.fillStyle='white';c.font='bold 15px sans-serif';c.textAlign='center';
      c.fillText([floor(t/14)%13,time(90-floor(t)%90).slice(3),floor(t/21)%13][j],258+j*61,30);
    }
  }else{
    for(let j=0;j<130;j++){
      const x=(random(j)*720+t*27)%720,y=(random(j+3)*420+t*185)%420;
      c.strokeStyle='#ffe6d578';c.lineWidth=1;c.beginPath();c.moveTo(x,y);c.lineTo(x-3,y-14);c.stroke();
    }
    for(let j=0;j<25;j++){
      const h=4+19*abs(sin(t*3+j*.3)*cos(t*2+j*.6));c.fillStyle='#ffce8d';c.fillRect(444+j*5,267-h,3,h);
    }
  }
}
let last=0,lastChat=0;
function tick(now){
  requestAnimationFrame(tick);
  if(now-last<33)return;
  const dt=Math.min(.1,(now-last)/1000);last=now;
  if(visible.has(raceView)&&playing&&!scrubbing){
    position+=dt;
    liveEdge=Math.max(liveEdge,floor(position));
    renderRace();
  }
  if(visible.has(streams)&&moving){
    seconds+=dt;
    layers.forEach((layer,i)=>draw(layer,i,seconds));
    if(seconds-lastChat>3.5&&!messages.hidden){
      lastChat=seconds;
      const line=messages.querySelector('div');
      messages.append(line);
      line.animate([{opacity:0,transform:'translateY(6px)'},{opacity:1,transform:'none'}],{duration:250});
    }
  }
}
Promise.all(shots.map(img=>img.decode().catch(()=>{}))).then(()=>{renderRace();draw(layers[1],1,seconds)});
requestAnimationFrame(tick);
})();
