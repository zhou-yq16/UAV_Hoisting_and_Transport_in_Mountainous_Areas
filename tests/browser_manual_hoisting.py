"""End-to-end manual hoisting regression on the S2 practice area. Exercises real page inputs and simulation timing."""
import argparse
from pathlib import Path
from playwright.sync_api import sync_playwright, expect


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--capture', type=Path)
    parser.add_argument('--japan', action='store_true')
    args = parser.parse_args()
    up, down = ('ArrowUp', 'ArrowDown') if args.japan else ('w', 's')
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(f'http://127.0.0.1:{args.port}', wait_until='networkidle')
        loc, click, text = page.locator, page.click, page.inner_text
        key = page.keyboard
        page.select_option('#synthetic', 'slope')
        expect(loc('#location')).to_contain_text('斜坡')
        original = text('#slope')
        assert original != '0.00°'
        click('#setA')
        expect(loc('#slope')).to_have_text('0.00°')
        click('#setB')
        expect(loc('#taskNote')).to_contain_text('重叠')
        expect(loc('#goB')).to_be_disabled()
        click('#goA')
        click('#removeA')
        expect(loc('#slope')).to_have_text(original)
        click('#training')
        expect(loc('#goB')).to_contain_text('80.0')
        if args.japan:
            click('[data-layout=mode1]')
        page.fill('#mass', '95')
        click('#fly')
        expect(loc('#taskNote')).to_contain_text('质量')
        page.fill('#mass', '20')
        click('#fly')
        expect(loc('#phase')).to_contain_text('地面待起飞')
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        expect(loc('#phase')).to_contain_text('暂停')
        stamp = text('#elapsed')
        page.wait_for_timeout(150)
        assert text('#elapsed') == stamp
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        key.press('Space')
        key.press('g')
        expect(loc('#taskNote')).to_contain_text('B 平台')
        expect(loc('#events')).to_contain_text('脱钩未完成')

        def hold(k, condition, timeout):
            key.down(k)
            try:
                page.wait_for_function(condition+" || document.querySelector('#phase').textContent.includes('失败')", timeout=timeout)
            finally:
                key.up(k)
            assert '失败' not in text('#phase'), text('#taskNote')

        def stopped():
            page.wait_for_function("parseFloat(document.querySelector('#speed').textContent) <= 0.1", timeout=11000)

        hold(up, "parseFloat(document.querySelector('#clearance').textContent) >= 7", 11000)
        stopped()
        if args.capture:
            page.screenshot(path=str(args.capture))
        hold('ArrowRight', "parseFloat(document.querySelector('#distance').textContent) <= 7", 26000)
        stopped()
        page.wait_for_timeout(6000)
        hold(down, "document.querySelector('#phase').textContent.includes('落地待脱钩')", 16000)
        stopped()
        page.wait_for_timeout(1300)
        key.press('g')
        expect(loc('#phase')).to_have_text('交付完成')
        end = text('#elapsed')
        peak = text('#maxForce')
        print('S2', end, peak, text('#maxSwing'), text('#position'), flush=True)
        click('#maxForce')
        expect(loc('#phase')).to_contain_text('回放')
        assert text('#tension') in peak
        click('#maxBottom')
        assert text('#bottomForce') in text('#maxBottom')
        click('#maxSwing')
        assert text('#swing') in text('#maxSwing')
        # Substep peaks can lie only 1/480 s past a regular sample.
        def cursor():
            return float(text('#duration').split()[0])
        peak_time = cursor()
        click('#prev')
        assert cursor() < peak_time
        click('#next')
        assert cursor() >= peak_time
        page.select_option('#events', '0')
        expect(loc('#elapsed')).to_have_text('0.00 s')
        page.select_option('#rate', '4')
        click('#playback')
        page.wait_for_timeout(300)
        click('#playback')
        assert float(text('#elapsed').split()[0]) > 0.5
        click('#live')
        expect(loc('#elapsed')).to_have_text(end)
        expect(loc('#phase')).to_have_text('交付完成')
        click('#restart')
        expect(loc('#recorder')).to_be_hidden()
        expect(loc('#goA')).to_be_enabled()
        click('#beam')
        page.fill('#wind', '4')
        page.select_option('#windTo', 'N')
        click('#fly')
        hold(up, "parseFloat(document.querySelector('#clearance').textContent) >= 2", 12000)
        key.press('Space')
        expect(loc('#phase')).to_contain_text('暂停')
        assert float(text('#swing').rstrip('°')) > 0
        click('#restart')
        click('#clearPads')
        expect(loc('#goA')).to_be_disabled()
        expect(loc('#goB')).to_be_disabled()
        expect(loc('#slope')).not_to_have_text('0.00°')
        page.goto(f'http://127.0.0.1:{args.port}/?demo=S2')
        expect(loc('#goB')).to_contain_text('80.0')
        expect(loc('#fly')).to_be_enabled()
        expect(loc('#slope')).to_have_text('0.00°')
        assert not errors, errors
        browser.close()
        print('PASS: pads, reset, overlap, mass, focus loss, transport, release, replay, peaks, beam and wind')


if __name__ == '__main__':
    main()
