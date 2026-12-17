"""Measure live scene presentation and physics time over a repeatable S2 shuttle."""
import argparse
import math
from statistics import mean
from playwright.sync_api import sync_playwright, expect


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--seconds', type=int, default=10)
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--layers', action='store_true', help='Multi-height wind and vegetation')
    args = parser.parse_args()
    assert args.seconds >= 5
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        page = browser.new_page(viewport={'width': 1920, 'height': 1080})
        errors = []
        page.on('pageerror', lambda e: (errors.append(str(e)), print(e, flush=True)))
        page.add_init_script('''
          window.present = [];
          window.latencies = [];
          addEventListener('keydown', e=>{
            if(!['ArrowLeft','ArrowRight'].includes(e.code)||e.repeat)return;
            const dot=document.querySelectorAll('#sticks .stick i')[1];
            const previous=dot.style.left, t=performance.now();
            const observer=new MutationObserver(()=>{
              if(dot.style.left!==previous){latencies.push(performance.now()-t);observer.disconnect()}
            });
            observer.observe(dot,{attributes:true,attributeFilter:['style']});
          },true);
          const prototype = CanvasRenderingContext2D.prototype, write = prototype.putImageData;
          prototype.putImageData = function(...args){
            const result = write.apply(this,args);
            if (this.canvas.id==='scene') present.push(performance.now());
            return result;
          };
        ''')
        page.goto(f'http://127.0.0.1:{args.port}/?demo=S2', wait_until='networkidle')
        expect(page.locator('#goB')).to_contain_text('80.0')
        page.fill('#wind','3')
        page.click('#fly')
        if args.layers:
            page.select_option('#layer','multi')
            page.check('#trees')
            page.click('#scene',position={'x':120,'y':195})
        print(browser.version, page.inner_text('#taskNote'), flush=True)
        page.keyboard.down('w')
        page.wait_for_function("parseFloat(document.querySelector('#clearance').textContent) >= 13", timeout=17000)
        page.keyboard.up('w')
        page.wait_for_timeout(1200)
        page.keyboard.down('ArrowRight')
        page.wait_for_timeout(1200)
        start=page.evaluate('''() => {present.length=0;return [performance.now(),parseFloat(elapsed.textContent)];}''')
        key='ArrowRight'
        for i in range(0,args.seconds,10):
            if i:
                page.keyboard.up(key)
                key='ArrowLeft' if key=='ArrowRight' else 'ArrowRight'
                page.keyboard.down(key)
            page.wait_for_timeout(min(10,args.seconds-i)*1000)
            if i % 60 == 0:
                print(page.inner_text('#phase'),page.inner_text('#elapsed'),page.inner_text('#position'),page.evaluate('present.length'), flush=True)
                assert not errors and not any(x in page.inner_text('#phase') for x in ('暂停','失败')),page.inner_text('#taskNote')
        page.keyboard.up(key)
        end=page.evaluate('''() => [performance.now(),parseFloat(elapsed.textContent),present.slice(),scene.width,scene.height]''')
        stamps=end[2]
        gaps=sorted(b-a for a,b in zip(stamps,stamps[1:]))
        p95=gaps[math.ceil(.95*len(gaps))-1]
        print(f'{end[3]}x{end[4]}, wall {(end[0]-start[0])/1000:.2f} s, sim {end[1]-start[1]:.2f} s, '
              f'{len(stamps)} frames, {1000/mean(gaps):.1f} updates/s, P95 {p95:.1f} ms, max {max(gaps):.1f} ms')
        latency=sorted(page.evaluate('latencies'))
        print(f'{len(latency)} keys, keydown to stick DOM P95 {latency[math.ceil(.95*len(latency))-1]:.1f} ms, '
              f'max {max(latency):.1f} ms, frames >50 ms: {sum(g>50 for g in gaps)}, >100 ms: {sum(g>100 for g in gaps)}')
        assert len(latency)==math.ceil(args.seconds/10)
        assert not errors and abs(end[1]-start[1]-(end[0]-start[0])/1000)<.25
        assert p95 <= 33.3, '移动场景更新时间不达标'
        browser.close()


if __name__=='__main__':
    main()
