"""Optional end-to-end test: start serve.py first. Needs Playwright and Microsoft Edge."""
from pathlib import Path
import argparse
from playwright.sync_api import sync_playwright, expect


def main():
    args = argparse.ArgumentParser()
    args.add_argument('--port', type=int, default=8765)
    args.add_argument('--capture', type=Path)
    opt = args.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        errors = []
        page.on('pageerror', lambda exc: errors.append(str(exc)))
        url = f'http://127.0.0.1:{opt.port}'
        page.goto(url)
        expect(page.locator('#status')).to_have_text('本地 DEM 已加载')
        expect(page.locator('#height')).to_have_text('2157.36 m')
        expect(page.locator('#marker')).to_be_visible()
        if opt.capture:
            page.screenshot(path=str(opt.capture))
        page.click('#source')
        page.locator('#contents details summary').click()
        page.click('#runBench')
        expect(page.locator('#contents')).to_contain_text('9 / 9 通过')
        expect(page.locator('#contents')).to_contain_text('116.1 kg')
        page.locator('#contents summary').first.click()
        expect(page.locator('#contents details').first).to_contain_text('196.20 N')
        page.keyboard.press('Escape')
        page.click('#source')
        expect(page.locator('#contents')).to_contain_text('1.360 m')
        page.click('#close')
        page.click('[data-code=S2]')
        expect(page.locator('#height')).to_have_text('2877.85 m')
        page.click('#top')
        page.locator('#map').click(position={'x': 475, 'y': 320})
        expect(page.locator('#geo')).not_to_have_text('101.02518° E, 38.21514° N')
        expect(page.locator('#geo')).to_contain_text('° E')
        page.locator('#chart').click(position={'x': 128, 'y': 40})
        expect(page.locator('#xy')).to_contain_text('X -')
        page.click('#center')
        expect(page.locator('#height')).to_have_text('2877.85 m')
        page.click('#orbit')
        expect(page.locator('#exag')).to_be_hidden()
        expect(page.locator('#height')).to_have_text('2877.85 m')
        page.locator('#envPanel > details.advanced summary').click()
        page.click('#contours')
        page.click('#showProfile')
        expect(page.locator('#chart')).to_be_hidden()
        page.click('#showProfile')
        expect(page.locator('#chart')).to_be_visible()
        page.click('#reset')
        expect(page.locator('#factor')).to_have_text('1.0×')
        page.click('[data-code=V1]')
        expect(page.locator('#height')).to_have_text('2157.36 m')
        # From the southeast the near ridge obscures the centre of the canyon.
        for _ in range(10):
            page.locator('#map').press('ArrowRight')
        expect(page.locator('#center')).to_have_text('定位采样点')
        page.click('#center')
        expect(page.locator('#marker')).to_be_visible()
        expect(page.locator('#top')).to_have_class('active')
        for name, z in [('slope',0),('valley',0),('ridge',120),('flat',0)]:
            page.select_option('#synthetic', name)
            expect(page.locator('#height')).to_have_text(f'{z}.00 m')
        expect(page.locator('#geo')).to_have_text('合成局部坐标')
        for query in ['/api/geo?code=V1&x=nan&y=1','/api/terrain?code=X','/api/geo?code=S2&x=1801&y=0']:
            assert page.request.get(url+query).status == 400
        page.route('**/api/terrain?code=V1', lambda r: r.fulfill(status=503, json={'error': 'DEM 不可用'}))
        page.route('**/api/terrain?code=S2', lambda r: r.fulfill(status=503, json={'error': 'DEM 不可用'}))
        page.reload()
        expect(page.locator('#notice')).to_contain_text('DEM 不可用')
        page.select_option('#synthetic','ridge')
        expect(page.locator('#height')).to_have_text('120.00 m')
        expect(page.locator('#notice')).to_be_hidden()
        assert not errors, errors
        browser.close()
        print('PASS: DEM, point picking, profile, benchmarks, viewpoint, synthetic surfaces, invalid inputs, missing DEM')


if __name__ == '__main__':
    main()
