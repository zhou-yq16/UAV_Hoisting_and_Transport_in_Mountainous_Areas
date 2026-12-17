"""Exercise route planning, autonomous flight, and persisted no-route and success records."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_history import server


def main():
    with TemporaryDirectory() as tmp, server(Path(tmp)) as address, sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        page = browser.new_page(viewport={'width': 1600, 'height': 1000})
        page.set_default_timeout(15000)
        errors = []
        page.on('pageerror', lambda error: errors.append(error.message))
        page.goto('http://%s:%s/?demo=S2' % address, wait_until='networkidle')
        loc = page.locator
        page.select_option('#taskType', 'auto')
        expect(loc('#climbSpeed')).to_have_value('3')
        expect(loc('#descentSpeed')).to_have_value('3')
        page.fill('#climbSpeed', '2.5')
        page.fill('#descentSpeed', '2.5')
        page.fill('#cruiseRise', '60')
        page.click('#fly')
        expect(loc('#sceneDetail')).to_contain_text('直达')
        expect(loc('#camera')).to_have_value('route')
        expect(loc('#release')).to_be_disabled()
        expect(loc('#atti')).to_be_disabled()
        expect(loc('#phase')).to_contain_text('自动')
        page.keyboard.press('Space')
        expect(loc('#phase')).to_contain_text('暂停')
        page.keyboard.press('Space')
        expect(loc('#phase')).to_have_text('交付完成', timeout=125000)
        page.click('#saveFlight')
        expect(loc('#historyDialog [role=status]')).to_contain_text('已保存到本机')
        page.reload(wait_until='networkidle')
        page.click('#history')
        article = loc('#historyDialog article')
        expect(article).to_have_count(1)
        article.filter(has_text='完成').get_by_text('打开', exact=True).click()
        expect(loc('#sceneDetail')).to_contain_text('直达')
        page.select_option('#events', index=loc('#events option').count()-1)
        expect(loc('#phase')).to_have_text('回放 · 交付完成')
        page.click('#live')
        page.click('#history')
        article.filter(has_text='完成').get_by_text('打开', exact=True).click()
        expect(loc('#phase')).to_have_text('回放 · 交付完成')
        assert not errors, errors
        print('PASS: S2 automatic delivery, pause/resume, delivery archive')
        browser.close()


if __name__ == '__main__':
    main()
