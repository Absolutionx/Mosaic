// Foreground branch tips, cloud banks and meteors in the artwork's coordinates.
(() => {
const sky=document.getElementById('weather');
const c=sky.getContext('2d');
const {sin,cos,PI}=Math;
let visible=false,frame,last=0;
const seeds=i=>(Math.sin(i*72.89)*9317%1+1)%1;
function pine(x,y,size,t) {
  c.save();
  c.translate(x,y);c.scale(size,size);
  c.fillStyle='#02051e';
  // Branches respond separately to gusts, with more flex at the crown.
  for(let j=0;j<21;j++) {
    const wind=sin(t*1.3+x*.05-j*.11)+.32*sin(2.8*t-j*.22);
    const tip=wind*3.1*(1-j/21)**2;
    const a=j*10;
    c.beginPath();c.moveTo(tip,a-9);c.lineTo(tip-5,a+28);c.lineTo(tip+5,a+28);c.fill();
    for(const side of [-1,1]){
      const len=(7+j*2.45)*(.72+.34*seeds(j+side));
      const droop=8+j*.82+wind*side*2;
      c.beginPath();c.moveTo(tip,a-5);
      for(let n=1;n<=8;n++){
        const f=n/8;
        c.lineTo(tip+side*f*len,a+droop*f+4*sin(f*PI)-(n%2)*5);
      }
      c.lineTo(tip+side*len*1.08,a+droop-4);
      c.quadraticCurveTo(tip+side*len*.66,a+droop+10,tip,a+11);
      c.fill();
    }
  }
  c.restore();
}
function mist(x,y,r,color) {
  const g=c.createRadialGradient(x,y,0,x,y,r);
  g.addColorStop(0,color+'65');g.addColorStop(.6,color+'32');g.addColorStop(1,color+'00');
  c.fillStyle=g;c.fillRect(x-r,y-r,r*2,r*2);
}
function draw(ms) {
  if(!visible||!sky.width)return;
  frame=requestAnimationFrame(draw);
  if(ms-last<40)return;
  last=ms;
  const t=ms/1000;
  c.resetTransform();c.clearRect(0,0,sky.width,sky.height);
  const mobile=innerWidth<=720;
  const scale=sky.height*.84/941;
  c.setTransform(mobile?scale:sky.width/1672,0,0,mobile?scale:sky.height/941,mobile?sky.width/2-836*scale:0,mobile?sky.height*.16:0);
  for(let i=1;i<65;i++){
    const x=seeds(i)*1672,y=seeds(i+83)*475;
    const a=.48+.43*sin(t*(.8+seeds(i))+i);
    c.fillStyle='rgba(212,225,255,'+a+')';
    c.beginPath();c.arc(x,y,.45+seeds(i+3),0,2*PI);c.fill();
  }
  // A soft, wind-driven layer over the existing pink and turquoise clouds.
  c.save();c.globalAlpha=.26;c.scale(1,.38);
  for(let i=0;i<22;i++){
    const side=i%2;
    const shift=sin(t*.18+i*.12)*30;
    const offset=seeds(i+5)*360;
    const x=side?1600-offset+shift:66+offset+shift;
    const y=(side?497:436)+offset*(side?.29:.34)+10*sin(i+t*.35);
    mist(x,y/.38,52+seeds(i)*56,side?'#60ffe6':'#ff93e9');
  }
  c.restore();
  pine(60,353,.88,t);pine(125,535,.56,t);pine(200,591,.44,t);
  pine(1639,398,.88,t);pine(1572,529,.63,t);pine(1502,605,.4,t);
  const id=Math.floor(t/4.8),u=(t%4.8)/1.65;
  if(u<1){
    const right=id%2;
    const x=(mobile?1020:right?1650:488)-u*346;
    const y=32+seeds(id)*166+u*210;
    const g=c.createLinearGradient(x,y,x+132,y-80);
    g.addColorStop(0,'white');g.addColorStop(.14,right?'#51ffdf':'#ffa8ff');g.addColorStop(1,'#9999ff00');
    c.globalAlpha=sin(PI*u);
    c.fillStyle=g;c.beginPath();c.moveTo(x-1,y-1);c.lineTo(x+132,y-80);c.lineTo(x+1,y+1);c.fill();
    mist(x,y,13,right?'#49ffef':'#fc72fc');
    c.fillStyle='white';c.beginPath();c.arc(x,y,2.4,0,PI*2);c.fill();c.globalAlpha=1;
  }
}
new ResizeObserver(()=>{
  const dpr=Math.min(devicePixelRatio,1.5);
  sky.width=Math.round(sky.clientWidth*dpr);
  sky.height=Math.round(sky.clientHeight*dpr);
}).observe(sky);
new IntersectionObserver(([entry])=>{
  visible=entry.isIntersecting && sky.clientWidth>0;
  cancelAnimationFrame(frame);
  if(visible)frame=requestAnimationFrame(draw);
}).observe(sky);
})();
