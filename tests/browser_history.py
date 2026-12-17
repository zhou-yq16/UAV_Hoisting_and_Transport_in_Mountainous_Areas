"""Real page, isolated loopback servers. Run from the project root with Edge."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_history import server


# Drive the same production modules on fixed ticks to include completed missions
# without waiting for real-time keyboard input or depending on display timing.
DELIVER = """async () => {
  const {makeRecord}=await import('/core/record.mjs');
  const {createFlight}=await import('/core/flight.mjs');
  const {createCoupledFlight}=await import('/core/coupled.mjs');
  const {prepare}=await import('/render.mjs');
  const {buildTerrain}=await import('/core/pads.mjs');
  const {saveFlight}=await import('/history.mjs');
  const query='code=flat',raw=await (await fetch('/api/terrain?'+query)).json();
  const grid=buildTerrain(prepare({...raw,query}),[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
  const rows=[];
  for(const [kind,legacy] of [['box',false],['beam',false],['box',true]]){
    const config={kind,mass:20,length:6,windX:0,windY:0};
    const solver=(legacy?createFlight:createCoupledFlight)(grid,config);
    const record=makeRecord(solver,{config,pads:grid.pads,terrain:query});
    if(legacy)record.formatVersion=1;
    for(const [duration,input] of [[4,{up:1}],[1,{}],[legacy?15:16,legacy?{east:1}:{right:1}],
        [6,{}],[legacy?8.6:5.2,{up:-1}],[legacy?0:1.5,{up:1}],[legacy?2:1.5,{}],[1/120,{release:true}]]){
      record.advance(duration,()=>legacy?input:{forward:0,right:0,up:0,yaw:0,mode:'gps',layout:'mode2',release:false,...input});
    }
    if(!record.latest.done)throw Error(record.latest.error||record.latest.notice||'delivery failed');
    const id=await saveFlight({record,grid});
    const {latest,peaks,controls}=record;
    rows.push({id,latest,peaks,controls,pads:grid.pads,faces:[...grid.patches].length});
  }
  return rows;
}"""


def main():
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        root = Path(tmp)
        browser = pw.chromium.launch(channel='msedge', headless=True)
        errors = []

        def visit(address, demo=False, offline=False):
            page = browser.new_page(viewport={'width': 1600, 'height': 1000})
            page.set_default_timeout(6500)
            page.on('pageerror', lambda e: (errors.append(str(e)), print(e, flush=True)))
            if offline:
                page.route('**/api/terrain*', lambda route: route.abort())
            page.goto('http://%s:%s/' % address + ('?demo=S2' if demo else ''), wait_until='networkidle')
            expect(page.locator('#historyDialog')).to_have_count(1)
            return page

        checks = {}
        with server(root) as address:
            page = visit(address, True)
            for kind in ('box', 'beam'):
                page.click('#'+kind)
                page.click('#fly')
                page.keyboard.down('w')
                page.wait_for_function("parseFloat(document.querySelector('#elapsed').textContent) > 1.2")
                page.keyboard.up('w')
                page.click('#saveFlight')
                expect(page.locator('#historyDialog [role=status]')).to_contain_text('已保存到本机')
                checks[kind] = [page.inner_text('#'+key) for key in ('elapsed','maxForce','maxBottom','maxSwing')]
                print(kind, checks[kind], flush=True)
                page.keyboard.press('Escape')
                if kind == 'box':
                    page.click('#restart')
            # Continue without saving, then return to this exact paused frame.
            page.keyboard.press('Space')
            page.wait_for_function("parseFloat(document.querySelector('#elapsed').textContent) > 2")
            page.keyboard.press('Space')
            page.select_option('#camera','cargo')
            stamp = [page.inner_text(k) for k in ('#elapsed', '#position', '#sceneDetail')]
            page.click('#history')
            page.locator('#historyDialog [name=kind]').select_option('box')
            page.locator('#historyDialog article').get_by_text('打开').click()
            expect(page.locator('#sceneName')).to_contain_text('历史回放')
            page.click('#live')
            assert stamp == [page.inner_text(k) for k in ('#elapsed', '#position', '#sceneDetail')]
            expect(page.locator('#camera')).to_have_value('cargo')
            expect(page.locator('#saveFlight')).to_be_visible()
            deliveries = page.evaluate(DELIVER)
            page.close()
        # New listener and browser context. Reload from disk without the DEM service.
        with server(root) as address:
            offline = visit(address, offline=True)
            expect(offline.locator('#notice')).to_be_visible()
            offline.click('#history')
            offline.locator('#historyDialog article').first.get_by_text('打开').click()
            expect(offline.locator('#scene')).to_be_visible()
            expect(offline.locator('#notice')).to_be_hidden()
            offline.click('#live')
            expect(offline.locator('#notice')).to_be_visible()
            offline.close()
            page = visit(address)
            page.select_option('#synthetic', 'slope')
            expect(page.locator('#location')).to_contain_text('斜坡')
            page.route('**/api/terrain*', lambda route: route.abort())
            dialog = page.locator('#historyDialog')
            rows = dialog.locator('article')
            for kind in ('box','beam'):
                page.click('#history')
                expect(rows).to_have_count(5)
                dialog.locator('[name=kind]').select_option(kind)
                dialog.locator('[name=result]').select_option('未完成')
                dialog.locator('[name=q]').fill('S2 80.0')
                expect(rows).to_have_count(1)
                dialog.locator('[name=to]').fill('2000-01-01')
                expect(rows).to_have_count(0)
                dialog.locator('[name=to]').fill('')
                rows.get_by_text('打开').click()
                expect(dialog).to_be_hidden()
                expect(page.locator('#sceneName')).to_have_text('历史回放')
                expect(page.locator('#saveFlight')).to_be_hidden()
                expect(page.locator('#release')).to_be_disabled()
                duration = float(page.inner_text('#duration').split()[-2])
                assert abs(duration - float(checks[kind][0].split()[0])) < .0051
                for key, peak, reading in zip(('maxForce','maxBottom','maxSwing'),checks[kind][1:],
                                              ('tension','bottomForce','swing')):
                    assert page.inner_text('#'+key) == peak
                    if '—' in peak:
                        expect(page.locator('#'+key)).to_be_disabled()
                    else:
                        page.click('#'+key)
                        assert page.inner_text('#'+reading) in peak
                page.select_option('#events','0')
                expect(page.locator('#elapsed')).to_have_text('0.00 s')
                page.click('#next')
                assert page.inner_text('#elapsed') != '0.00 s'
                page.click('#prev')
                page.select_option('#camera','fpv')
                page.select_option('#rate','4')
                page.click('#playback')
                expect(page.locator('#elapsed')).to_have_text(checks[kind][0])
                page.click('#live')
                expect(page.locator('#location')).to_contain_text('斜坡')
            for saved in deliveries:
                replay = page.evaluate("""async id=>{
                    const {loadFlight}=await import('/history.mjs');
                    const {grid,record}=await loadFlight(id);
                    const {latest,peaks,controls}=record;
                    return {id,latest,peaks,controls,pads:grid.pads,faces:grid.patches.size,
                            release:record.events.find(e=>!e.attached).time};
                }""", saved['id'])
                assert replay.pop('release') == saved['latest']['time']
                for key in ['latest','peaks']:
                    frames = [(saved[key], replay[key])] if key == 'latest' else [
                        (v, replay[key][k]) for k, v in saved[key].items()]
                    for original, restored in frames:
                        assert all(restored[k] == value for k, value in original.items())
                for key in ['pads','faces','controls']:
                    assert saved[key] == replay[key]
            page.click('#history')
            dialog.locator('[name=result]').select_option('完成')
            expect(rows).to_have_count(3)
            dialog.locator('[name=q]').fill('P2')
            rows.get_by_text('打开').click()
            expect(page.locator('#maxBottom')).to_be_disabled()
            expect(page.locator('#bottomForce')).to_have_text('—')
            expect(page.locator('#tilt')).to_have_text('—')
            page.select_option('#events', index=page.locator('#events option').count()-1)
            expect(page.locator('#phase')).to_contain_text('交付完成')
            page.click('#live')
            for directory in root.iterdir():
                (directory/'samples-0').write_bytes(b'broken')
            page.click('#history')
            rows.first.get_by_text('打开').click()
            expect(dialog.locator('[role=status]')).to_contain_text('校验失败')
            expect(page.locator('#location')).to_contain_text('斜坡')
            page.on('dialog', lambda modal: modal.accept())
            rows.first.get_by_text('删除').click()
            expect(rows).to_have_count(4)
            assert not errors, errors
            browser.close()
            print('PASS: five saves, completed deliveries, legacy fields, restart, search, replay, peaks, terrain isolation, corruption, delete')


if __name__ == '__main__':
    main()
