"""Terrain selection, interaction and landing-pad regression. Start serve.py first."""
import argparse
from time import perf_counter
from playwright.sync_api import sync_playwright, expect


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    url = f'http://127.0.0.1:{parser.parse_args().port}'
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        page = browser.new_page(viewport={'width': 1920, 'height': 1080})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(url, wait_until='networkidle')
        loc = page.locator
        expect(loc('#status')).to_have_text('本地 DEM 已加载')
        presets = page.request.get(url+'/api/overview').json()['presets']
        assert len(presets) == 8
        times = []
        for trial in range(2):
            for p in presets:
                code = p['code']
                t = perf_counter()
                page.click(f'[data-code={code}]')
                expect(loc('#dataset')).to_contain_text(code)
                expect(loc('#geo')).to_have_text(f"{p['lon']:.5f}° E, {p['lat']:.5f}° N")
                expect(loc('#extent')).to_have_text('3.6 × 3.6 km')
                if trial:
                    times.append(perf_counter()-t)
        print(f'Edge {browser.version} 1920×1080，8 个缓存预设切换用时 {min(times):.3f}–{max(times):.3f} s')
        assert max(times) < 3
        page.click('#openAtlas')
        expect(loc('#mapState')).to_be_empty()
        fields = ['west', 'east', 'south', 'northBound']

        def bounds():
            return [float(page.input_value('#'+k)) for k in fields]

        def fill(values):
            for k, v in zip(fields, values):
                page.fill('#'+k, str(v))

        with page.expect_response(lambda r: '/api/overview.png?' in r.url) as cropped:
            page.click('[data-preset=V1]')
        assert cropped.value.ok
        original = bounds()
        fill(original)
        page.click('#applyArea')
        expect(loc('#atlas')).to_be_hidden()
        expect(loc('#height')).to_have_text('2157.36 m')
        expect(loc('#location')).to_contain_text('自定义')
        page.click('#miniMap')
        assert original == bounds()
        page.click('[data-preset=S2]')
        pane = loc('#overview').bounding_box()
        cx, cy = pane['x']+pane['width']/2, pane['y']+pane['height']/2

        def drag(x0, y0, x1, y1):
            page.mouse.move(cx+x0, cy+y0)
            page.mouse.down()
            page.mouse.move(cx+x1, cy+y1, steps=4)
            page.mouse.up()

        before = bounds()
        drag(-330, -100, -310, -100)  # 平移视图不改选区
        assert before == bounds()
        page.click('#zoomTo')
        page.click('#boxMode')
        drag(160, 90, -160, -90)
        boxed = bounds()
        assert boxed[0] < boxed[1] and boxed[2] < boxed[3] and boxed != before
        drag(0, 0, 31, -15)
        moved = bounds()
        assert all(m > b for m, b in zip(moved, boxed))
        assert abs(moved[1]-moved[0]-boxed[1]+boxed[0]) < 2e-9
        page.click('#grow')
        assert bounds()[0] < moved[0]
        page.click('#shrink')
        assert bounds() == moved
        page.mouse.move(cx, cy)
        page.mouse.wheel(0, -110)
        assert bounds() == moved
        with page.expect_response(lambda r: '/api/terrain?code=custom' in r.url) as response:
            page.click('#applyArea')
        g = response.value.json()
        assert g['nx'] > g['ny'] and g['stepX'] != g['stepY']
        expect(loc('#atlas')).to_be_hidden()
        expect(loc('#height')).to_have_text(f"{g['center_check']['grid_height']:.2f} m")
        page.click('#top')
        with page.expect_response(lambda r: '/api/geo?code=custom' in r.url) as request:
            loc('#chart').click(position={'x': 100, 'y': 35})
        geo = request.value.json()
        expect(loc('#geo')).to_have_text(f"{geo['lon']:.5f}° E, {geo['lat']:.5f}° N")
        expect(loc('#xy')).to_contain_text('X -')
        saved = page.inner_text('#geo')
        page.click('#openAtlas')
        assert bounds() == moved
        page.fill('#west', '')
        expect(loc('#applyArea')).to_be_disabled()
        fill([94, 94.04, 36, 36.03])
        page.click('#applyArea')
        expect(loc('#atlasError')).to_contain_text('有效高程')
        expect(loc('#atlas')).to_be_visible()
        page.click('#atlasClose')
        expect(loc('#geo')).to_have_text(saved)
        page.select_option('#synthetic', 'flat')
        page.click('#mission')
        for key, text in [('box', '单吊点'), ('beam', '双吊点')]:
            page.click('#'+key)
            page.click('#environment')
            page.click('#source')
            page.locator('#contents details summary').click()
            page.click('#runBench')
            expect(loc('#contents')).to_contain_text('允许仿真放置')
            expect(loc('#contents')).to_contain_text(text)
            expect(loc('#contents')).to_contain_text('刚好绷直')
            page.click('#close')
            page.click('#mission')
        page.click('#environment')
        page.select_option('#synthetic', 'slope')
        expect(loc('#height')).to_have_text('0.00 m')
        expect(loc('#location')).to_contain_text('斜坡')
        page.click('#siteDetail')
        expect(loc('#contents')).to_contain_text('拒绝放置')
        expect(loc('#contents')).to_contain_text('未生成挂接初态')
        page.keyboard.press('Escape')
        page.set_viewport_size({'width': 390, 'height': 844})
        page.click('#openAtlas')
        page.click('[data-preset=S2]')
        page.click('#applyArea')
        expect(loc('#height')).to_have_text('2877.85 m')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert not errors, errors
        browser.close()
        print('PASS: 8 presets, coordinate roundtrip, drag, rectangle, zoom, invalid area, profile, rigging, mobile')


if __name__ == '__main__':
    main()
