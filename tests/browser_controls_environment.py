"""Integrated flight controls, weather, cameras and pause behavior on a running server."""
import argparse
import re
from pathlib import Path
from playwright.sync_api import expect, sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--capture', type=Path)
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        page = browser.new_page(viewport={'width': 1600, 'height': 1000})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.set_default_timeout(9500)
        page.goto(f'http://127.0.0.1:{args.port}/?demo=S2', wait_until='networkidle')
        loc, key, text = page.locator, page.keyboard, page.inner_text
        page.click('#beam')
        page.fill('#wind', '4')
        page.select_option('#windTo', 'NE')
        page.click('#missionPanel .advanced summary')
        for field, value in [('seed', '91'), ('gust', '0.18'), ('shear', '0.23'),
                             ('segments', '10'), ('temperatureC', '-5'), ('seaLevelPressurePa', '70000')]:
            page.fill('#'+field, value)
        page.click('#fly')
        expect(loc('#taskNote')).to_contain_text('气压')
        expect(loc('#scene')).to_be_hidden()
        page.fill('#seaLevelPressurePa', '99000')
        page.click('#fly')
        expect(loc('#pilotSettings [data-layout=mode2]')).to_be_disabled()
        expect(loc('#xy')).to_contain_text('10 段索')
        expect(loc('#piloting')).to_contain_text('GPS')
        page.evaluate('''() => {
          const dot=document.querySelector('#sticks .stick i');
          window.addEventListener('keydown', e=>{
            const t=performance.now();
            const o=new MutationObserver(()=>{
              if(parseFloat(dot.style.top)<50){window.stickDelay=performance.now()-t;o.disconnect()}
            });
            o.observe(dot,{attributes:true,attributeFilter:['style']});
          },{once:true,capture:true});
        }''')
        key.down('w')
        page.wait_for_function("parseFloat(document.querySelector('#clearance').textContent)>9", timeout=16000)
        key.up('w')
        delay = page.evaluate('window.stickDelay')
        assert delay is not None and delay >= 0
        assert float(text('#localWind').split()[0]) > 0 and 0.7 < float(text('#density').split()[0]) < 1.1
        key.down('d')
        page.wait_for_function("parseFloat(document.querySelector('#heading').textContent)>65 && parseFloat(document.querySelector('#heading').textContent)<95")
        key.up('d')
        page.wait_for_timeout(700)
        key.down('ArrowUp')
        key.press('v')
        expect(loc('#camera')).to_have_value('orbit')
        key.press('c')
        expect(loc('#camera')).to_have_value('top')
        page.wait_for_function("parseFloat(document.querySelector('#position').textContent.split('X ')[1])>6")
        key.up('ArrowUp')
        key.press('2')
        expect(loc('#piloting')).to_contain_text('ATTI')
        key.press('1')
        expect(loc('#piloting')).to_contain_text('GPS')
        page.select_option('#camera', 'chase')
        page.wait_for_timeout(500)
        if args.capture:
            page.screenshot(path=str(args.capture))
        key.press('Space')
        expect(loc('#phase')).to_contain_text('暂停')
        def stamp():
            return [text('#'+i) for i in ('elapsed','position','maxSwing','maxForce','maxBottom')]
        before = stamp()
        for camera in ('orbit','fpv','top','north','cargo','route','chase'):
            page.select_option('#camera', camera)
            expect(loc('#camera')).to_have_value(camera)
            page.mouse.move(900, 400)
            page.mouse.wheel(0, -90)
        page.check('#trees')
        for layer in ('5','30','60','10'):
            page.select_option('#layer', layer)
        page.uncheck('#arrows')
        expect(loc('#layer')).to_be_disabled()
        page.check('#arrows')
        page.wait_for_timeout(10000)
        assert stamp() == before
        key.press('Space')
        expect(loc('#elapsed')).not_to_have_text(before[0])
        key.down('ArrowUp')
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        key.up('ArrowUp')
        expect(loc('#phase')).to_contain_text('暂停')
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        key.press('Space')
        expect(loc('#phase')).not_to_have_text(re.compile('.*暂停.*'))
        expect(loc('#sticks .stick i').last).to_have_css('top', re.compile(r'.+px'))
        page.wait_for_function("document.querySelectorAll('#sticks .stick i')[1].style.top==='50%'")
        page.click('#restart')
        expect(loc('#map')).to_be_visible()
        expect(loc('#scene')).to_be_hidden()
        # Exercise the actual mission's polling path with a simulated device.
        # Poll loss happens without a gamepaddisconnected DOM event.
        page.evaluate('''() => {
          window.pad={id:'controls-regression',index:0,connected:true,mapping:'standard',axes:[0,0,0,0],
            buttons:Array.from({length:10},()=>({pressed:false}))};
          Object.defineProperty(navigator,'getGamepads',{value:()=>pad.connected?[pad]:[]});
          dispatchEvent(new Event('gamepadconnected'));
        }''')
        page.click('#pilotSettings summary')
        page.click('[data-enable]')
        expect(loc('#pilotSettings summary')).to_contain_text('已启用')
        page.click('#fly')
        page.evaluate('pad.axes[1]=-1')
        page.wait_for_function("parseFloat(document.querySelector('#clearance').textContent)>1")
        page.evaluate('pad.connected=false')
        expect(loc('#phase')).to_contain_text('暂停')
        expect(loc('#pilotSettings summary')).to_contain_text('已断开')
        at_loss = stamp()
        page.wait_for_timeout(250)
        assert stamp() == at_loss
        page.evaluate("pad.connected=true;dispatchEvent(new Event('gamepadconnected'))")
        page.click('#pilotSettings summary')
        page.click('[data-enable]')
        expect(loc('.pad-hint')).to_contain_text('回中')
        page.evaluate('pad.axes[1]=0')
        page.click('[data-enable]')
        expect(loc('#pilotSettings summary')).to_contain_text('已启用')
        assert stamp() == at_loss
        page.click('#fly')
        expect(loc('#elapsed')).not_to_have_text(at_loss[0])
        page.evaluate('pad.buttons[9].pressed=true')
        expect(loc('#phase')).to_contain_text('暂停')
        assert not errors, errors
        print(f'PASS: controls, keydown to stick DOM {delay:.1f} ms, paused state {before}')
        browser.close()


if __name__ == '__main__':
    main()
