"""Stream Counts, Step 2 onward, in a real browser against scratchpad/count_mock_server.mjs.

  1. .env.local:  VITE_SUPABASE_URL=http://127.0.0.1:54399   VITE_SUPABASE_ANON_KEY=fake-anon-key     (never committed)
  2. npm run build
  3. py -3 -X utf8 scratchpad/count_sheet_ui_test.py [--data snapshot.json] [--shots folder] [--images folder]

Every request that is not to the mock server is refused and listed, so a build pointed at the real database fails here.
"""
import argparse, atexit, json, os, pathlib, re, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser(); ap.add_argument('--data'); ap.add_argument('--shots'); ap.add_argument('--images'); ap.add_argument('--only')
A = ap.parse_args()
BASE = 'http://127.0.0.1:54399'
PACK, E1 = 'Stream Room - TikTok Packheads', 'Stream Room - eBay LuckyVaultUS'
NODE = r'C:\Program Files\nodejs\node.exe'
assert BASE in ''.join(p.read_text('utf8') for p in pathlib.Path('dist/assets').glob('*.js')), 'dist is not built against the mock server'
srv = subprocess.Popen([NODE, 'scratchpad/count_mock_server.mjs', '54399'] + ([A.data] if A.data else []), stdout=subprocess.PIPE)
atexit.register(srv.kill)
srv.stdout.readline()

def ctl(path, body=None):
    r = urllib.request.Request(f'{BASE}/__ctl/{path}', data=None if body is None else json.dumps(body).encode(), headers={'content-type': 'application/json'})
    return json.loads(urllib.request.urlopen(r, timeout=20).read())
state = lambda: ctl('state')
plan = lambda latency=0, *rules: ctl('plan', {'latency': latency, 'rules': [dict({'times': 1}, **r) for r in rules]})

ok, bad = 0, []
def check(name, cond, detail=''):
    global ok
    if cond: ok += 1; print('  ok   ' + name)
    else: bad.append(name); print('  FAIL ' + name, str(detail)[:600])

class Session:
    """One phone or computer: its own browser storage."""
    def __init__(s, pw, w, h, touch=False, accept=True, locks=True):
        s.br = pw.chromium.launch(); s.accept = accept; s.dialogs = []; s.errors = []; s.blocked = []
        s.ctx = s.br.new_context(viewport={'width': w, 'height': h}, has_touch=touch, is_mobile=touch, device_scale_factor=1)
        s.ctx.add_init_script("localStorage.getItem('luckyvault_session')||localStorage.setItem('luckyvault_session','mock')")
        if not locks: s.ctx.add_init_script("Object.defineProperty(Navigator.prototype,'locks',{get:()=>undefined})")
        s.ctx.route('**/*', s.route); s.page()
    def route(s, r):
        u = r.request.url
        if u.startswith(BASE) or u.startswith(('data:', 'blob:')): return r.continue_()
        if 'fonts.g' in u: return r.fulfill(status=200, body='', content_type='text/css')
        if 'lv-slabs.luckyvault.us/kaitori/' in u:
            f = pathlib.Path(A.images or 'nope') / re.sub(r'\?.*', '', u.split('/kaitori/')[1])
            h = {'access-control-allow-origin': '*'}
            if f.is_file(): return r.fulfill(status=200, body=f.read_bytes(), headers=h, content_type='application/json' if f.suffix == '.json' else 'image/webp')
            return r.fulfill(status=200, body='{}', headers=h, content_type='application/json') if u.endswith('.json') else r.fulfill(status=404, headers=h)
        if r.request.resource_type == 'image' and A.shots: return r.continue_()      # screenshots with the real pictures
        s.blocked.append(u); r.abort()
    def page(s):
        s.p = s.ctx.new_page(); s.p.set_default_timeout(15000)
        s.p.on('pageerror', lambda e: s.errors.append('page: ' + str(e)))
        # products.image_url does not exist: useProductImages has always asked for it and lived with the 400.
        s.p.on('console', lambda m: s.errors.append(m.text) if m.type == 'error' and 'status of 400' not in m.text else None)
        s.p.on('dialog', lambda d: (s.dialogs.append(d.message), d.accept() if s.accept else d.dismiss()))
    def start(s, room, counter=1, goto=True, press=True):
        p = s.p
        if goto: p.goto(BASE + '/stream-counts')
        p.wait_for_selector('select[name=location_id] option:nth-child(2)', state='attached')
        p.select_option('select[name=location_id]', label=room)
        for name, i in (('streamer_id', 1), ('counted_by_id', counter)):
            if i == 1 or name == 'counted_by_id': 
                vals = p.eval_on_selector_all(f'select[name={name}] option', 'o=>o.map(x=>x.value)')
                vals = [v for v in vals if v and not v.startswith('__') and v != 'other']
                p.select_option(f'select[name={name}]', vals[i if i < len(vals) else 0])
        if not press: return
        p.get_by_role('button', name='Start Count').click()
        p.wait_for_selector('[data-sheet]')
    def shot(s, name):
        if A.shots:
            s.p.wait_for_timeout(500); s.p.screenshot(path=os.path.join(A.shots, name + '.png'))
    def close(s, allow=()):
        left = [e for e in s.errors if not any(a in e for a in allow)]
        s.br.close(); return left

def room_id(name): return next(l['id'] for l in state()['db']['locations'] if l['name'] == name)
def book(name):
    i = room_id(name); return {r['product_id']: r['quantity'] for r in state()['db']['inventory'] if r['location_id'] == i}
def order(s): return s.p.eval_on_selector_all('[data-row]', 'e=>e.map(x=>x.dataset.row)')
def fill_desk(s, wants):
    """Type every number from the first box, Enter after each one, like a person would."""
    ids = order(s)
    s.p.locator(f'[data-count="{ids[0]}"]').focus()
    for i in ids:
        assert s.p.evaluate('document.activeElement.dataset.count') == i, 'Enter did not go to the next row'
        s.p.keyboard.type(str(wants(i))); s.p.keyboard.press('Enter')
    return ids
go = lambda s: s.p.locator('[data-go]')
def done(s): s.p.get_by_role('heading', name='Count Submitted').wait_for()
def posts(table): return [e for e in state()['log'] if e['method'] == 'POST' and e['table'] == table]
def counts(): 
    seen = {c['id'] for c in START['stream_counts']}
    return [c for c in state()['db']['stream_counts'] if c['id'] not in seen]
def applied(name, before, wants):
    now = book(name); return {k: (before[k], now[k], wants(k)) for k in before if now[k] != min(before[k], wants(k)) and k in SHEET}
START = state()['db']; SHEET = set()
NET = ('Failed to fetch', 'net::ERR', 'ERR_CONNECTION', 'ERR_EMPTY', 'status of 409', 'status of 500', '[stream-count] unfinished', '[stream-count] not saved', 'Undo failed')

def less(b, n=1):
    """Everything on the sheet with stock sold n; nothing extra, nothing that asks for a recount."""
    return lambda i: max(0, b.get(i, 0) - n) if b.get(i, 0) - n > 0 or b.get(i, 0) < 10 else 1

with sync_playwright() as pw:
    def section(name): 
        if A.only and A.only not in name: return False
        print(name); ctl('reset', {}); return True

    for (w, h) in ((390, 780), (360, 600)):
        if section(f'phone {w}x{h}: Packheads from start to report'):
            s = Session(pw, w, h, touch=True); p = s.p; b = book(PACK); s.start(PACK)
            p.wait_for_selector('[data-card]'); n = int(p.locator('[data-progress]').inner_text().split('/')[1])
            tag = f'{w}x{h}'
            fits = lambda: p.evaluate("""()=>{const v=[innerWidth,innerHeight];return [...document.querySelectorAll('[data-sheet=phone] button,[data-value],[data-unit]')]
                .every(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=v[0]+.5&&r.top>=0&&r.bottom<=v[1]+.5})}""")
            seen, units, too_big, skipped, over, zeroed = [], set(), [], None, None, None
            key = lambda k: p.locator(f'[data-key="{k}"]').tap()
            typed = {}
            for i in range(n):
                cid = p.locator('[data-card]').get_attribute('data-card'); seen.append(cid); q = b.get(cid, 0)
                u = p.locator('[data-card] [data-unit]').get_attribute('data-unit'); units.add(u)
                if not fits(): too_big.append((i, u))
                if u == 'CASE' or i == 0: s.shot(f'phone_card_{u.lower()}_{tag}')
                if i == 1:
                    check('Next is off while the card is blank', p.locator('[data-next]').is_disabled())
                    skipped = cid; p.get_by_role('button', name='Skip / Unsure').tap()
                elif over is None and 0 < q < 90 and i > 2: over = cid; typed[cid] = q + 3
                elif zeroed is None and q >= 10 and i > 2: zeroed = cid; typed[cid] = 0
                else: typed[cid] = max(0, q - 1) if q - 1 > 0 or q < 10 else 1
                if cid in typed:
                    if typed[cid] == 0: p.wait_for_timeout(330); key('none')          # a person needs that long to see the next one
                    else:
                        for c in str(typed[cid]): key(c)
                        if i == 2:
                            key('del'); key(str(typed[cid])[-1])
                        p.locator('[data-next]').tap()
                if i < n - 1: p.wait_for_function('c=>document.querySelector("[data-card]")?.dataset.card!==c', arg=cid)
                if i == 3:
                    p.get_by_role('button', name='← Back').tap(); back = p.locator('[data-card]').get_attribute('data-card')
                    check('Back shows the card before with its number', back == cid and p.locator('[data-value]').inner_text() == str(typed[cid]))
                    p.locator('[data-next]').tap()
                    p.wait_for_function('c=>document.querySelector("[data-card]")?.dataset.card!==c', arg=cid)
            check('every card once, each with a unit word', len(set(seen)) == n and units <= {'BOX', 'PACK', 'CASE', 'TIN', 'SET'}, units)
            check('nothing is cut off on any card', not too_big, too_big)
            go(s).wait_for(); SHEET = set(seen)
            shown = dict(p.eval_on_selector_all('input[data-count]', 'e=>e.map(x=>[x.dataset.count,x.value])'))
            check('the list shows what was tapped', shown == {k: str(typed.get(k, '')) for k in seen}, {k: (typed.get(k), shown[k], b.get(k)) for k in seen if shown[k] != str(typed.get(k, ''))})
            check('skipped row is first on the check screen', p.locator('[data-section]').first.get_attribute('data-section') == 'skipped' and order(s)[0] == skipped)
            check('one blank is named on the button', go(s).inner_text() == '1 still blank')
            s.shot(f'phone_review_{tag}')
            go(s).tap(); check('it opens that product', p.locator('[data-card]').get_attribute('data-card') == skipped)
            q = b.get(skipped, 0); typed[skipped] = max(0, q - 1) if q - 1 > 0 or q < 10 else 1
            for c in str(typed[skipped]): key(c)
            p.locator('[data-next]').tap(); go(s).wait_for(); go(s).tap()
            p.locator('[data-section=again]').wait_for()
            again = p.eval_on_selector_all('[data-section=again] [data-row]', 'e=>e.map(x=>x.dataset.row)')
            check('count again: the one over and the zero, nothing else', set(again) == {over, zeroed}, (again, over, zeroed))
            check('their boxes are empty again', p.eval_on_selector_all('[data-section=again] input', 'e=>e.every(x=>x.value==="")'))
            check('nothing is written before the recount', not counts())
            words = p.locator('[data-section=again]').inner_text()
            check('no reason and no number is shown', not re.search(r'expected|book|system|extra|over|more|less|\+\d', words, re.I), words)
            s.shot(f'phone_count_again_{tag}')
            check('button says so', go(s).inner_text() == 'Count again (2)')
            go(s).tap(); s.shot(f'phone_count_again_card_{tag}')
            for cid in again:
                cid = p.locator('[data-card]').get_attribute('data-card')
                typed[cid] = b[cid] + 2 if cid == over else 4
                for c in str(typed[cid]): key(c)
                p.locator('[data-next]').tap(); p.wait_for_timeout(60)
            go(s).wait_for(); check('ready', go(s).inner_text() == 'Submit count')
            check('no heading asks for numbers that are already there', not re.search('still need|just enter', p.locator('[data-scroll]').inner_text()))
            check('they stay marked until submit', p.locator('[data-section=again] [data-row]').count() == 2)
            go(s).tap(); done(s)
            c = counts(); check('one count, not asked twice', len(c) == 1, c)
            it = {i['product_id']: i for i in state()['db']['stream_count_items'] if i['stream_count_id'] == c[0]['id']}
            check('the recount is what is saved', it[over]['actual_qty'] == typed[over] and it[zeroed]['actual_qty'] == 4 and it[over]['difference'] == 2)
            now = book(PACK)
            check('stock: only down, only by what was sold', all(now[k] == (min(b[k], typed[k]) if k in typed else b[k]) for k in b), {k: (b[k], now[k], typed.get(k)) for k in b if k in typed and now[k] != min(b[k], typed[k])})
            check('Lark once, auto-reconcile once', len(posts('/api/lark-notify')) == 1 and len(posts('/api/auto-reconcile')) == 1)
            check('reconcile gets this count', posts('/api/auto-reconcile')[0]['body']['count_id'] == c[0]['id'])
            check('no draft and no open job left', p.evaluate("Object.keys(localStorage).filter(k=>k.startsWith('lv_count')).length") == 0)
            left = s.close(); check('no errors, nothing sent elsewhere', not left and not s.blocked, (left, s.blocked))

    if section('phone: refresh, another counter, start over, swipe'):
        s = Session(pw, 390, 780, touch=True); p = s.p; s.start(E1)
        check('eBay1 uses the same screen', p.locator('[data-card]').count() == 1)
        for k in '12': p.locator(f'[data-key="{k}"]').tap()
        p.locator('[data-next]').tap(); p.locator('[data-key="none"]').tap(); p.locator('[data-key="none"]').tap()    # a double tap
        p.wait_for_timeout(500); check('a double tap on None left answers one product', p.locator('[data-progress]').inner_text().startswith('3 /'))
        at = p.locator('[data-card]').get_attribute('data-card'); p.reload(); s.start(E1, goto=False)
        check('after a refresh: same card, message shown', p.locator('[data-card]').get_attribute('data-card') == at and p.get_by_text('Picked up where you left off').is_visible())
        p.get_by_role('button', name='Full list').tap()
        check('numbers are back', p.eval_on_selector_all('input[data-count]', 'e=>e.map(x=>x.value).filter(Boolean)') == ['12', '0'])
        p.locator('[data-row]').nth(0).locator('span').nth(1).tap(); p.locator('[data-card]').wait_for()
        def swipe(dx): p.evaluate("""dx=>{const c=document.querySelector('[data-card]');const o=(t,x)=>c.dispatchEvent(new PointerEvent(t,{bubbles:true,clientX:x,clientY:200}));o('pointerdown',200);o('pointerup',200+dx)}""", dx); p.wait_for_timeout(80)
        swipe(-120); check('swipe left on the last card of a walk goes to the list', go(s).count() == 1)
        p.get_by_role('button', name='Leave the count').tap(); p.get_by_text('Start New Count').wait_for()
        s.start(E1, counter=2, goto=False); check('another person starts with an empty sheet', p.get_by_text('Picked up where you left off').count() == 0)
        p.reload(); s.start(E1, goto=False); check('the first person still has theirs', p.get_by_text('Picked up where you left off').is_visible())
        p.get_by_role('button', name='Start over').first.tap(); p.wait_for_timeout(100)
        p.get_by_role('button', name='Full list').tap()
        check('start over clears it', not any(p.eval_on_selector_all('input[data-count]', 'e=>e.map(x=>x.value)')))
        go(s).tap(); check('all blank: refused by name', p.get_by_text('Every box is blank').is_visible() and not counts())
        p.wait_for_timeout(400); check('the message is at the top, not over the button', p.evaluate("()=>{const t=document.querySelector('.toast').getBoundingClientRect(),g=document.querySelector('[data-go],[data-next]').getBoundingClientRect();return t.top<40&&t.bottom<g.top&&t.left>=0&&t.right<=innerWidth}"))
        left = s.close(); check('no errors', not left and not s.blocked, (left, s.blocked))

    if section('phone: fast and overlapping taps'):
        s = Session(pw, 390, 780, touch=True); p = s.p; s.start(PACK)
        val = lambda: p.locator('[data-value]').inner_text(); at = lambda: p.locator('[data-card]').get_attribute('data-card')
        # Two thumbs: the second key goes down before the first comes up, and each still sends its click afterwards.
        p.evaluate("""async()=>{const k=x=>document.querySelector(`[data-key="${x}"]`);const o=async(x,t)=>{k(x).dispatchEvent(new (t==='click'?MouseEvent:PointerEvent)(t,{bubbles:true,cancelable:true}));await 0;await new Promise(r=>setTimeout(r))}
            await o('1','pointerdown');await o('2','pointerdown');await o('1','pointerup');await o('1','click');await o('2','pointerup');await o('2','click')}"""); p.wait_for_timeout(60)
        check('overlapping thumbs: each key counts once', val() == '12', val())
        p.evaluate("""()=>{const k=document.querySelector('[data-key="3"]');k.click()}"""); check('a click without a finger still counts', val() == '123', val())
        first = at(); p.locator('[data-next]').tap(); second = at()
        p.evaluate("""()=>new Promise(r=>{const o=x=>document.querySelector(`[data-key="${x}"]`).dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true}));o('none');setTimeout(()=>{o('7');r()},30)})"""); p.wait_for_timeout(300)
        third = at(); check('a digit right after None left lands on the next card', third not in (first, second) and val() == '7', val())
        p.get_by_role('button', name='Full list').tap(); got = dict(p.eval_on_selector_all('input[data-count]', 'e=>e.map(x=>[x.dataset.count,x.value])'))
        check('the 0 before it is untouched', (got[first], got[second], got[third]) == ('123', '0', '7'), (got[first], got[second], got[third]))
        last = order(s)[-1]; p.locator(f'[data-row="{last}"] span').nth(1).tap(); p.locator('[data-card]').wait_for()
        p.evaluate("""()=>{const o=x=>document.querySelector(`[data-key="${x}"]`).dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true}));o('none');o('5')}"""); go(s).wait_for()
        check('also on the last card', p.locator(f'[data-count="{last}"]').input_value() == '0'); left = s.close(); check('no errors', not left and not s.blocked, (left, s.blocked))

    if section('computer 1440x900: eBay1, search, off-list items, notes'):
        s = Session(pw, 1440, 900); p = s.p; b = book(E1); s.start(E1); ids = order(s); SHEET = set(ids); n = len(ids)
        check('starts in the first box', p.evaluate('document.activeElement.dataset.count') == ids[0])
        check('no book number anywhere in the page', not re.search(r'expected|\bbook\b', p.locator('[data-sheet]').inner_text(), re.I))
        P = {x['id']: x for x in START['products']}
        box = p.get_by_label('Search or scan'); coded = next((i for i in ids if P[i].get('barcode')), None)
        third = P[ids[3]]['name']; box.fill(third); box.press('Enter')
        check('search: Enter goes to the match, picture follows', p.evaluate('document.activeElement.dataset.count') == ids[3] and third.split(' Booster')[0][:12] in p.locator('[data-side]').inner_text())
        p.keyboard.press('Escape'); check('Esc clears it', len(order(s)) == n and box.input_value() == '')
        if coded:
            p.locator(f'[data-count="{ids[0]}"]').focus(); p.keyboard.type(P[coded]['barcode'], delay=2); p.keyboard.press('Enter')
            check('a barcode scanned into a count box searches instead', order(s) == [coded] and p.evaluate('document.activeElement.dataset.count') == coded and p.locator(f'[data-count="{coded}"]').input_value() == '')
            p.keyboard.type('3'); p.keyboard.press('Enter'); check('Enter on the last match returns to the search box', p.evaluate("document.activeElement.getAttribute('aria-label')") == 'Search or scan')
            p.keyboard.press('Escape')
        box.fill('pack'); m = order(s); box.press('Enter'); p.keyboard.press('ArrowDown'); down = p.evaluate('document.activeElement.dataset.count'); p.keyboard.press('ArrowUp')
        check('up and down stay inside the search', [p.evaluate('document.activeElement.dataset.count'), down] == m[:2] and 2 <= len(m) < n)
        box.fill('zzzz'); check('no match offers the off-list dialog', p.get_by_text('Nothing on this list matches').is_visible()); box.press('Escape')
        calls = lambda: [e for e in state()['log'] if e['table'] == 'products' and 'barcode' in e['q']]
        check('the catalog is not loaded before it is needed', not calls())
        p.get_by_role('button', name='Item not on the list').click(); dlg = p.get_by_role('dialog')
        last = sorted((x for x in START['products'] if x['active'] and x['id'] not in SHEET), key=lambda x: x['id'])[-1]
        dlg.get_by_label('Search products').fill(last['name']); dlg.get_by_role('button', name=re.compile(re.escape(last['name'][:20]))).first.click()
        dlg.get_by_label('Quantity').fill('9'); s.shot('computer_add_item'); dlg.get_by_role('button', name='Add', exact=True).click()
        check('catalog past the first 1,000 is found', p.locator('[data-extra]').count() == 1 and len(calls()) == 2, len(calls()))
        p.get_by_role('button', name='Item not on the list').click()
        dlg.get_by_label('Search products').fill(P[ids[0]]['name']); check('something already on the list says so', dlg.get_by_text('on your list').first.is_visible())
        dlg.get_by_label('Search products').fill('odd  promo thing'); dlg.get_by_label('Quantity').fill('2'); dlg.get_by_label('Quantity').press('Enter')
        note = p.get_by_label('Notes (optional)'); note.fill('box is wet')
        fill_desk(s, less(b)); p.wait_for_timeout(100)
        check('after the last row the button has the focus', p.evaluate("'go' in document.activeElement.dataset"))
        p.locator(f'[data-count="{ids[2]}"]').fill(''); go(s).click(); p.wait_for_timeout(100)
        check('a blank: the button jumps to it', p.evaluate('document.activeElement.dataset.count') == ids[2] and not counts()); p.keyboard.type(str(less(b)(ids[2])))
        clear = lambda: p.evaluate("()=>{const e=document.activeElement,r=e.getBoundingClientRect();return e.dataset.count&&[r.top+2,r.bottom-2].every(y=>document.elementFromPoint(r.left+r.width/2,y)===e)}")
        walk = []
        p.locator(f'[data-count="{ids[-1]}"]').focus()
        for i in range(n - 1): p.keyboard.press('ArrowUp'); walk.append(clear())
        for i in range(n - 1): p.keyboard.press('ArrowDown'); walk.append(clear())
        check('walking with Up and Down: the row is never under the search box or the bottom bar', all(walk), [i for i, x in enumerate(walk) if not x])
        p.locator(f'[data-count="{ids[-1]}"]').focus(); [p.keyboard.press('ArrowUp') for _ in range(n - 2)]; p.wait_for_timeout(200); s.shot('computer_table')
        t = time.time(); go(s).click(); done(s); c = counts()
        want = f"NOT ON LIST: 9 x {last['name'] if last['name'].startswith('[') else '['+last['language']+'] '+last['name']} ({last['id'][:8]})\nNOT ON LIST: 2 x odd promo thing (no SKU)\nbox is wet"
        check('notes: fixed lines, then the free text', len(c) == 1 and c[0]['notes'].endswith(re.sub(r' +', ' ', want)), c and c[0]['notes'])
        check('Lark gets the same note', posts('/api/lark-notify')[0]['body']['note'].endswith('box is wet'))
        check('stock is right', not applied(E1, b, less(b)), applied(E1, b, less(b)))
        check('no reconcile for eBay', not posts('/api/auto-reconcile'))
        p.get_by_role('button', name='Undo').click(); p.get_by_text('Undone').wait_for()
        check('undo: stock exactly as before, count removed', book(E1) == b and counts()[0]['deleted'] is True)
        check('undo message sent once', [e['body']['type'] for e in posts('/api/lark-notify')] == ['stream_count', 'stream_count_undone'])
        left = s.close(); check('no errors, nothing sent elsewhere', not left and not s.blocked, (left, s.blocked))

    if section('notes: full is said, never cut'):
        s = Session(pw, 1440, 900); p = s.p; s.start(PACK); note = p.get_by_label('Notes (optional)')
        cap = int(note.get_attribute('maxlength')); note.fill('x' * cap); check('full is said', p.get_by_text('The notes are full').is_visible() and cap <= 1000)
        p.get_by_role('button', name='Item not on the list').click(); d = p.get_by_role('dialog'); d.get_by_label('Search products').fill('thing'); d.get_by_label('Quantity').fill('1')
        d.get_by_role('button', name='Add', exact=True).click(); check('an item that does not fit is refused, not cut', d.get_by_text('The notes are full').is_visible() and p.locator('[data-extra]').count() == 0)
        d.get_by_role('button', name='Cancel').click(); b = book(PACK); fill_desk(s, less(b, 0)); go(s).click(); p.wait_for_timeout(300)
        if p.locator('[data-section=again]').count():
            for i in p.eval_on_selector_all('[data-section=again] [data-row]', 'e=>e.map(x=>x.dataset.row)'): p.locator(f'[data-count="{i}"]').fill('1')
            go(s).click()
        done(s); check('every character arrived', counts()[0]['notes'].endswith('x' * cap) and len(counts()[0]['notes']) <= 1000)
        s.close()

    def submit_with(rules, latency=0, room=PACK, accept=True):
        s = Session(pw, 1440, 900, accept=accept); b = book(room); s.start(room); ids = order(s); SHEET.clear(); SHEET.update(ids)
        fill_desk(s, less(b)); plan(latency, *rules); return s, b
    INV = {'method': 'PATCH', 'table': 'inventory', 'where': 'quantity=eq'}

    if section('stock updates fail halfway, then Finish now'):
        s, b = submit_with([dict(INV, mode='error', after=4, times=99)]); go(s).click(); s.p.locator('[data-unfinished]').wait_for()
        half = sum(book(PACK)[k] != b[k] for k in b); check('some are in, the page says it is saved', 0 < half < sum(v > 1 for v in b.values()) and 'still to do' in s.p.locator('[data-unfinished]').inner_text(), half)
        check('no message is sent yet', not posts('/api/lark-notify') and not posts('/api/auto-reconcile'))
        s.p.select_option('select[name=location_id]', label=PACK); s.p.get_by_role('button', name='Start Count').click()
        s.p.wait_for_timeout(200); check('the room cannot be counted again before that', s.p.locator('[data-sheet]').count() == 0)
        plan(); s.p.reload(); s.p.locator('[data-unfinished]').wait_for(); s.shot('unfinished_after_refresh')
        s.p.get_by_role('button', name='Finish now').click(); done(s)
        check('after a refresh: every row deducted exactly once', not applied(PACK, b, less(b)), applied(PACK, b, less(b)))
        check('one count, items once, messages once', len(counts()) == 1 and len(posts('stream_count_items')) == 1 and len(posts('/api/lark-notify')) == 1 and len(posts('/api/auto-reconcile')) == 1)
        s.p.reload(); s.p.get_by_text('Start New Count').wait_for(); check('nothing left to finish', s.p.locator('[data-unfinished]').count() == 0)
        s.close()

    if section('answers lost on writes that landed'):
        s, b = submit_with([dict(INV, mode='lost', times=6)]); go(s).click(); done(s)
        check('settled by itself, exactly once', not applied(PACK, b, less(b)), applied(PACK, b, less(b)))
        check('Undo after that gives back exactly the same', (s.p.get_by_role('button', name='Undo').click(), s.p.get_by_text('Undone').wait_for(), book(PACK) == b)[2])
        s.close()

    if section('answers lost, page closed in the middle, finished later'):
        s, b = submit_with([dict(INV, mode='lost', times=99)], latency=60); go(s).click(); s.p.wait_for_timeout(450); s.p.close(); time.sleep(.5); plan()
        s.page(); s.p.goto(BASE + '/stream-counts'); s.p.locator('[data-unfinished]').wait_for(); s.p.get_by_role('button', name='Finish now').click(); done(s)
        check('exactly once', not applied(PACK, b, less(b)) and len(counts()) == 1, applied(PACK, b, less(b))); s.close()

    if section('the count itself: lost and failed answers'):
        s, b = submit_with([{'method': 'POST', 'table': 'stream_counts', 'mode': 'lost'}]); go(s).click(); done(s)
        check('answer lost on the header: one count', len(counts()) == 1 and not applied(PACK, b, less(b))); s.close(); ctl('reset', {})
        s, b = submit_with([{'method': 'POST', 'table': 'stream_count_items', 'mode': 'error'}]); go(s).click(); s.p.get_by_text('Not saved').wait_for()
        check('items refused: count taken back, stock untouched, numbers still there', counts()[0]['deleted'] and book(PACK) == b and all(s.p.eval_on_selector_all('input[data-count]', 'e=>e.map(x=>x.value)')))
        go(s).click(); done(s); c = counts(); check('submit again: a new count, exactly once', [x['deleted'] for x in c] == [True, False] and not applied(PACK, b, less(b)))
        s.close(); ctl('reset', {})
        s, b = submit_with([{'method': 'POST', 'table': 'stream_count_items', 'mode': 'lost'}]); go(s).click(); done(s)
        ids = [i for i in state()['db']['stream_count_items'] if i['stream_count_id'] == counts()[0]['id']]
        check('answer lost on the items: items once', len(ids) == len(SHEET) and not applied(PACK, b, less(b)), [len(ids), len(SHEET), [(e.get('status'), e.get('mode')) for e in posts('stream_count_items')], applied(PACK, b, less(b))]); s.close()

    if section('somebody else changes a row at the same moment'):
        ids = {r['product_id']: r['id'] for r in START['inventory'] if r['location_id'] == room_id(PACK)}
        s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); SHEET = set(order(s)); fill_desk(s, less(b))
        victim = next(k for k in order(s) if b.get(k, 0) > 12)
        def swap(route):
            r = route.fetch(); ctl('patch', {'table': 'inventory', 'id': ids[victim], 'set': {'quantity': b[victim] - 5, 'last_updated': '2026-01-01T00:00:00+00:00'}}); route.fulfill(response=r)
        s.p.route(re.compile(r'/rest/v1/inventory\?select=id(%2C|,)product_id(%2C|,)quantity(%2C|,)last_updated&'), swap, times=1)
        go(s).click(); done(s); now = book(PACK)
        check('that row is left alone', now[victim] == b[victim] - 5); SHEET.discard(victim); check('the others are done', not applied(PACK, b, less(b)))
        text = s.p.locator('[data-stuck]').inner_text(); check('shown for a manager, with both numbers', 'changed by somebody else' in text and f'{b[victim]} before this count, {b[victim] - 5} now' in text, text); s.shot('not_deducted')
        check('and written in the notes', re.search(r'CHECK STOCK: 1 x .+ \(' + victim[:8] + r'\)', counts()[0]['notes'] or ''), counts()[0]['notes']); s.close()

    if section('the room does not load'):
        s = Session(pw, 1440, 900); p = s.p; p.goto(BASE + '/stream-counts'); p.wait_for_selector('select[name=location_id] option:nth-child(2)', state='attached')
        p.select_option('select[name=location_id]', label=PACK); p.select_option('select[name=streamer_id]', 'other'); p.get_by_placeholder('Enter new streamer name...').fill('Brand New Host')
        vals = [v for v in p.eval_on_selector_all('select[name=counted_by_id] option', 'o=>o.map(x=>x.value)') if v and not v.startswith('__') and v != 'other']; p.select_option('select[name=counted_by_id]', vals[0])
        plan(0, {'method': 'GET', 'table': 'inventory', 'mode': 'error', 'times': 99}); p.get_by_role('button', name='Start Count').click(); p.wait_for_timeout(1500)
        check('stays on the first step and says so', p.locator('[data-sheet]').count() == 0 and p.get_by_text(re.compile('Failed to load|could not', re.I)).first.is_visible())
        plan(); p.get_by_role('button', name='Start Count').click(); p.locator('[data-sheet]').wait_for()
        new = [u for u in state()['db']['users'] if u['name'] == 'Brand New Host']; check('Start again works; the new streamer is created once', len(new) == 1, new)
        s.close()

    if section('another count was filed while this sheet was open'):
        s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); one = s.p; SHEET = set(order(s))
        s.page(); two = s.p; s.start(PACK, counter=2)                       # somebody else, opened empty before the first one is submitted
        s.p = one; fill_desk(s, less(b)); go(s).click(); done(s); mid = book(PACK)
        s.p = two; ids = fill_desk(s, less(b)); go(s).click(); two.get_by_text('moved or counted by somebody else').wait_for()
        check('nothing is written, the page says why', len(counts()) == 1 and book(PACK) == mid)
        moved = {k for k in ids if mid.get(k, 0) != b.get(k, 0)}; box = dict(two.eval_on_selector_all('input[data-count]', 'e=>e.map(x=>[x.dataset.count,x.value])'))
        check('only the rows whose stock changed are empty again, first on the list', {k for k in box if box[k] == ''} == moved and set(order(s)[:len(moved)]) == moved, box)
        for k in order(s)[:len(moved)]: two.locator(f'[data-count="{k}"]').fill(str(mid.get(k, 0)))
        go(s).click(); done(s); check('counted again: nothing is deducted twice', book(PACK) == mid and len(counts()) == 2); s.close()

    if section('the same person in two tabs, both opened empty'):
        s = Session(pw, 390, 780, touch=True); b = book(PACK); s.start(PACK); one = s.p; s.page(); two = s.p; s.start(PACK); vals = lambda p: p.eval_on_selector_all('input[data-count]', 'e=>e.map(x=>x.value).filter(Boolean)')
        for k in '84': one.locator(f'[data-key="{k}"]').tap(); one.locator('[data-next]').tap()
        one.wait_for_timeout(100); two.get_by_role('button', name='Full list').tap(); two.wait_for_timeout(200)
        full = lambda p: p.get_by_role('button', name='Full list').count() and p.get_by_role('button', name='Full list').tap()
        said = two.get_by_text('changed in another tab').is_visible(); full(two)
        check('the untouched tab shows what the other one has, and says why', vals(two) == ['8', '4'] and said, (vals(two), said))
        one.reload(); s.p = one; s.start(PACK, goto=False); full(one); check('nothing was erased', vals(one) == ['8', '4'], vals(one))
        s.close(); ctl('reset', {}); s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); one = s.p; s.page(); two = s.p; s.start(PACK)
        s.p = one; SHEET = set(fill_desk(s, lambda i: b.get(i, 0))); go(s).click(); done(s)                       # everything as in the book: no stock changes
        s.p = two; two.locator(f'[data-count="{order(s)[0]}"]').focus(); two.keyboard.type('5'); two.get_by_text('already submitted from another tab').wait_for()
        check('the second tab stops at its first digit: that count is filed', two.locator('[data-sheet]').count() == 0 and len(counts()) == 1 and book(PACK) == b, len(counts()))
        s.start(PACK, goto=False); check('Start Count there begins a new, empty one', not any(vals(two))); mid = book(PACK)
        fill_desk(s, less(b)); go(s).click(); done(s); check('which is its own count', len(counts()) == 2 and not applied(PACK, mid, less(b)), applied(PACK, mid, less(b)))
        s.close(); ctl('reset', {}); s = Session(pw, 1440, 900); s.start(PACK); one = s.p; ids = order(s); s.page(); two = s.p; s.start(PACK); s.p = one
        one.locator(f'[data-count="{ids[0]}"]').focus(); one.keyboard.type('7'); one.wait_for_timeout(150); s.p = two; two.locator(f'[data-count="{ids[1]}"]').focus(); two.keyboard.type('3'); two.get_by_text('changed in another tab').wait_for()
        two.get_by_role('button', name='Start over').first.click(); two.wait_for_timeout(200); s.p = one; one.locator(f'[data-count="{ids[2]}"]').focus(); one.get_by_text('changed in another tab').wait_for()
        check('started over in one tab: the old numbers do not come back from the other one', not any(vals(one)), vals(one)); one.reload(); s.start(PACK, goto=False); check('nor after a refresh', not any(vals(one)), vals(one)); s.close()
        # Corrected in the second tab while the first one is submitting.
        ctl('reset', {}); s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); one = s.p; SHEET = set(fill_desk(s, less(b))); s.page(); two = s.p; s.start(PACK); ids = order(s); had = vals(two)
        plan(700); s.p = one; go(s).click(); one.wait_for_timeout(300); two.locator(f'[data-count="{ids[0]}"]').focus(); two.keyboard.type('9'); two.get_by_text('What you just typed is not in it').wait_for()
        check('a correction while the other tab submits is refused out loud', two.locator('[data-sheet]').count() == 0 and len(had) == len(ids)); done(s); plan()
        check('the count is filed as it was submitted, once', len(counts()) == 1 and not applied(PACK, b, less(b))); s.close()
        # The item rows fail, the count is taken back, and the first tab tries again with a new id.
        for what in ('only the cursor moves', 'a correction'):
            ctl('reset', {}); s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); one = s.p; SHEET = set(fill_desk(s, less(b))); s.page(); two = s.p; s.start(PACK); ids = order(s)
            plan(0, {'method': 'POST', 'table': 'stream_count_items', 'mode': 'error', 'times': 1}); s.p = one; go(s).click(); one.get_by_text('Not saved').wait_for(); taken = [c for c in counts() if c['deleted']]
            plan(700); go(s).click(); one.wait_for_timeout(300); two.locator(f'[data-count="{ids[1]}"]').focus()
            if what != 'only the cursor moves': two.keyboard.type('9')
            two.get_by_text('What you just typed is not in it').wait_for(); done(s); plan(); left = [c for c in counts() if not c['deleted']]
            check(f'second try, {what} in the other tab: it closes, and there is one count', len(taken) == 1 and len(left) == 1 and two.locator('[data-sheet]').count() == 0 and not applied(PACK, b, less(b)), (len(taken), len(left))); s.close()
        # And when the other tab only looks after the first try has failed.
        ctl('reset', {}); s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); one = s.p; SHEET = set(fill_desk(s, less(b))); s.page(); two = s.p; s.start(PACK); ids = order(s)
        plan(0, {'method': 'POST', 'table': 'stream_count_items', 'mode': 'error', 'times': 1}); s.p = one; go(s).click(); one.get_by_text('Not saved').wait_for(); plan()
        s.p = two; two.locator(f'[data-count="{ids[1]}"]').focus(); two.get_by_text('changed in another tab').wait_for(); two.wait_for_timeout(100); go(s).click(); done(s)
        s.p = one; one.locator(f'[data-count="{ids[2]}"]').focus(); one.get_by_text('already submitted from another tab').wait_for()
        check('the other tab goes on with the same count, the first one stops', len([c for c in counts() if not c['deleted']]) == 1 and not applied(PACK, b, less(b))); s.close()
        # Corrected in the second tab while the first one is asking about the stale room.
        ctl('reset', {}); [ctl('patch', {'table': 'stream_counts', 'id': c['id'], 'set': {'count_time': '2026-01-01T00:00:00+00:00'}}) for c in START['stream_counts'] if c['location_id'] == room_id(PACK)]
        s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); one = s.p; fill_desk(s, less(b)); s.page(); two = s.p; s.start(PACK); ids = order(s)
        key = two.evaluate("Object.keys(localStorage).find(k=>k.startsWith('lv_count_draft'))")
        one.evaluate("([k,id])=>{window.confirm=()=>{const d=JSON.parse(localStorage.getItem(k));d.counts[id]='0';d.rev='elsewhere';localStorage.setItem(k,JSON.stringify(d));return true}}", [key, ids[0]])
        s.p = one; go(s).click(); one.get_by_text('changed in another tab').wait_for(); check('corrected while the question is open: nothing is sent, the correction is shown', not counts() and one.locator(f'[data-count="{ids[0]}"]').input_value() == '0', (len(counts()), one.locator(f'[data-count="{ids[0]}"]').input_value(), s.errors)); s.close()
        # Closed right after a digit.
        ctl('reset', {}); s = Session(pw, 1440, 900); s.start(PACK); p = s.p; k = order(s)[0]
        kept = p.evaluate("id=>{const e=document.querySelector(`[data-count='${id}']`);const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(e,'9');e.dispatchEvent(new InputEvent('input',{bubbles:true,data:'9',inputType:'insertText'}));return new Promise(r=>queueMicrotask(()=>r(Object.entries(localStorage).filter(([k])=>k.startsWith('lv_count_draft')).map(([,v])=>JSON.parse(v).counts[id]))))}", k)
        check('a digit is stored in the same breath as it is typed', kept == ['9'], kept); s.close()
        # Both opened in the same moment: whoever comes second works on the count of the first.
        for n in range(5):
            ctl('reset', {}); s = Session(pw, 1440, 900); tabs = []
            for _ in range(2):
                s.page(); s.start(PACK, press=False); tabs.append(s.p)
            for t in tabs: t.evaluate("setTimeout(() => [...document.querySelectorAll('button')].find(b => b.textContent.includes('Start Count')).click(), 300 - Date.now() % 300)")
            for t in tabs: t.locator('[data-sheet]').wait_for()
            tabs[0].wait_for_timeout(200); s.p = tabs[0]; k = order(s)[0]; tabs[0].locator(f'[data-count="{k}"]').focus(); tabs[0].keyboard.type('4'); tabs[0].wait_for_timeout(150)
            tabs[1].locator(f'[data-count="{k}"]').focus(); tabs[1].keyboard.type('6'); seen = tabs[1].get_by_text('changed in another tab').is_visible() or tabs[1].wait_for_timeout(300) or tabs[1].get_by_text('changed in another tab').is_visible()
            drafts = tabs[0].evaluate("Object.keys(localStorage).filter(k=>k.startsWith('lv_count_draft')).length"); s.close()
            if not (seen and drafts == 1): break
        check('two sheets opened at the same instant share one draft (5 times)', seen and drafts == 1, (n, seen, drafts))

    if section('a browser without Web Locks'):
        s = Session(pw, 1440, 900, locks=False); p = s.p
        try: s.p.set_default_timeout(2500); s.start(PACK); opened = True
        except Exception: opened = False
        check('it says so before anything is counted, and no sheet opens', not opened and p.get_by_text('too old for counting').is_visible() and p.locator('[data-sheet]').count() == 0 and not counts()); s.close()

    if section('Finish now in a second tab while the first is still saving'):
        s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); one = s.p; SHEET = set(fill_desk(s, less(b))); s.page(); two = s.p; two.goto(BASE + '/stream-counts'); two.get_by_text('Start New Count').wait_for()
        plan(700); s.p = one; go(s).click(); one.wait_for_timeout(300); two.reload(); two.locator('[data-unfinished]').wait_for(); two.get_by_role('button', name='Finish now').click()
        two.get_by_text('being saved in another tab').wait_for(); check('Finish now in a second tab does not take over a running job', True)
        done(s); plan(); check('one count, once', len(counts()) == 1 and len(posts('stream_count_items')) == 1 and not applied(PACK, b, less(b)))
        plan(700); one.get_by_role('button', name='Undo').click(); one.wait_for_timeout(300); two.reload(); two.locator('[data-unfinished]').wait_for(); two.get_by_role('button', name='Finish now').click()
        two.get_by_text('being saved in another tab').wait_for(); one.get_by_text('Undone').wait_for(); plan(); check('the same for Undo: given back once', book(PACK) == b, {k: (b[k], book(PACK)[k]) for k in b if b[k] != book(PACK)[k]})
        check('nothing left behind', one.evaluate("Object.keys(localStorage).filter(k=>/draft|pending/.test(k)).length") == 0); s.close()

    if section('notes are full and the undo has something to say too'):
        inv = {r['product_id']: r['id'] for r in START['inventory'] if r['location_id'] == room_id(PACK)}
        for c in START['stream_counts']:                                    # no older count: no SOLD_MEASURE marker, so the notes can really be filled
            if c['location_id'] == room_id(PACK): ctl('patch', {'table': 'stream_counts', 'id': c['id'], 'set': {'deleted': True}})
        s = Session(pw, 1440, 900); p = s.p; b = book(PACK); s.start(PACK); note = p.get_by_label('Notes (optional)'); note.fill('x' * int(note.get_attribute('maxlength'))); ids = fill_desk(s, less(b)); v = [k for k in ids if b.get(k, 0) > 12][:2]
        def swap_at(k): 
            def f(route): r = route.fetch(); ctl('patch', {'table': 'inventory', 'id': inv[k], 'set': {'quantity': b[k] - 5, 'last_updated': '2026-01-01T00:00:00+00:00'}}); route.fulfill(response=r)
            p.route(re.compile(r'/rest/v1/inventory\?select=id(%2C|,)product_id(%2C|,)quantity(%2C|,)last_updated&'), f, times=1)
        swap_at(v[0]); go(s).click(); done(s); first = counts()[0]['notes']
        swap_at(v[1]); p.get_by_role('button', name='Undo').click(); p.get_by_text('NOT given back').wait_for(); second = counts()[0]['notes']
        check('both are counted in the notes, within the limit', 'STOCK NOT SETTLED: 1 more' in first and 'STOCK NOT SETTLED: 2 more' in second and len(second) <= 1000, (first[-80:], second[-80:]))
        check('and the page says to write them down', p.get_by_text('write these down').is_visible()); s.close()

    if section('stock moves while the page is closed'):
        s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); ids = order(s); SHEET = set(ids); k = next(i for i in ids if b.get(i, 0) >= 12); j = next(i for i in ids if i != k and b.get(i, 0) > 1)
        s.p.locator(f'[data-count="{k}"]').fill(str(b[k] - 2)); s.p.locator(f'[data-count="{j}"]').fill(str(b[j] - 1)); s.p.wait_for_timeout(100); s.p.close()
        ctl('patch', {'table': 'inventory', 'id': next(x['id'] for x in state()['db']['inventory'] if x['product_id'] == k and x['location_id'] == room_id(PACK)), 'set': {'quantity': b[k] + 5}})
        s.page(); s.start(PACK); val = lambda i: s.p.locator(f'[data-count="{i}"]').input_value()
        check('the moved row is empty and marked, the other number is back', (val(k), val(j)) == ('', str(b[j] - 1)) and order(s)[0] == k, (val(k), val(j)))
        s.close()

    if section('undo stopped halfway'):
        s, b = submit_with([]); go(s).click(); done(s); plan(0, dict(INV, mode='error', after=5, times=99))
        s.p.get_by_role('button', name='Undo').click(); s.p.locator('[data-unfinished]').wait_for(); half = book(PACK)
        check('some are back, the page says so', half != b and 'Undo not finished' in s.p.locator('[data-unfinished]').inner_text())
        plan(); s.p.reload(); s.p.locator('[data-unfinished]').wait_for(); s.p.get_by_role('button', name='Finish now').click(); s.p.get_by_text('Undone').wait_for()
        check('after a refresh: stock exactly as before, count removed, one message', book(PACK) == b and counts()[0]['deleted'] and len(posts('/api/lark-notify')) == 2 and s.p.locator('[data-unfinished]').count() == 0)
        s.close()

    if section('browser storage is full'):
        s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); SHEET = set(fill_desk(s, less(b))); s.p.wait_for_timeout(100)
        s.p.evaluate("()=>{const f=Storage.prototype.setItem;window.fix=()=>{Storage.prototype.setItem=f};Storage.prototype.setItem=function(k,v){if(k.includes('pending'))throw new DOMException('full','QuotaExceededError');return f.call(this,k,v)}}")
        go(s).click(); s.p.get_by_text('cannot store anything more').wait_for(); check('refused before anything is written', not counts() and book(PACK) == b)
        s.p.evaluate('fix()'); go(s).click(); done(s); check('works again afterwards, once', len(counts()) == 1 and not applied(PACK, b, less(b))); s.close()
        s = Session(pw, 390, 780, touch=True); p = s.p; s.start(PACK); p.locator('[data-key="4"]').tap(); p.locator('[data-next]').tap(); p.wait_for_timeout(100)
        p.evaluate("()=>{const f=Storage.prototype.setItem;window.fix=()=>{Storage.prototype.setItem=f};Storage.prototype.setItem=function(k,v){if(k.includes('draft'))throw new DOMException('full','QuotaExceededError');return f.call(this,k,v)}}")
        p.locator('[data-key="5"]').tap(); p.get_by_text('your numbers are not being kept').wait_for()
        fits = p.evaluate("()=>[...document.querySelectorAll('[data-sheet=phone] button,[data-value],[data-unit],[role=alert]')].every(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+.5&&r.top>=0&&r.bottom<=innerHeight+.5})")
        check('typing goes on, a red line says the numbers are not kept, and it fits', p.locator('[data-value]').inner_text() == '5' and fits)
        p.evaluate('fix()'); p.locator('[data-key="6"]').tap(); p.wait_for_timeout(150); check('stored again: the line goes away', p.locator('[role=alert]').count() == 0)
        p.reload(); s.start(PACK, goto=False); p.get_by_role('button', name='Full list').tap(); check('and everything is there', p.eval_on_selector_all('input[data-count]', 'e=>e.map(x=>x.value).filter(Boolean)') == ['4', '56']); s.close()

    if section('the room is changed while it loads'):
        s = Session(pw, 1440, 900); b = book(PACK); e = book(E1); p = s.p; p.goto(BASE + '/stream-counts'); p.wait_for_selector('select[name=location_id] option:nth-child(2)', state='attached')
        p.select_option('select[name=location_id]', label=PACK)
        for n in ('streamer_id', 'counted_by_id'):
            vals = [v for v in p.eval_on_selector_all(f'select[name={n}] option', 'o=>o.map(x=>x.value)') if v and not v.startswith('__') and v != 'other']; p.select_option(f'select[name={n}]', vals[0])
        plan(400); p.get_by_role('button', name='Start Count').click(); p.wait_for_timeout(100); p.select_option('select[name=location_id]', label=E1); p.locator('[data-sheet]').wait_for(); plan()
        check('the sheet is for the room that was started', 'Packheads' in p.locator('[data-sheet]').inner_text())
        SHEET = set(fill_desk(s, less(b))); go(s).click(); done(s)
        check('filed under that room, the other room untouched', counts()[0]['location_id'] == room_id(PACK) and not applied(PACK, b, less(b)) and book(E1) == e); s.close()

    if section('a barcode scanned where a count belongs'):
        code = '4521329432274'; s = Session(pw, 390, 780, touch=True); p = s.p; s.start(PACK); at = p.locator('[data-card]').get_attribute('data-card')
        p.keyboard.type(code, delay=8); p.keyboard.press('Enter'); p.wait_for_timeout(150)
        check('card: nothing is kept, the card stays, it says why', p.locator('[data-value]').inner_text() == 'How many do you see?' and p.locator('[data-card]').get_attribute('data-card') == at and p.get_by_text('looked like a barcode').first.is_visible())
        p.wait_for_timeout(300); p.keyboard.type('12', delay=30); check('typing works again', p.locator('[data-value]').inner_text() == '12')
        p.get_by_role('button', name='Full list').tap(); ids = order(s); box = p.locator(f'[data-count="{ids[1]}"]'); box.focus(); p.keyboard.type(code, delay=8); p.keyboard.press('Enter'); p.wait_for_timeout(150)
        check('list: nothing is kept, the cursor stays', box.input_value() == '' and p.evaluate('document.activeElement.dataset.count') == ids[1])
        p.wait_for_timeout(300); p.get_by_role('button', name='Item not on the list').tap(); dlg = p.get_by_role('dialog'); dlg.get_by_label('Search products').fill('odd thing'); q = dlg.get_by_label('Quantity'); q.focus()
        p.keyboard.type(code, delay=8); p.keyboard.press('Enter'); p.wait_for_timeout(150); check('off-list quantity: nothing is kept or added', q.input_value() == '' and dlg.is_visible() and p.locator('[data-extra]').count() == 0); s.close()

    if section('a barcode that starts with zeros'):
        code = '000012345670'; s = Session(pw, 1440, 900); p = s.p; s.start(PACK); ids = order(s); p.locator(f'[data-count="{ids[1]}"]').focus(); p.keyboard.type(code, delay=8); p.wait_for_timeout(100)
        check('computer: goes to the search box, the count box stays empty', p.get_by_label('Search or scan').input_value() == code and p.evaluate("document.activeElement.getAttribute('aria-label')") == 'Search or scan', p.get_by_label('Search or scan').input_value())
        p.keyboard.press('Escape'); check('nothing was kept', p.locator(f'[data-count="{ids[1]}"]').input_value() == ''); s.close()
        s = Session(pw, 390, 780, touch=True); p = s.p; s.start(PACK); p.keyboard.type(code, delay=8); p.keyboard.press('Enter'); p.wait_for_timeout(150)
        check('phone: nothing is kept, the card stays', p.locator('[data-value]').inner_text() == 'How many do you see?' and p.locator('[data-progress]').inner_text().startswith('1 /'))
        burst = lambda t: p.evaluate("async t=>{for(const k of t){document.querySelector(`[data-key='${k}']`).dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r))}}", t)
        p.wait_for_timeout(300); burst('123'); p.locator('[data-next]').click()
        burst('4567'); p.wait_for_timeout(60)
        check('fast typing on two cards is not taken for one', p.locator('[data-value]').inner_text() == '4567' and p.locator('[data-progress]').inner_text().startswith('2 /')); s.close()

    if section('a scan after a long number'):
        code = '820650853418'
        for typed in ('1234', '12345'):
            s = Session(pw, 1440, 900); p = s.p; s.start(PACK); ids = order(s); box = p.locator(f'[data-count="{ids[1]}"]'); box.focus(); p.keyboard.type(typed); p.wait_for_timeout(250)
            p.keyboard.type(code, delay=8); p.wait_for_timeout(120)
            check(f'{typed}, then a scan: the number stays and only the barcode is searched', p.get_by_placeholder('Search or scan').input_value() == code, p.get_by_placeholder('Search or scan').input_value())
            p.keyboard.press('Escape'); p.get_by_placeholder('Search or scan').fill(''); p.wait_for_timeout(100); check('  still there', p.locator(f'[data-count="{ids[1]}"]').input_value() == typed, p.locator(f'[data-count="{ids[1]}"]').input_value()); s.close()
        for typed in ('12345', '10'):
            s = Session(pw, 1440, 900); p = s.p; s.start(PACK); ids = order(s); box = p.locator(f'[data-count="{ids[1]}"]'); box.focus(); p.keyboard.type(typed); p.wait_for_timeout(250); p.keyboard.press('Shift+ArrowLeft')
            p.keyboard.type(code, delay=8); p.wait_for_timeout(120); q = p.get_by_label('Search or scan').input_value(); p.keyboard.press('Escape'); p.wait_for_timeout(100)
            check(f'{typed} with its last digit selected, then a scan: the same', q == code and box.input_value() == typed, (q, box.input_value())); s.close()
        s = Session(pw, 1440, 900); p = s.p; s.start(PACK); ids = order(s); box = p.locator(f'[data-count="{ids[1]}"]'); box.focus(); p.keyboard.type('12345'); p.wait_for_timeout(250); p.keyboard.type('6'); p.wait_for_timeout(250)
        check('a sixth digit typed by hand is not taken', box.input_value() == '12345' and p.evaluate('document.activeElement.dataset.count') == ids[1], box.input_value()); s.close()

    if section('a scan after a corrected number'):
        code = '820650853418'; s = Session(pw, 1440, 900); p = s.p; s.start(PACK); ids = order(s); box = p.locator(f'[data-count="{ids[1]}"]'); box.focus(); p.keyboard.type('8'); p.keyboard.press('Enter'); box.focus()
        p.keyboard.type('6'); p.wait_for_timeout(400); p.keyboard.type(code, delay=8); p.wait_for_timeout(100)
        check('computer: the corrected number stays, only the barcode is searched', box.input_value() == '6' if box.count() else p.get_by_label('Search or scan').input_value() == code, p.get_by_label('Search or scan').input_value())
        check('the search box has the barcode alone', p.get_by_label('Search or scan').input_value() == code); p.keyboard.press('Escape'); check('still 6', box.input_value() == '6', box.input_value())
        box.focus(); p.keyboard.type(code, delay=8); p.keyboard.press('Escape'); check('scanned over the selected number: it comes back', box.input_value() == '6', box.input_value()); s.close()
        s = Session(pw, 390, 780, touch=True); p = s.p; s.start(PACK); p.get_by_role('button', name='Full list').tap(); ids = order(s); box = p.locator(f'[data-count="{ids[1]}"]'); box.focus(); p.keyboard.type('8'); p.locator(f'[data-count="{ids[2]}"]').focus(); box.focus()
        p.keyboard.type('6'); p.wait_for_timeout(400); p.keyboard.type(code, delay=8); p.keyboard.press('Enter'); p.wait_for_timeout(400); check('phone list: the same', box.input_value() == '6', box.input_value()); s.close()

    if section('nothing can be changed while it is being saved'):
        s = Session(pw, 390, 780, touch=True); p = s.p; b = book(PACK); s.start(PACK); p.get_by_role('button', name='Full list').tap(); ids = order(s); SHEET = set(ids)
        for k in ids: p.locator(f'[data-count="{k}"]').fill(str(less(b)(k)))
        plan(500); go(s).tap(); p.wait_for_timeout(300); p.locator(f'[data-row="{ids[0]}"] span').nth(1).tap(); p.wait_for_timeout(200)
        check('tapping a product does not open its card', p.locator('[data-card]').count() == 0); plan(); done(s); check('saved as shown', not applied(PACK, b, less(b))); s.close(); ctl('reset', {})
        s, b = submit_with([], latency=500); p = s.p; go(s).click(); p.wait_for_timeout(200); p.set_viewport_size({'width': 390, 'height': 780}); p.wait_for_timeout(300)
        locked = p.evaluate("()=>[...document.querySelectorAll('[data-sheet] input,[data-sheet] textarea,[data-sheet] button')].filter(e=>!e.disabled).map(e=>e.outerHTML.slice(0,80))")
        check('turned into a phone screen meanwhile: every box and button is off', p.locator('[data-sheet=phone]').count() == 1 and not locked, locked); plan(); done(s); check('still saved as typed', len(counts()) == 1 and not applied(PACK, b, less(b))); s.close()

    if section('stale room question, two tabs, double click'):
        db = state()['db']; rid = room_id(PACK)
        for c in db['stream_counts']:
            if c['location_id'] == rid and not c['deleted']: ctl('patch', {'table': 'stream_counts', 'id': c['id'], 'set': {'count_time': time.strftime('%Y-%m-%dT%H:%M:%S+00:00', time.gmtime(time.time() - 30 * 3600))}})
        s, b = submit_with([], accept=False); go(s).click(); s.p.wait_for_timeout(300)
        check('asked about the long gap; Cancel writes nothing', any("hasn't been counted in 30 hours" in d for d in s.dialogs) and not counts(), s.dialogs)
        s.accept = True; plan(80); go(s).evaluate('b=>{b.click();b.click()}'); done(s); check('double click: one count', len(counts()) == 1 and not applied(PACK, b, less(b))); s.close(); ctl('reset', {})
        s, b = submit_with([]); s.p.wait_for_timeout(100); one = s.p; s.page(); s.start(PACK)
        check('the second tab shows the same draft', all(s.p.eval_on_selector_all('input[data-count]', 'e=>e.map(x=>x.value)')))
        two = s.p; s.p = one; go(s).click(); done(s); s.p = two; go(s).click(); s.p.get_by_text('already submitted').wait_for()
        check('the same count from the second tab: refused', len(counts()) == 1 and not applied(PACK, b, less(b))); s.close()

    if section('speed: 15 rows at 90 ms per request'):
        s = Session(pw, 1440, 900); b = book(PACK); s.start(PACK); ids = order(s); SHEET = set(ids); pos = [i for i in ids if b.get(i, 0) > 1][:15]
        fill_desk(s, lambda i: b.get(i, 0) - 1 if i in pos else b.get(i, 0)); go(s).focus(); p = s.p
        plan(90)
        p.evaluate("window.__t=performance.now()"); go(s).click(); done(s); total = p.evaluate("performance.now()-window.__t")
        w = [e for e in state()['log'] if e['method'] == 'PATCH' and e['table'] == 'inventory' and 'quantity=eq' in e['q']]
        span = w[-1]['at'] + 90 - w[0]['at']
        print(f'       {len(w)} stock updates in {span} ms (as before, read and write one row after another: about {len(w) * 180} ms); button to report {total:.0f} ms')
        check('under a second', len(w) == len(pos) and span < 1000 and not applied(PACK, b, lambda i: b.get(i, 0) - 1 if i in pos else b.get(i, 0)))
        ctl('reset', {}); s.p.goto('about:blank'); s.start(PACK); p = s.p
        p.evaluate("""()=>{window.__m=new Set();new MutationObserver(l=>l.forEach(m=>{const r=(m.target.closest?m.target:m.target.parentElement)?.closest('[data-row]');if(r)window.__m.add(r.dataset.row)})).observe(document.querySelector('[data-sheet]'),{subtree:true,attributes:true,childList:true,characterData:true})}""")
        p.keyboard.type('7'); p.wait_for_timeout(100); check('typing touches only that row', p.evaluate('[...window.__m]') == [order(s)[0]], p.evaluate('[...window.__m]'))
        gets = [e for e in state()['log'] if e['table'] == 'stream_counts' and e['method'] == 'GET']
        check('recent counts: ten; roster: four columns', any('limit=10' in e['q'] and 'location%3Alocations' in e['q'] for e in gets) and any('select=location_id%2Cstreamer_id%2Ccounted_by_id%2Ccount_time' in e['q'] for e in gets) and not any('limit' not in e['q'] and 'location%3A' in e['q'] for e in gets))
        s.close()

srv.kill()
print(f'\n{ok} ok, {len(bad)} failed' + (': ' + ' | '.join(bad) if bad else ''))
sys.exit(1 if bad else 0)
