"""Standalone input regression. Run python -B -X utf8 tests/controls_browser.py."""
from pathlib import Path
from math import isclose

from playwright.sync_api import sync_playwright, expect

WEB = Path(__file__).resolve().parents[1] / 'web'
PAGE = '''<!doctype html><meta charset="utf-8"><body class="flying">
<div id="missionPanel" style="width:198px"><section></section><section class="controls">
<div id="pilotSettings"></div><div id="sticks"></div></section></div>
<button id="resume" onclick="show({})">继续</button><input id="edit"><canvas tabindex="0"></canvas>'''


def mount(page):
    page.route('http://localhost/**', lambda route: route.fulfill(
        content_type='text/html', body=PAGE) if route.request.url.endswith('/') else route.fulfill(
        content_type='text/javascript', path=WEB / 'controls.mjs'))
    page.goto('http://localhost/')
    for sheet in ['style.css', 'mission.css', 'controls.css', 'cockpit.css']:
        if (WEB / sheet).exists():
            page.add_style_tag(path=WEB / sheet)
    page.evaluate('''async () => {
      const {createControls} = await import('/controls.mjs');
      window.pads = [];
      Object.defineProperty(navigator, 'getGamepads', {value: () => pads});
      window.events = [];
      window.controls = createControls({pause: () => events.push('interrupt'), action: name => events.push(name)});
      window.zero = {up:0, forward:0, right:0, yaw:0};
      window.show = (data=zero, live=true) => controls.show({sticks:data}, live);
      window.tick = (n=1) => {let result; while(n--) result = controls.read(1/120); return result};
      window.pre = () => controls.show(null, false);
      document.querySelector('canvas').onkeydown = e => events.push(e.code);
    }''')


def check_keyboard(page):
    ev, kb = page.evaluate, page.keyboard
    assert ev('controls.layout') == 'mode2'
    for mode in ('mode2', 'mode1'):
        ev('pre()')
        page.click(f'[data-layout={mode}]')
        ev('show()')
        expect(page.locator('[data-layout=mode1]')).to_be_disabled()
        page.focus('canvas')
        neutral = dict(up=0, right=0, forward=0, yaw=0, layout=mode)
        left, right = ('up', 'forward') if mode == 'mode2' else ('forward', 'up')
        for axis, pos, neg in [(left, 'w', 's'), (right, 'ArrowUp', 'ArrowDown'),
                               ('yaw', 'd', 'a'), ('right', 'ArrowRight', 'ArrowLeft')]:
            for key, sign in ((pos, 1), (neg, -1)):
                kb.down(key)
                assert 0 < sign * ev('tick()')[axis] < 1
                assert ev('tick(30)') == {**neutral, axis: sign}
                kb.up(key)
                assert 0 < sign * ev('tick()')[axis] < 1
                assert ev('tick(20)') == neutral
        assert ev('events.splice(0)') == []  # No map camera arrows
        for key in ('Shift', 'w', 'd', 'ArrowLeft', 'ArrowUp'):
            kb.down(key)
        assert ev('tick(35)') == dict(up=.3, forward=.3, right=-.3, yaw=.3, layout=mode)
        ev("dispatchEvent(new Event('blur'))")
        assert ev('events.splice(0)') == ['ShiftLeft', 'interrupt']
        assert ev('tick()') == neutral
        ev("dispatchEvent(new Event('focus')); show()")
        kb.down('w')  # OS repeat after an interruption must not resume thrust.
        assert ev('tick(35)') == neutral
        for key in ('Shift', 'w', 'd', 'ArrowLeft', 'ArrowUp'):
            kb.up(key)
        page.focus('#edit')
        kb.down('w')
        assert ev('tick(35)') == neutral
        kb.up('w')
        page.focus('canvas')
        for key in ('g', 'v', '1', '2', 'Space'):
            kb.press(key)
        assert ev('events.splice(0)') == ['KeyG', 'KeyV', 'Digit1', 'Digit2', 'Space']
    kb.down('w')
    assert ev('tick(35).forward') == 1
    ev('controls.reset(); show(zero, false); show()')
    assert ev('tick()') == neutral
    kb.up('w')
    ev('show({up:1,forward:-1,right:.5,yaw:0,layout:"mode2"}, false)')
    assert ev('controls.layout') == 'mode1'
    assert ev("[...document.querySelectorAll('.stick i')].map(i=>[i.style.left,i.style.top])") == [['50%', '20%'], ['65%', '80%']]
    expect(page.locator('.stick-top').first).to_have_text('W 上升')
    kb.down('ArrowDown')
    assert ev('tick(40)') == neutral
    kb.up('ArrowDown')
    assert ev('events.splice(0)') == ['ArrowDown']  # Outside live control the host owns arrows.
    ev('pre()')
    expect(page.locator('.stick-top').first).to_have_text('W 前进')


def check_headings(page):
    # Feed the exact keyboard mapping into the production solver at fixed steps.
    page.route('http://localhost/core/*.mjs', lambda route: route.fulfill(
        content_type='text/javascript', path=WEB / 'core' / route.request.url.rsplit('/', 1)[1]))
    page.evaluate("""async () => {
      const {createCoupledFlight}=await import('/core/coupled.mjs');
      const {geometry}=await import('/core/terrain.mjs');
      const grid={...geometry({n:25,step:10}),heights:Array(625).fill(0),mask:Array(625).fill(1),
        pads:[{id:'A',x:0,y:0,z:0},{id:'B',x:80,y:0,z:0}]};
      window.exercise=turn=>{
        const solver=createCoupledFlight(grid);
        const step=(seconds,axes)=>{
          let state;
          for(let i=0;i<seconds*120;i++){
            state=solver.step(axes||tick());
            if(state.error)throw Error(state.error);
          }
          return state;
        };
        step(2,{up:1});
        if(turn)step(Math.abs(turn),{yaw:Math.sign(turn)});
        step(2,{});
        const {x,y}=step(5).droneVelocity;
        const angle=turn*Math.PI/2, c=Math.cos(angle), s=Math.sin(angle);
        return [s*x+c*y,c*x-s*y];
      };
    }""")
    for mode, forward in [('mode2', 'ArrowUp'), ('mode1', 'w')]:
        page.evaluate('pre()')
        page.click(f'[data-layout={mode}]')
        page.evaluate('show()')
        page.focus('canvas')
        page.keyboard.down(forward)
        page.keyboard.down('ArrowRight')
        try:
            for turn in (0, 1, 2, -1):
                f, r = page.evaluate('turn=>exercise(turn)', turn)
                assert f > 3 and r > 3, (mode, turn, f, r)
        finally:
            page.keyboard.up('ArrowRight')
            page.keyboard.up(forward)
            page.evaluate('controls.reset(); pre()')


def check_resume(page):
    ev, kb = page.evaluate, page.keyboard
    positions = "[...document.querySelectorAll('.stick i')].map(i=>[i.style.left,i.style.top])"
    for mode in ('mode2', 'mode1'):
        page.click(f'[data-layout={mode}]')
        for frame in ('{}', '{sticks:{}}', '{sticks:{layout:null}}'):
            ev(f'controls.show({frame},false)')
            assert ev(positions) == [['50%', '50%'], ['50%', '50%']]
            expect(page.locator('.stick-guide span')).to_have_text('无杆量记录')
        ev('show({up:1},false)')
        assert ev(positions)[0 if mode == 'mode2' else 1] == ['50%', '20%']
        expect(page.locator(f'[data-layout={mode}]')).to_have_attribute('aria-pressed', 'true')
        axis = 'up' if mode == 'mode2' else 'forward'
        page.click('#resume')
        for focus in (True, False):
            kb.down('w')
            assert ev('tick(31)')[axis] == 1
            assert ev("dispatchEvent(new Event('blur')); document.hasFocus()")
            assert ev('events.splice(0)') == ['interrupt']
            kb.up('w')
            ev('show({},false)')
            if focus:
                ev("dispatchEvent(new Event('focus'))")
            kb.down('w')
            assert ev('tick(31)')[axis] == 0
            kb.up('w')
            page.click('#resume')
            assert ev('tick()')[axis] == 0
            kb.down('w')
            assert ev('tick(31)')[axis] == 1
            kb.up('w')
        # A focus event and a resume request cannot override a missing document focus.
        ev("""Object.defineProperty(document, 'hasFocus', {configurable:true, value:()=>false});
          dispatchEvent(new Event('blur')); dispatchEvent(new Event('focus')); show({})""")
        assert ev('events.splice(0)') == ['interrupt']
        kb.down('w')
        assert ev('tick(31)')[axis] == 0
        kb.up('w')
        ev('delete document.hasFocus; pre()')


def check_screen(page):
    page.evaluate('show()')
    ev = page.evaluate
    rects = [s.bounding_box() for s in page.locator('.stick').all()]
    assert len(rects) == 2
    points = [dict(x=r['x'] + r['width']*.5, y=r['y'] + r['height']*.1, id=i+1) for i, r in enumerate(rects)]
    page.mouse.move(points[0]['x'], points[0]['y'])
    page.mouse.down()
    assert ev('tick().forward') == 1
    page.mouse.move(400, 400)
    assert ev('tick()') == dict(forward=-1, yaw=1, up=0, right=0, layout='mode1')
    page.mouse.up()
    assert ev('tick().forward') == 0
    session = page.context.new_cdp_session(page)
    session.send('Input.dispatchTouchEvent', dict(type='touchStart', touchPoints=points))
    assert ev('tick()') == dict(forward=1, yaw=0, up=1, right=0, layout='mode1')
    session.send('Input.dispatchTouchEvent', dict(type='touchCancel', touchPoints=[]))
    assert ev('tick()') == dict(forward=0, yaw=0, up=0, right=0, layout='mode1')
    session.detach()
    pad = page.locator('.stick-guide button').bounding_box()
    page.mouse.move(pad['x']+4, pad['y']+4)
    page.mouse.down()
    page.keyboard.down('ArrowUp')
    assert ev('tick(31).up') == .3
    page.mouse.up()
    assert ev('tick().up') == 1
    page.keyboard.up('ArrowUp')
    ev('pre()')


def check_pad(page):
    ev, loc = page.evaluate, page.locator
    ev('''window.pad = {id:'模拟手柄', index:1, connected:true, axes:[.1,.1,.1,.1,0],
      buttons:Array.from({length:12}, () => ({pressed:false}))};
    window.connect = () => {pads[1]=pad; dispatchEvent(Object.assign(new Event('gamepadconnected'), {gamepad:pad}))};
    connect()''')
    page.click('#pilotSettings summary')
    assert ev("['pilotSettings','sticks'].every(id=>{const el=document.getElementById(id);return el.scrollWidth<=el.clientWidth})")
    enable = loc('[data-enable]')
    cal = loc('[data-calibrate]')
    enable.click()
    expect(loc('.pad-hint')).to_contain_text('回中')
    loc('.pad-grid select').nth(0).select_option('2')
    cal.click()
    expect(loc('.pad-hint')).to_contain_text('不同的轴')
    loc('.pad-grid select').nth(2).select_option('0')
    loc('.pad-grid input').nth(0).check()
    loc('fieldset [type=range]').nth(1).fill('80')
    cal.click()
    ev('pad.axes.fill(-.5)')
    cal.click()
    expect(loc('.pad-hint')).to_contain_text('行程不足')
    ev('pad.axes.fill(.9)')
    cal.click()
    expect(loc('.pad-hint')).to_contain_text('松开')
    ev('pad.axes.fill(.1)')
    cal.click()
    expect(loc('.pad-hint')).to_contain_text('已校准')
    enable.click()
    ev('show()')
    neutral = dict(forward=0, up=0, yaw=0, right=0, layout='mode1')
    assert ev('pad.axes.fill(.12); tick()') == neutral
    axes = ev('pad.axes=[.9,-.5,.9,.532,0]; tick()')
    assert axes['yaw'] == -.8 and axes['right'] == .8 and axes['forward'] == .8 and isclose(axes['up'], -.4)
    assert isclose(ev('pad.buttons[4].pressed=true; tick().right'), .24)
    ev('pad.buttons[4].pressed=false; controls.reset()')
    assert ev('tick()') == neutral
    ev('pad.axes.fill(.1); show(); events.length=0')
    for index, name in [(0, 'release'), (3, 'camera'), (2, 'mode'), (9, 'pause')]:
        ev(f'pad.buttons[{index}].pressed=true; show(); tick(10); show()')
        assert ev('events.splice(0)') == [name]
        ev(f'pad.buttons[{index}].pressed=false; show()')
    ev('show(zero, false); pad.buttons[0].pressed=true; show(zero, false); show()')
    assert ev('events') == []
    ev('pad.buttons[0].pressed=false; show(); pad.axes[0]=.9')
    assert ev('tick().right') == .8
    ev('pads[1]=null; dispatchEvent(Object.assign(new Event("gamepaddisconnected"),{gamepad:pad}))')
    assert ev('events.splice(0)') == ['interrupt']
    assert ev('tick()') == neutral
    ev('show(zero,false); pads[1]={...pad,id:"另一款设备"}; dispatchEvent(new Event("gamepadconnected"))')
    expect(enable).to_be_disabled()
    expect(loc('.pad-device')).to_contain_text('原手柄')
    ev('connect(); show()')
    assert ev('tick()') == neutral
    page.click('#pilotSettings summary')
    expect(enable).to_have_text('确认恢复手柄')
    enable.click()
    expect(loc('.pad-hint')).to_contain_text('回中')
    ev('pad.axes.fill(.1)')
    enable.click()
    ev('show()')
    assert ev('pad.axes[2]=.9; tick().yaw') == -.8
    assert ev('pads[1]=null; tick()') == neutral  # Poll loss without a browser event
    assert ev('events.splice(0)') == ['interrupt']
    ev('pre(); connect()')
    page.click('[data-layout=mode2]')
    page.click('[data-default]')
    ev('pad.axes.fill(0)')
    enable.click()
    ev('show()')
    axes = ev('pad.axes=[1,-1,-1,1,0]; tick()')
    assert axes == dict(forward=-1, up=1, right=-1, yaw=1, layout='mode2')
    ev('dispatchEvent(new Event("blur"))')
    assert ev('events.splice(0)') == ['interrupt']
    ev('show(zero,false); show()')
    assert ev('tick()') == {**neutral, 'layout':'mode2'}
    ev('pad.axes.fill(0); tick()')
    assert ev('pad.axes[1]=-1; tick().up') == 1
    ev('controls.destroy()')
    ev('dispatchEvent(new Event("blur"))')
    assert ev('events') == []


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        page = browser.new_page(has_touch=True)
        page.set_default_timeout(3000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        mount(page)
        for check in (check_keyboard, check_headings, check_resume, check_screen, check_pad):
            check(page)
            assert not errors, errors
            print(check.__name__, 'OK')
        browser.close()
