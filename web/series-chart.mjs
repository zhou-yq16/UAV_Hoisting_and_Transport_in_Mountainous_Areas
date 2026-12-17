const lanes=[
  {key:'tension',label:'索张力',unit:'N',color:'#176b5b',peak:'tension'},
  {key:'swing',label:'摆角',unit:'°',color:'#bc5b16',peak:'swing'},
  {key:'agl',label:'机体 AGL',unit:'m',color:'#3568a8'},
];
export function drawSeriesChart(canvas,record,time){
  const ctx=canvas.getContext('2d');if(!ctx)return;
  const cssW=Math.max(1,canvas.clientWidth),cssH=Math.max(120,canvas.clientHeight||156),dpr=Math.min(2,window.devicePixelRatio||1);
  const w=Math.round(cssW*dpr),h=Math.round(cssH*dpr);
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,cssW,cssH);
  ctx.font='11px system-ui, sans-serif';ctx.textBaseline='middle';
  const left=60,right=14,top=8,bottom=22,plotW=cssW-left-right,plotH=(cssH-top-bottom)/lanes.length;
  const samples=record?.samples||[],duration=Math.max(record?.latest?.time||0,1e-9);
  lanes.forEach((lane,index)=>{
    const y0=top+index*plotH,center=y0+plotH/2;let max=0,hasValue=false;
    for(const sample of samples){const value=sample[lane.key];if(Number.isFinite(value)){max=Math.max(max,value);hasValue=true;}}
    const bound=lane.key==='swing'?Math.max(15,max):Math.max(1,max*1.08);
    ctx.strokeStyle='#e4eae7';ctx.beginPath();ctx.moveTo(left,y0+plotH-1);ctx.lineTo(cssW-right,y0+plotH-1);ctx.stroke();
    ctx.fillStyle='#49605b';ctx.fillText(lane.label,3,center);ctx.textAlign='right';ctx.fillStyle='#75817d';ctx.fillText(`${bound.toFixed(lane.key==='swing'?0:1)} ${lane.unit}`,cssW-right,center);ctx.textAlign='left';
    if(!hasValue)return;
    const stride=Math.max(1,Math.ceil(samples.length/Math.max(1,plotW)));
    ctx.strokeStyle=lane.color;ctx.lineWidth=1.5;ctx.beginPath();let started=false;
    for(let i=0;i<samples.length;i+=stride){const value=samples[i][lane.key];if(!Number.isFinite(value))continue;const x=left+plotW*samples[i].time/duration,y=y0+plotH-6-(plotH-12)*Math.max(0,Math.min(1,value/bound));if(!started){ctx.moveTo(x,y);started=true;}else ctx.lineTo(x,y);}
    const last=samples.at(-1);if(Number.isFinite(last?.[lane.key]))ctx.lineTo(left+plotW*last.time/duration,y0+plotH-6-(plotH-12)*Math.max(0,Math.min(1,last[lane.key]/bound)));
    ctx.stroke();
    if(lane.peak&&Number.isFinite(record.peaks?.[lane.peak]?.[lane.peak])){const peak=record.peaks[lane.peak],x=left+plotW*Math.min(duration,peak.time)/duration,y=y0+plotH-6-(plotH-12)*Math.max(0,Math.min(1,peak[lane.key]/bound));ctx.fillStyle=lane.color;ctx.beginPath();ctx.arc(x,y,3,0,Math.PI*2);ctx.fill();}
  });
  const x=left+plotW*Math.max(0,Math.min(1,time/duration));ctx.strokeStyle='#263a39';ctx.lineWidth=1;ctx.setLineDash([3,3]);ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,cssH-bottom);ctx.stroke();ctx.setLineDash([]);
  ctx.fillStyle='#60706d';ctx.textAlign='left';ctx.fillText('0 s',left,cssH-9);ctx.textAlign='right';ctx.fillText(`${duration.toFixed(1)} s`,cssW-right,cssH-9);ctx.textAlign='left';
}
