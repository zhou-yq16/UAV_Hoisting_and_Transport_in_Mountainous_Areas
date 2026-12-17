"""Exercise cable failure replay, unsaved edits and environment settings in an isolated archive."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_history import server


def main():
    with TemporaryDirectory() as temp, server(Path(temp)) as address, sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        page = browser.new_page(viewport={'width': 1600, 'height': 1000})
        page.set_default_timeout(12000)
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack))
        page.goto('http://%s:%s/?demo=S2' % address, wait_until='networkidle')
        loc = page.locator
        page.click('#environment')
        page.fill('#preview-wind', '3')
        page.select_option('#preview-windTo', 'NE')
        page.select_option('#layer', 'multi')
        page.check('#trees')
        page.check('#forestCollision')
        page.fill('#forestSeed', '41')
        page.click('#levelChecks button:last-child')
        expect(loc('#levelChecks [aria-pressed=true]')).to_have_count(4)
        expect(loc('#envPreview')).to_be_visible()
        expect(loc('#profileWindLegend')).to_have_text('绝对海拔 · 每 250 m')
        expect(loc('#chart')).to_have_attribute('aria-label', '东西向剖面图，风场按绝对海拔每 250 米采样，点击选择位置')
        page.uncheck('#arrows')
        expect(loc('#profileWindLegend span')).to_have_count(0)
        page.check('#arrows')
        expect(loc('#profileWindLegend')).to_have_text('绝对海拔 · 每 250 m')
        assert page.evaluate('''() => {
          const c=document.querySelector('#envPreview');
          return c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(x=>x>0);
        }''')
        page.click('#mission')
        expect(loc('#wind')).to_have_value('3')
        expect(loc('#windTo')).to_have_value('NE')
        page.select_option('#aircraft', 'quad35')
        expect(loc('#weight')).to_contain_text('56.8')
        page.select_option('#aircraft', 'fc100')
        page.click('#beam')
        page.click('.material summary')
        page.uncheck('#swivel')
        expect(loc('#twistK')).to_be_visible()
        page.fill('#breakForce', '150')
        page.fill('#breakDelay', '3.2')
        page.click('#fly')
        expect(loc('#layer')).to_have_value('multi')
        expect(loc('#trees')).to_be_checked()
        page.uncheck('#trees')
        expect(loc('#obstacleStatus')).to_contain_text('隐藏')
        expect(loc('#phase')).to_contain_text('地面待起飞')
        expect(loc('#lineState')).to_contain_text('松绳')
        page.keyboard.down('w')
        expect(loc('#phase')).to_contain_text('载荷下落', timeout=15000)
        page.keyboard.up('w')
        expect(loc('#phase')).to_contain_text('载荷撞地')
        expect(loc('#events')).to_contain_text('断裂后载荷下落')
        expect(loc('#events')).to_contain_text('断裂后载荷撞地')
        expect(loc('#branchLoads')).not_to_have_text('—')
        page.click('#saveFlight')
        expect(loc('#historyDialog [role=status]')).to_contain_text('已保存到本机')
        page.reload(wait_until='networkidle')
        page.click('#history')
        page.locator('#historyDialog article').get_by_text('打开').click()
        expect(loc('#sceneName')).to_contain_text('历史回放')
        page.select_option('#events', index=page.locator('#events option').count()-1)
        expect(loc('#taskNote')).to_contain_text('载荷撞地')
        expect(loc('#obstacleStatus')).to_contain_text('碰撞')
        page.click('#live')
        page.click('#fly')
        page.keyboard.down('s')
        page.wait_for_function("parseFloat(document.querySelector('#elapsed').textContent)>3.2")
        page.keyboard.up('s')
        page.keyboard.press('Space')
        expect(loc('#phase')).to_contain_text('暂停')
        page.click('#layerDetail summary')
        page.check('#debugNodes')
        page.uncheck('#trail')
        page.click('#layerDetail summary')
        page.keyboard.press('Space')
        page.keyboard.down('w')
        page.wait_for_function("parseFloat(document.querySelector('#clearance').textContent)>1")
        page.keyboard.up('w')
        assert not errors, errors
        print('PASS: shared layers, aircraft, hidden forest, bridle, failure replay, slack and lift')
        browser.close()


if __name__ == '__main__':
    main()
