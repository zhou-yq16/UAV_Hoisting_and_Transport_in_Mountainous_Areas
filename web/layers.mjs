// The two panels share one set of layer controls. Preview time never drives the solver.
import {previewEnvironment} from './environment-preview.mjs';
const $=id=>document.getElementById(id);
export function bindLayers(host,draw,focus){
  const tools=$('layerTools'), detail=$('layerDetail'), heights=[5,10,30,60];
  const selected=new Set([5,10,30]);
  const windFields=['wind','windTo','gust','shear','seed','terrainWind','temperatureC','seaLevelPressurePa'];
  const mirrors=new Map();
  const extra=document.createElement('details');extra.innerHTML='<summary>风场参数</summary>';
  for(const name of windFields){
    const source=$(name),old=source.closest('.pair')||source.closest('label');
    if(mirrors.has(source))continue;
    const row=old.cloneNode(true);
    for(const input of row.querySelectorAll('input,select')){
      if(!windFields.includes(input.id)){input.closest('label').remove();continue;}
      const original=$(input.id);input.id='preview-'+input.id;
      mirrors.set(original,input);
      input.oninput=()=>{
        if(input.type==='checkbox')original.checked=input.checked;
        else original.value=input.value;
        original.dispatchEvent(new Event('input',{bubbles:true}));
      };
    }
    (name==='wind'?$('windInputs'):extra).append(row);
  }
  $('windInputs').append(extra);
  function sync(){
    for(const [original,clone] of mirrors){
      if(original.type==='checkbox')clone.checked=original.checked;
      else if(clone.value!==original.value)clone.value=original.value;
    }
  }
  function mode(active){
    const panel=active?$('sceneTools'):$('editorLayers');
    if(tools.parentElement!==panel){panel.append(tools);detail.open=!active;}
  }
  function options(){
    const multi=$('layer').value==='multi',levels=multi?heights.filter(h=>selected.has(h)):[Number($('layer').value)];
    return {camera:$('camera').value,arrows:$('arrows').checked,layer:levels[0],levels,
      trees:$('trees').checked,density:Number($('arrowDensity').value),time:Number($('previewTime').value),
      trail:$('trail').checked,debugNodes:$('debugNodes').checked};
  }
  function update(){
    $('layer').disabled=!$('arrows').checked;
    $('levelGroup').hidden=$('layer').value!=='multi';
    $('arrowDensity').disabled=!$('arrows').checked;
    $('densityLabel').textContent=$('arrowDensity').value+'×';
    $('previewTimeLabel').textContent=$('previewTime').value+' s';
    $('layer').title=options().levels.join(' / ')+' m';
    for(const button of $('levelChecks').children)button.setAttribute('aria-pressed',String(selected.has(+button.textContent)));
  }
  for(const h of heights){
    const button=document.createElement('button');button.textContent=h;
    button.onclick=()=>{
      if(!selected.has(h))selected.add(h);else if(selected.size>1)selected.delete(h);
      update();draw();
    };
    $('levelChecks').append(button);
  }
  for(const id of ['layer','arrows','trees','trail','debugNodes','arrowDensity','previewTime']){
    $(id).oninput=()=>{
      if(id==='layer'&&$('layer').value==='multi')detail.open=true;
      update();draw();
      if(document.body.classList.contains('flying')&&$(id).type!=='range')focus();
    };
  }
  document.addEventListener('pointerdown',e=>{
    if(document.body.classList.contains('flying')&&!tools.contains(e.target))detail.open=false;
  });
  const canvas=$('envPreview');
  function preview(read){
    if(!host.grid||!host.camera)return;
    const opt=options();
    try{
      const config=read();
      canvas.hidden=!opt.trees&&(!opt.arrows||config.wind===0);
      if(!canvas.hidden)previewEnvironment(canvas,host.grid,host.camera,host.view,config,opt);
      const hint=config.forestCollision?'植被参与碰撞，隐藏后仍有效。':'植被仅显示。';
      $('envHint').textContent=hint+(config.wind===0?'参考风为零。':'箭头指向风吹往的方向。');
    }catch(error){canvas.hidden=true;$('envHint').textContent=error.message;}
  }
  sync();mode(false);update();
  return {sync,mode,options,preview};
}
