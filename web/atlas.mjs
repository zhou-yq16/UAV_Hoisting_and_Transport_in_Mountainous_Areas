// Overview is north-up, equirectangular at the DEM mid-latitude. The server
// calculates authoritative metre dimensions in local AEQD for each window.
const $=id=>document.getElementById(id);
const kinds={V:'峡谷',R:'山脊',B:'盆地',S:'缓坡'};
export const terrainName=code=>kinds[code[0]];
const center=b=>[(b.west+b.east)/2,(b.south+b.north)/2];
const span=b=>[b.east-b.west,b.north-b.south];
const rectangle=(lon,lat,w,h)=>({west:lon-w/2,east:lon+w/2,south:lat-h/2,north:lat+h/2});
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
function buttons(parent,handler){
  for(const [letter,label] of Object.entries(kinds)){
    const group=document.createElement('div');group.textContent=label;
    for(const code of [letter+'1',letter+'2']){
      const button=document.createElement('button');
      button.textContent=code; button.title=label+' '+code;
      button.dataset[parent==='presets'?'code':'preset']=code;
      button.onclick=()=>handler(code); group.append(button);
    }
    $(parent).append(group);
  }
}
function mark(parent,code){
  for(const b of $(parent).querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.textContent===code));
}
function context(canvas){
  const ratio=Math.min(2,window.devicePixelRatio||1);
  canvas.width=Math.round(canvas.clientWidth*ratio);canvas.height=Math.round(canvas.clientHeight*ratio);
  const c=canvas.getContext('2d'); c.scale(ratio,ratio);return c;
}
function dot(c,x,y){
  c.beginPath();c.arc(x,y,5,0,Math.PI*2);c.fillStyle='#ed8126';c.fill();c.strokeStyle='white';c.lineWidth=2;c.stroke();
}
export function createAtlas({get,loadGrid,activate,select}){
  const dialog=$('atlas'), canvas=$('overview'), mini=$('miniMap').firstElementChild;
  const fields={west:$('west'),east:$('east'),south:$('south'),north:$('northBound')};
  const image=new Image();
  let meta,area,current,code,drag,frame,detail,timer,pins=[],zoom=1,box=false,revision=0;
  let lon,lat,ratio;
  const preset=id=>meta.presets.find(p=>p.code===id);
  function thumbnail(){
    const c=context(mini),w=mini.clientWidth,h=mini.clientHeight;
    c.imageSmoothingQuality='high';
    if(!meta||!image.naturalWidth)return;
    const b=meta.bounds,[dx,dy]=span(b);
    const scale=Math.min(w/(dx*ratio),h/dy),dw=dx*ratio*scale,dh=dy*scale;
    const x=(w-dw)/2,y=(h-dh)/2;
    c.drawImage(image,x,y,dw,dh);
    if(current)dot(c,x+dw*(current.lon-b.west)/dx,y+dh*(b.north-current.lat)/dy);
  }
  function draw(){
    if(!meta||!dialog.open||!canvas.clientWidth)return;
    const c=context(canvas), w=canvas.clientWidth,h=canvas.clientHeight;
    const b=meta.bounds,[dx,dy]=span(b);
    const sy=Math.min((w-52)/(dx*ratio),(h-110)/dy)*zoom,sx=sy*ratio;
    const X=v=>w/2+(v-lon)*sx,Y=v=>h/2+(lat-v)*sy;
    const geo=(x,y)=>[lon+(x-w/2)/sx,lat-(y-h/2)/sy];
    frame={X,Y,geo,sx,sy};
    function raster(img,bounds){
      if(img.naturalWidth)c.drawImage(img,X(bounds.west),Y(bounds.north),span(bounds)[0]*sx,span(bounds)[1]*sy);
    }
    raster(image,b);
    if(zoom>2&&detail){
      const d=detail.bounds;
      c.clearRect(X(d.west),Y(d.north),span(d)[0]*sx,span(d)[1]*sy);raster(detail.img,d);
    }
    const [west,north]=geo(0,0),[east,south]=geo(w,h);
    c.lineWidth=1;c.strokeStyle='#29574924';c.fillStyle='#48685f';c.font='11px Arial';
    const tick=[.001,.002,.005,.01,.02,.05,.1,.2,.5,1,2,5,10].find(v=>v*sx>78)??10;
    const digits=Math.max(0,-Math.floor(Math.log10(tick)));
    for(let i=Math.ceil(west/tick);i<=east/tick;i++){
      const x=X(i*tick); c.beginPath();c.moveTo(x,0);c.lineTo(x,h);c.stroke();
      if(x<w-55)c.fillText((i*tick).toFixed(digits)+'°E',x+4,h-6);
    }
    for(let i=Math.ceil(south/tick);i<=north/tick;i++){
      const y=Y(i*tick);c.beginPath();c.moveTo(0,y);c.lineTo(w,y);c.stroke();
      c.fillText((i*tick).toFixed(digits)+'°N',5,y-5);
    }
    pins=[];c.textAlign='center';c.font='bold 12px Arial';
    for(const p of meta.presets){
      const x=X(p.lon),y=Y(p.lat);
      if(x<0||x>w||y<0||y>h||zoom>20)continue;
      const tx=clamp(x,18,w-18);
      let ty=y-19;
      while(pins.some(v=>Math.abs(tx-v.x)<35&&Math.abs(ty-v.y)<24))ty+=40;
      pins.push({x:tx,y:ty,code:p.code});
      c.strokeStyle='#1a443d';c.beginPath();c.moveTo(x,y);c.lineTo(tx,ty);c.stroke();
      c.fillStyle=p.code===code?'#be5819':'#134a43';
      c.beginPath();c.arc(x,y,3,0,Math.PI*2);c.fill();
      c.beginPath();c.roundRect(tx-15,ty-10,30,20,5);c.fill();c.strokeStyle='white';c.stroke();
      c.fillStyle='white';c.fillText(p.code,tx,ty+4);
    }
    if(area){
      const x=X(area.west),y=Y(area.north),a=span(area)[0]*sx,d=span(area)[1]*sy;
      c.fillStyle='#ff8d2429';c.fillRect(x,y,a,d);
      c.lineWidth=4;c.strokeStyle='white';c.strokeRect(x,y,a,d);
      c.lineWidth=2;c.strokeStyle='#dc671b';c.strokeRect(x,y,a,d);dot(c,x+a/2,y+d/2);
    }
  }
  // Debounce full-detail reads. A stale image must never displace a newer one.
  let tileId=0;
  function redraw(){
    draw();clearTimeout(timer);const id=++tileId;
    if(!image.naturalWidth)return;
    $('mapState').textContent='';
    if(zoom<=2||!frame||!dialog.open)return;
    timer=setTimeout(()=>{
      const [x0,y1]=frame.geo(0,0),[x1,y0]=frame.geo(canvas.clientWidth,canvas.clientHeight),b=meta.bounds;
      const bounds={west:Math.max(b.west,x0),east:Math.min(b.east,x1),south:Math.max(b.south,y0),north:Math.min(b.north,y1)};
      if(bounds.west>=bounds.east||bounds.south>=bounds.north)return;
      const img=new Image();
      img.onload=()=>{if(id===tileId){detail={img,bounds};draw();$('mapState').textContent='';}};
      img.onerror=()=>{if(id===tileId)$('mapState').textContent='局部底图不可用，显示全域概览';};
      img.src='/api/overview.png?'+new URLSearchParams(bounds);
    },200);
  }
  function change(b,presetCode='',write=true){
    revision++;code=presetCode;area=b;
    if(write)for(const [k,input] of Object.entries(fields))input.value=b[k].toFixed(9);
    mark('atlasPresets',code);
    const [w,h]=span(b),dX=w*111.32*Math.cos(center(b)[1]*Math.PI/180),dY=h*111.0;
    const m=meta.bounds;
    let error='';
    if(!Object.values(b).every(Number.isFinite)||w<=0||h<=0){error='请填写完整范围，西界须小于东界，南界须小于北界。';area=null;}
    else if(b.west<m.west||b.east>m.east||b.south<m.south||b.north>m.north){
      error='选区超出祁连山 DEM 范围。';
      if(Math.abs(b.west)>180||Math.abs(b.east)>180||Math.abs(b.south)>90||Math.abs(b.north)>90)area=null;
    }
    else if(Math.min(dX,dY)<.59||Math.max(dX,dY)>12.1)error='请调整选区宽高。可先放大地图再框选。';
    $('dimensions').textContent=area?`约 ${dX.toFixed(2)} × ${dY.toFixed(2)} km`:'范围无效';
    $('atlasError').textContent=error;$('applyArea').disabled=!!error;$('zoomTo').disabled=!area;draw();
  }
  function fit(){[lon,lat]=center(meta.bounds);zoom=1;redraw();}
  function focus(){
    if(!area)return;
    [lon,lat]=center(area);
    const [w,h]=span(area);
    zoom=clamp(zoom*Math.min(canvas.clientWidth/(w*frame.sx),canvas.clientHeight/(h*frame.sy))*.55,1,1500);
    redraw();
  }
  function choose(id){change(preset(id).bounds,id);focus();}
  function resize(f){if(area)change(rectangle(...center(area),...span(area).map(v=>v*f)));}
  function magnify(f,x=canvas.clientWidth/2,y=canvas.clientHeight/2){
    const [a,b]=frame.geo(x,y),last=zoom;
    zoom=clamp(zoom*f,1,1500);
    if(zoom===1)return fit();
    lon=a+(lon-a)*last/zoom;lat=b+(lat-b)*last/zoom;redraw();
  }
  function mode(value){
    box=value;$('panMode').setAttribute('aria-pressed',String(!box));$('boxMode').setAttribute('aria-pressed',String(box));
    canvas.classList.toggle('boxMode',box);
  }
  function open(){
    dialog.showModal();mode(false);fit();
    const p=current||preset('V1');change(p.bounds,p.code==='custom'?'':p.code);
  }
  for(const field of Object.values(fields))field.oninput=()=>{
    change(Object.fromEntries(Object.entries(fields).map(([k,input])=>[k,input.valueAsNumber])),'',false);
  };
  canvas.onwheel=e=>{e.preventDefault();const f=Math.exp(clamp(-e.deltaY*.002,-1,1));
    if(e.shiftKey)resize(1/f);else magnify(f,e.offsetX,e.offsetY);};
  canvas.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0)return;
    const x=e.offsetX,y=e.offsetY,[a,b]=frame.geo(x,y);
    const inside=area&&x>=frame.X(area.west)-5&&x<=frame.X(area.east)+5&&y>=frame.Y(area.north)-5&&y<=frame.Y(area.south)+5;
    drag={x,y,a,b,area,lon,lat,action:box?'box':inside?'move':'pan'};canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove=e=>{
    const x=e.offsetX,y=e.offsetY,[a,b]=frame.geo(x,y);
    $('mapCoords').textContent=`${a.toFixed(5)}° E　${b.toFixed(5)}° N`;
    if(!drag||!e.isPrimary)return;
    const dx=x-drag.x,dy=y-drag.y;
    if(!drag.moved&&Math.hypot(dx,dy)<3)return;
    drag.moved=true;
    if(drag.action==='box')change({west:Math.min(a,drag.a),east:Math.max(a,drag.a),south:Math.min(b,drag.b),north:Math.max(b,drag.b)});
    if(drag.action==='move'){
      const [cx,cy]=center(drag.area);change(rectangle(cx+a-drag.a,cy+b-drag.b,...span(drag.area)));
    }
    if(drag.action==='pan'){lon=drag.lon-dx/frame.sx;lat=drag.lat+dy/frame.sy;redraw();}
  };
  canvas.onpointerup=e=>{
    if(!drag||!e.isPrimary)return;
    if(!drag.moved){
      const pin=pins.find(p=>Math.abs(p.x-drag.x)<=15&&Math.abs(p.y-drag.y)<=10);
      if(pin)choose(pin.code);
      else change(rectangle(drag.a,drag.b,...span(area||preset('V1').bounds)));
    }
    if(box)mode(false);drag=null;
  };
  canvas.onlostpointercapture=canvas.onpointercancel=()=>{drag=null;};
  $('applyArea').onclick=async()=>{
    const id=++revision;
    $('applyArea').disabled=true;$('atlasError').textContent='';$('applyArea').textContent='正在读取地形…';
    try{
      const next=await loadGrid(code||'custom',code?null:area);
      if(id===revision&&dialog.open){activate(next);dialog.close();}
    }catch(e){if(id===revision)$('atlasError').textContent=e.message;}
    finally{if(id===revision)$('applyArea').disabled=false;$('applyArea').textContent='载入三维地形';}
  };
  dialog.onclose=()=>{revision++;tileId++;clearTimeout(timer);$('mapCoords').textContent='';};
  $('atlasClose').onclick=()=>dialog.close();$('panMode').onclick=()=>mode(false);$('boxMode').onclick=()=>mode(true);
  $('zoomIn').onclick=()=>magnify(2);$('zoomOut').onclick=()=>magnify(.5);
  $('zoomTo').onclick=focus;$('fitMap').onclick=fit;$('grow').onclick=()=>resize(1.25);$('shrink').onclick=()=>resize(.8);
  buttons('presets',select);buttons('atlasPresets',choose);
  new ResizeObserver(thumbnail).observe(mini);
  new ResizeObserver(()=>{if(dialog.open)redraw();}).observe(canvas);
  $('openAtlas').disabled=$('miniMap').disabled=true;
  get('/api/overview').then(data=>{
    meta=data;ratio=Math.cos(center(meta.bounds)[1]*Math.PI/180);
    $('openAtlas').disabled=$('miniMap').disabled=false;
    $('openAtlas').onclick=$('miniMap').onclick=open;
    image.onload=()=>{thumbnail();redraw();$('mapState').textContent='';};
    image.onerror=()=>{$('mapState').textContent='底图不可用，请检查 DEM 数据';};
    $('mapState').textContent='正在读取全域底图…';image.src='/api/overview.png';
  }).catch(()=>{$('miniMap').lastElementChild.textContent='全域地图暂不可用';});
  return grid=>{current=grid.center_check?grid:null;mark('presets',grid.code);thumbnail();};
}
