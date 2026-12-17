"""Export and curve-linked playback regression on the application page."""
from pathlib import Path
import csv, json
from tempfile import TemporaryDirectory
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from playwright.sync_api import expect, sync_playwright
from test_history import server

def main():
  with TemporaryDirectory() as tmp, server(Path(tmp) / 'history') as address, sync_playwright() as pw:
    browser = pw.chromium.launch(channel='msedge', headless=True)
    page = browser.new_page(viewport={'width': 1600, 'height': 1000}, accept_downloads=True)
    errors=[]
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto('http://%s:%s/?demo=S2' % address, wait_until='networkidle')
    page.click('#fly')
    page.keyboard.down('w')
    page.wait_for_function("parseFloat(document.querySelector('#elapsed').textContent) > 1.2")
    page.keyboard.up('w')
    page.click('#saveFlight')
    expect(page.locator('#historyDialog [role=status]')).to_contain_text('已保存到本机')
    article=page.locator('#historyDialog article').first
    with page.expect_download() as info:
      article.get_by_text('导出 CSV', exact=True).click()
    csv_path=Path(tmp)/info.value.suggested_filename
    info.value.save_as(csv_path)
    with csv_path.open(encoding='utf-8-sig',newline='') as stream:data=list(csv.DictReader(stream))
    assert len(data)>20 and data[0]['time_s']=='0'
    with page.expect_download() as info:
      article.get_by_text('导出 JSON', exact=True).click()
    json_path=Path(tmp)/info.value.suggested_filename
    info.value.save_as(json_path)
    exported=json.loads(json_path.read_text(encoding='utf-8'))
    assert exported['format']=='uav-hoisting-session' and len(exported['record']['samples'])==len(data)
    assert len(exported['grid']['pads'])==2
    page.locator('#historyDialog .hist-head button').click()
    page.click('#history')
    page.locator('#historyDialog article').first.get_by_text('以此工况新建', exact=True).click()
    expect(page.locator('#scene')).to_be_hidden()
    expect(page.locator('#fly')).to_be_visible()
    expect(page.locator('#mass')).to_have_value('20')
    expect(page.locator('#length')).to_have_value('6')
    expect(page.locator('#goB')).to_contain_text('80.0')
    page.click('#history')
    page.locator('#historyDialog article').first.get_by_text('打开', exact=True).click()
    expect(page.locator('#seriesChart')).to_be_hidden()
    page.click('#openAnalysis')
    expect(page.locator('#analysisDialog')).to_be_visible()
    expect(page.locator('#seriesChart')).to_be_visible()
    seek=page.locator('#seek');total=float(seek.get_attribute('max'))
    chart=page.locator('#seriesChart'); bounds=chart.bounding_box()
    chart.click(position={'x':bounds['width']*.72,'y':bounds['height']*.5})
    actual=float(seek.input_value())
    assert total*.60 < actual < total*.85, (total,actual)
    assert not errors, errors
    print('PASS: CSV/JSON export includes full session and terrain; chart seek is linked')
    browser.close()
if __name__=='__main__': main()

