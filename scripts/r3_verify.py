import asyncio, json, os, time
from playwright.async_api import async_playwright
BASE='http://127.0.0.1:8123/index.html'
OUT='/tmp/r3_shots'
os.makedirs(OUT, exist_ok=True)
results={}

async def get_state(pg):
  return await pg.evaluate('''() => {
    const c = Chart.getChart('chartTrend');
    const t = window._trendSeries || {};
    return {
      scope: document.getElementById('trendScope')?.value,
      scopeValue: document.getElementById('trendScopeValue')?.value || '',
      scopeValueWrapHidden: document.getElementById('trendScopeValueWrap')?.hidden,
      scopeValueOptions: [...document.querySelectorAll('#trendScopeValue option')].map(o=>o.value),
      sourceLabel: document.getElementById('sourceMsLabel')?.textContent,
      checkboxes: [...document.querySelectorAll('#sourceMsList input')].map(i=>({v:i.value,c:i.checked})),
      sub: document.getElementById('trendSub')?.textContent,
      note: document.getElementById('trendNote')?.textContent,
      series: {scope:t.scope, scopeValue:t.scopeValue, scopeLabel:t.scopeLabel, labels:t.labels, recordCount:t.recordCount, pointCount:t.pointCount, sourceCount:t.sourceCount, specCount:t.specCount, categoryCount:t.categoryCount, datasets:(t.datasets||[]).map(d=>({label:d.label,source:d.source,spec:d.spec,category:d.category,market:d.market,color:d.borderColor,points:d._pointCount,showLine:d.showLine,dataNonZero:(d.data||[]).filter(v=>v!==null&&v!==undefined).length, data:d.data}))},
      chart: c ? {labels:c.data.labels, datasets:c.data.datasets.map(d=>({label:d.label,color:d.borderColor,hidden:!!(c.getDatasetMeta(c.data.datasets.indexOf(d))?.hidden),showLine:d.showLine,points:d.data.filter(v=>v!==null&&v!==undefined).length,data:d.data}))} : null,
      legendHeight: c && c.legend ? c.legend.height : null,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
    };
  }''')

async def hover_point(pg, ds_i, pt_i, last_only=False):
  box = await pg.locator('#chartTrend').bounding_box()
  pos = await pg.evaluate('''([di, pi, lastOnly]) => {
    const c = Chart.getChart('chartTrend');
    const meta = c.getDatasetMeta(di);
    if (lastOnly) {
      const idx = c.data.labels.length - 1;
      const x = c.scales.x.getPixelForValue(idx);
      const y = c.chartArea.top + (c.chartArea.bottom - c.chartArea.top) * 0.45;
      return {x, y};
    }
    const el = meta.data[pi];
    return {x: el.x, y: el.y};
  }''', [ds_i, pt_i, last_only])
  await pg.mouse.move(box['x']+pos['x'], box['y']+pos['y'])
  await pg.wait_for_timeout(350)
  return await pg.evaluate('''() => { const c=Chart.getChart('chartTrend'); return c.tooltip.getActiveElements().map(a=>({di:a.datasetIndex,idx:a.index})); }''')

async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(executable_path='/usr/local/bin/chromium', headless=True, args=['--no-sandbox'])
    ctx = await b.new_context(viewport={'width':1440,'height':1100}, locale='zh-CN')
    pg = await ctx.new_page()
    errs=[]
    pg.on('pageerror', lambda e: errs.append('PAGEERROR '+str(e)))
    pg.on('console', lambda m: errs.append('CONSOLE '+m.type+' '+m.text) if m.type=='error' else None)
    await pg.goto(BASE, wait_until='networkidle')
    await pg.evaluate("localStorage.removeItem('al_manual_prices_v2'); localStorage.removeItem('al_auto_backup_v2');")
    await pg.reload(wait_until='networkidle'); await pg.wait_for_timeout(800)
    card = pg.locator('.trend-card')

    # default 30d real 2 sources
    s = await get_state(pg); results['01_default_30d']=s
    await card.screenshot(path=f'{OUT}/R3_01_desktop_default_2sources.png')
    assert s['scope']=='all' and s['series']['datasets'].__len__()==2
    assert s['series']['datasets'][0]['source'].startswith('SHFE') and s['series']['datasets'][1]['source'].startswith('CCMN')
    assert s['series']['datasets'][0]['color']!=s['series']['datasets'][1]['color']
    assert s['series']['datasets'][0]['points']==21 and s['series']['datasets'][1]['points']==1
    assert s['series']['datasets'][0]['showLine'] is True and s['series']['datasets'][1]['showLine'] is False
    assert all(x['c'] for x in s['checkboxes'])

    # B tooltip on CCMN single point
    active = await hover_point(pg, 1, 21)
    results['02_hover_ccmn_active']=active
    await card.screenshot(path=f'{OUT}/R3_02_desktop_tooltip_ccmn.png')

    # E all history
    await pg.click('#rangeSeg button[data-range="all"]'); await pg.wait_for_timeout(400)
    s = await get_state(pg); results['03_all_history']=s
    assert s['series']['labels'][0]=='2026-12-01'
    assert s['series']['datasets'][0]['points']==22 # SHFE 22 unique actual dates, duplicate 12-30 collapsed to one point
    assert s['series']['datasets'][1]['points']==1
    assert s['series']['recordCount']==24 and s['series']['pointCount']==23
    await card.screenshot(path=f'{OUT}/R3_03_desktop_all_history_2sources.png')

    # legend click hide CCMN, other remains
    box = await pg.locator('#chartTrend').bounding_box()
    hb = await pg.evaluate('''() => { const c=Chart.getChart('chartTrend'); return c.legend.legendHitBoxes[1]; }''')
    await pg.mouse.click(box['x']+hb['left']+hb['width']/2, box['y']+hb['top']+hb['height']/2)
    await pg.wait_for_timeout(300)
    st = await pg.evaluate('''() => { const c=Chart.getChart('chartTrend'); return {hidden:c.data.datasets.map((d,i)=>!!(c.getDatasetMeta(i).hidden)), labels:c.data.labels.length}; }''')
    results['04_legend_click']=st
    assert st['hidden']==[False, True]
    await card.screenshot(path=f'{OUT}/R3_04_desktop_legend_hide_ccmn.png')
    await pg.mouse.click(box['x']+hb['left']+hb['width']/2, box['y']+hb['top']+hb['height']/2); await pg.wait_for_timeout(250)
    st2 = await pg.evaluate('''() => { const c=Chart.getChart('chartTrend'); return c.data.datasets.map((d,i)=>!!c.getDatasetMeta(i).hidden); }''')
    results['04b_legend_show_again']=st2
    assert st2==[False, False]

    # Scene A: only SHFE by unchecking CCMN
    await pg.click('#sourceMsBtn'); await pg.wait_for_timeout(150)
    await pg.uncheck('#sourceMsList input[value="CCMN 长江现货 A00铝"]'); await pg.wait_for_timeout(350)
    await pg.mouse.click(20, 20); await pg.wait_for_timeout(150)
    s = await get_state(pg); results['05_scene_a_shfe_only']=s
    assert len(s['series']['datasets'])==1 and s['series']['datasets'][0]['source'].startswith('SHFE')
    assert s['series']['datasets'][0]['points']==22 and s['series']['datasets'][0]['showLine'] is True
    assert s['series']['datasets'][0]['color']=='#2563eb'
    await card.screenshot(path=f'{OUT}/R3_05_desktop_scene_a_shfe_only.png')

    # restore all via panel
    await pg.click('#sourceMsBtn'); await pg.wait_for_timeout(120)
    await pg.click('#msAll'); await pg.wait_for_timeout(350)
    s = await get_state(pg); results['06_all_restored']=s
    assert len(s['series']['datasets'])==2 and all(x['c'] for x in s['checkboxes'])
    await pg.click('#sourceMsBtn') # open panel for screenshot
    await pg.wait_for_timeout(150)
    await card.screenshot(path=f'{OUT}/R3_06_desktop_source_panel_all_checked.png')
    await pg.keyboard.press('Escape'); await pg.mouse.click(20, 20); await pg.wait_for_timeout(150)

    # Scene C: add manual test record via UI (clearly marked non-market)
    await pg.click('#tab-btn-manual'); await pg.wait_for_timeout(300)
    await pg.fill('#mDate', '2026-12-31')
    await pg.fill('#mSpec', '验收测试品种')
    await pg.select_option('#mCategory', '其他')
    await pg.fill('#mMarket', '本地测试')
    await pg.fill('#mSource', '人工补录测试（非真实行情）')
    await pg.fill('#mAvg', '19000')
    await pg.fill('#mUnit', '元/吨')
    await pg.fill('#mNote', 'R3 场景C能力验证：仅写入本浏览器，非真实行情，不提交仓库')
    await pg.click('#btnManualSave'); await pg.wait_for_timeout(500)
    man = await pg.evaluate('''() => { const o = JSON.parse(localStorage.getItem('al_manual_prices_v2')||'{}'); return Array.isArray(o) ? o : (o.records || []); }''')
    results['07_manual_local']=man
    assert len(man)==1 and man[0]['origin']=='manual'
    await pg.click('#tab-btn-dashboard'); await pg.wait_for_timeout(500)
    s = await get_state(pg); results['08_scene_c_three_sources']=s
    assert len(s['series']['datasets'])==3
    assert s['series']['sourceCount']==3 and s['series']['recordCount']==25 and s['series']['pointCount']==24
    assert all(x['c'] for x in s['checkboxes'])
    cols=[d['color'] for d in s['series']['datasets']]
    assert len(set(cols))==3, cols
    manual_ds=[d for d in s['series']['datasets'] if d['source'].startswith('人工补录测试')][0]
    assert manual_ds['points']==1 and manual_ds['showLine'] is False and manual_ds['market']=='本地测试' and manual_ds['category']=='其他'
    await card.screenshot(path=f'{OUT}/R3_07_desktop_scene_c_three_sources.png')

    # tooltip on 2026-12-31 index last (2 sources at same date: CCMN + manual)
    active = await hover_point(pg, 1, 0, last_only=True)
    results['09_scene_c_tooltip_last']=active
    await card.screenshot(path=f'{OUT}/R3_08_desktop_scene_c_tooltip_3sources.png')
    assert len(active)>=2, active

    # Scene D: uncheck CCMN, SHFE + manual remain with stable colors
    await pg.click('#sourceMsBtn'); await pg.wait_for_timeout(120)
    await pg.uncheck('#sourceMsList input[value="CCMN 长江现货 A00铝"]'); await pg.wait_for_timeout(350)
    await pg.mouse.click(20, 20); await pg.wait_for_timeout(150)
    s = await get_state(pg); results['10_scene_d_uncheck_ccmn']=s
    assert len(s['series']['datasets'])==2
    names=[d['source'] for d in s['series']['datasets']]
    assert any(n.startswith('SHFE') for n in names) and any(n.startswith('人工补录测试') for n in names)
    shfe=[d for d in s['series']['datasets'] if d['source'].startswith('SHFE')][0]
    assert shfe['color']=='#2563eb'
    await card.screenshot(path=f'{OUT}/R3_09_desktop_scene_d_uncheck_ccmn.png')

    # restore all
    await pg.click('#sourceMsBtn'); await pg.wait_for_timeout(120); await pg.click('#msAll'); await pg.wait_for_timeout(300); await pg.mouse.click(20,20); await pg.wait_for_timeout(100)

    # scope: spec -> 沪铝主力 => only SHFE; category -> 其他 => only manual; category -> 现货 => CCMN
    await pg.select_option('#trendScope', 'spec'); await pg.wait_for_timeout(350)
    s = await get_state(pg); results['11_scope_spec_default']=s
    assert s['scope']=='spec' and s['scopeValue']=='沪铝主力' and len(s['series']['datasets'])==1 and s['series']['datasets'][0]['source'].startswith('SHFE')
    assert not s['scopeValueWrapHidden'] and '沪铝主力' in s['scopeValueOptions'] and 'A00铝' in s['scopeValueOptions'] and '验收测试品种' in s['scopeValueOptions']
    await pg.select_option('#trendScope', 'category'); await pg.wait_for_timeout(350)
    s = await get_state(pg); results['12_scope_category_default']=s
    assert s['scope']=='category' and s['scopeValueOptions'] and s['scopeValueOptions'][0] in ['其他','期货','现货']  # sorted zh
    # choose 现货
    if '现货' in s['scopeValueOptions']:
      await pg.select_option('#trendScopeValue', '现货'); await pg.wait_for_timeout(350)
      s = await get_state(pg); results['12b_scope_category_spot']=s
      assert len(s['series']['datasets'])==1 and s['series']['datasets'][0]['source'].startswith('CCMN')
    # reset all
    await pg.select_option('#trendScope', 'all'); await pg.wait_for_timeout(350)
    s = await get_state(pg); results['13_reset_all']=s
    assert len(s['series']['datasets'])==3 and all(x['c'] for x in s['checkboxes'])

    results['desktop_errors']=errs
    await ctx.close()

    # Mobile context with local manual test record preloaded (same clearly marked test record)
    manual_rec = man[0]
    mctx = await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='zh-CN')
    await mctx.add_init_script("localStorage.setItem('al_manual_prices_v2', %s); localStorage.removeItem('al_auto_backup_v2');" % json.dumps(json.dumps({'version':2,'records':[manual_rec]}, ensure_ascii=False), ensure_ascii=False))
    mpg = await mctx.new_page()
    merrs=[]
    mpg.on('pageerror', lambda e: merrs.append('PAGEERROR '+str(e)))
    mpg.on('console', lambda m: merrs.append('CONSOLE '+m.type+' '+m.text) if m.type=='error' else None)
    await mpg.goto(BASE, wait_until='networkidle'); await mpg.wait_for_timeout(900)
    ms = await get_state(mpg); results['20_mobile_default_3sources']=ms
    assert len(ms['series']['datasets'])==3 and all(x['c'] for x in ms['checkboxes'])
    assert ms['overflowX'] is False
    await mpg.locator('.trend-card').scroll_into_view_if_needed(); await mpg.wait_for_timeout(200)
    await mpg.screenshot(path=f'{OUT}/R3_10_mobile_multi_source_3sources.png')
    await mpg.locator('.trend-card').screenshot(path=f'{OUT}/R3_10b_mobile_trend_card_3sources.png')
    # open source panel
    await mpg.tap('#sourceMsBtn'); await mpg.wait_for_timeout(200)
    await mpg.locator('.trend-card').screenshot(path=f'{OUT}/R3_11_mobile_source_panel_open.png')
    # independently uncheck SHFE, others remain
    await mpg.uncheck('#sourceMsList input[value="SHFE 沪铝期货"]'); await mpg.wait_for_timeout(400)
    ms2 = await get_state(mpg); results['21_mobile_uncheck_shfe']=ms2
    assert len(ms2['series']['datasets'])==2
    names=[d['source'] for d in ms2['series']['datasets']]
    assert any(n.startswith('CCMN') for n in names) and any(n.startswith('人工补录测试') for n in names)
    await mpg.locator('.trend-card').screenshot(path=f'{OUT}/R3_12_mobile_uncheck_shfe_2sources.png')
    # all history mobile
    await mpg.mouse.click(10,10); await mpg.tap('#rangeSeg button[data-range="all"]'); await mpg.wait_for_timeout(400)
    ms3 = await get_state(mpg); results['22_mobile_after_uncheck_allrange']=ms3
    # re-check all and verify 3 and labels start 12-01
    await mpg.tap('#sourceMsBtn'); await mpg.wait_for_timeout(150); await mpg.tap('#msAll'); await mpg.wait_for_timeout(400); await mpg.mouse.click(10,10); await mpg.wait_for_timeout(150)
    ms4 = await get_state(mpg); results['23_mobile_all_restored_allrange']=ms4
    assert len(ms4['series']['datasets'])==3 and ms4['series']['labels'][0]=='2026-12-01'
    assert ms4['overflowX'] is False
    await mpg.screenshot(path=f'{OUT}/R3_13_mobile_allrange_3sources.png')
    # touch tooltip test via dispatch touch? use tap on canvas center of last date
    cbox = await mpg.locator('#chartTrend').bounding_box()
    tx = await mpg.evaluate('''() => { const c=Chart.getChart('chartTrend'); const i=c.data.labels.length-1; return {x:c.scales.x.getPixelForValue(i), y:c.chartArea.top+(c.chartArea.bottom-c.chartArea.top)*0.45}; }''')
    await mpg.touchscreen.tap(cbox['x']+tx['x'], cbox['y']+tx['y']); await mpg.wait_for_timeout(350)
    active_m = await mpg.evaluate('''() => { const c=Chart.getChart('chartTrend'); return c.tooltip.getActiveElements().map(a=>({di:a.datasetIndex,idx:a.index})); }''')
    results['24_mobile_touch_tooltip']=active_m
    await mpg.locator('.trend-card').screenshot(path=f'{OUT}/R3_14_mobile_touch_tooltip.png')
    results['mobile_errors']=merrs
    await mctx.close()
    await b.close()
  with open('/tmp/r3_test_results.json','w') as f:
    json.dump(results,f,ensure_ascii=False,indent=2)
  print('PASS')
  for k in ['desktop_errors','mobile_errors','02_hover_ccmn_active','04_legend_click','09_scene_c_tooltip_last','24_mobile_touch_tooltip']:
    print(k, results.get(k))

asyncio.run(main())
