"""Standalone S2 renderer smoke test and moving-frame benchmark (no server)."""
import argparse
import math
from pathlib import Path
import sys
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.terrain import build_window


def local(route):
    path = urlparse(route.request.url).path
    if path == '/':
        route.fulfill(content_type='text/html', body='''<!doctype html><style>
        body {margin:0} canvas {display:block;width:100vw;height:100vh}</style>
        <canvas id="scene"></canvas>''')
        return
    module = (ROOT / 'web' / path.lstrip('/')).resolve()
    if module.is_relative_to(ROOT / 'web') and module.suffix == '.mjs':
        route.fulfill(path=module, content_type='text/javascript')
    else:
        route.abort()


SETUP = '''async base => {
  const {createScene}=await import('./scene.mjs');
  const {prepare}=await import('./render.mjs');
  const {buildTerrain}=await import('./core/pads.mjs');
  const grid=buildTerrain(prepare(base),[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
  const config={length:6,kind:'beam',windX:4,windY:1,seed:42,gust:.15};
  const canvas=document.getElementById('scene');
  let last;
  const scene=createScene(canvas,()=>scene.draw(...last));
  const z=grid.pads[0].z;
  const trail=Array.from({length:1000},(_,i)=>({x:i/5-200,y:Math.sin(i*.012)*12,z:z+11}));
  window.paint=(camera='chase',t=0,arrows=true)=>{
    const x=5*Math.sin(t*.3),yaw=t*.35,drone={x,y:0,z:z+11};
    const frame={time:t,drone,yaw,attached:true,droneQ:[0,0,-Math.sin(yaw/2),Math.cos(yaw/2)],
      cargoQ:[0,.05,.22,.974],cargo:{x:x+.4,y:0,z:z+4},hook:{x:x+.4,y:0,z:z+5.1},
      nodes:Array.from({length:9},(_,i)=>({x:x+i*.05+.25*Math.sin(i*Math.PI/8),y:0,z:z+11-i*5.9/8}))};
    last=[grid,frame,config,trail,{camera,trees:true,arrows,layer:8}];
    scene.draw(...last);return scene.stats;
  };
  window.stats=scene.stats;
  window.dispose=scene.destroy;
  return paint();
}'''

BENCH = '''frames=>new Promise(resolve=>{
  const costs=[],intervals=[];
  let previous,i=0;
  function tick(){
    const start=performance.now(),s=paint('chase',i/60);
    if(i>15){costs.push(s.ms);intervals.push(start-previous);}
    previous=start;
    if(++i<frames+16)requestAnimationFrame(tick);
    else resolve({costs,intervals});
  }
  requestAnimationFrame(tick);
})'''


def p95(a):
    return sorted(a)[math.ceil(len(a)*.95)-1]


def run(args):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True,
                                     args=['--disable-gpu', '--disable-webgl'])
        page = browser.new_page(viewport={'width': 1920, 'height': 1080})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/*', local)
        page.goto('http://127.0.0.1/')
        stats = page.evaluate(SETUP, build_window('S2', None))
        assert stats['arrows'] > 0
        print(f"Edge {browser.version} 1920x1080, software {stats['w']}x{stats['h']}")
        for camera in ['chase', 'orbit', 'top', 'north', 'route', 'fpv', 'cargo']:
            page.evaluate('mode=>paint(mode,1.2,false)', camera)
            if args.images:
                page.screenshot(path=ROOT / '.local' / 'scene' / f'scene-{camera}.png')
        before = page.evaluate('paint()')
        if args.images:
            page.screenshot(path=ROOT / '.local' / 'scene' / 'scene-arrows.png')
        page.mouse.move(700, 440)
        page.mouse.down()
        page.mouse.move(840, 410, steps=3)
        page.mouse.up()
        page.wait_for_function('n=>stats.frames>n', arg=before['frames'])
        moved = page.evaluate('stats')
        assert moved['camera']['eye'] != before['camera']['eye']
        page.mouse.wheel(0, 170)
        page.wait_for_function('n=>stats.frames>n', arg=moved['frames'])
        assert page.evaluate('stats.camera.eye') != moved['camera']['eye']
        page.mouse.dblclick(840, 410)
        page.wait_for_function('p=>stats.camera.eye.y===p.y', arg=before['camera']['eye'])
        assert page.evaluate('stats.camera') == before['camera']
        batch = page.evaluate(BENCH, args.frames)
        print(f"{args.frames} frames, draw P95 {p95(batch['costs']):.2f} ms, "
              f"rAF P95 {p95(batch['intervals']):.2f} ms")
        page.evaluate('dispose()')
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--frames', type=int, default=240)
    parser.add_argument('--images', action='store_true')
    run(parser.parse_args())
