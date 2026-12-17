// Physical axes are left X, left Y, right X, right Y. Right and up are positive.
const names = ['左横', '左纵', '右横', '右纵'];
const actions = {9: 'pause', 0: 'release', 3: 'camera', 2: 'mode'};
const keys = [['KeyA','KeyD'], ['KeyS','KeyW'], ['ArrowLeft','ArrowRight'], ['ArrowDown','ArrowUp']];
const flightKeys = new Set([...keys.flat(), 'ShiftLeft', 'ShiftRight']);
const clamp = x => Math.max(-1, Math.min(1, x));
const neutral = () => [0, 0, 0, 0];
const defaults = () => ({min: -1, center: 0, max: 1});
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

function command([yaw, left, right, vertical], layout) {
  const us = layout === 'mode2';
  return {forward: us ? vertical : left, right, up: us ? left : vertical, yaw, layout};
}

function normalize(raw, {min, center, max}, dead, reverse) {
  const delta = raw - center;
  const value = clamp(delta / (delta < 0 ? center - min : max - center));
  if (Math.abs(value) <= dead) return 0;
  return (reverse ? -1 : 1) * (value - Math.sign(value) * dead) / (1 - dead);
}

function createPad(panel, signal, interrupt, action) {
  panel.innerHTML = `<summary>手柄校准 <span role="status"></span></summary>
    <small class="pad-device"></small>
    <fieldset>
      <div class="pad-grid">${names.map(name => `<label>${name}<select aria-label="${name}轴"></select></label>
        <label>反向<input type="checkbox" aria-label="${name}反向"></label><output aria-label="${name}杆量"></output>`).join('')}</div>
      <label>死区<input type="range" min="0" max="30" value="8"><output></output></label>
      <label>灵敏度<input type="range" min="25" max="100" value="100" step="5"><output></output></label>
      <div class="pad-buttons"><button type="button" data-calibrate>采集中位</button><button type="button" data-default>恢复默认</button></div>
    </fieldset>
    <small class="pad-hint" role="status"></small>
    <button type="button" data-enable>启用手柄</button>
    <small>标准键位 · A 脱钩，X 模式，Y 镜头，Start 暂停，按住 LB 精调。</small>`;
  const find = selector => panel.querySelector(selector);
  const status = find('summary span'), device = find('.pad-device'), hint = find('.pad-hint');
  const field = find('fieldset'), enable = find('[data-enable]'), calibrate = find('[data-calibrate]');
  const selects = [...field.querySelectorAll('select')], flips = [...field.querySelectorAll('[type=checkbox]')];
  const meters = [...field.querySelectorAll('.pad-grid output')];
  const [dead, gain] = field.querySelectorAll('[type=range]');
  let index = -1, model = '', locked = false, armed = false, lost = false;
  let ranges = [], sweep = null, ready = false, pressed = new Set(), timer;
  const mapping = () => selects.map(s => Number(s.value));
  const valid = () => new Set(mapping()).size === 4;
  const message = text => setText(hint, text);
  const reset = () => { ready = false; pressed.clear(); };

  function update() {
    const online = index >= 0;
    field.disabled = locked || !online || armed;
    for (const select of selects) select.disabled = !!sweep;
    calibrate.textContent = sweep ? '保存行程' : '采集中位';
    enable.disabled = !online || !!sweep || (locked && !lost);
    enable.textContent = armed ? '停用手柄' : lost ? '确认恢复手柄' : '启用手柄';
    status.textContent = lost ? (online ? '待确认' : '已断开') : armed ? '已启用' : online ? '已连接' : '未连接';
    status.classList.toggle('pad-warning', lost);
    for (const input of [dead, gain]) input.nextElementSibling.textContent = `${input.value}%`;
  }
  function restore() {
    ranges = Array.from({length: selects[0].length}, defaults);
    selects.forEach((s, i) => { s.selectedIndex = i; flips[i].checked = i % 2 === 1; });
    dead.value = 8; gain.value = 100; sweep = null;
    message('松开双杆采集中位，或直接用默认值启用。');
    update();
  }
  function disconnect() {
    if (index < 0) return;
    const active = armed;
    index = -1; sweep = null; armed = false; lost ||= active; reset();
    device.textContent = '请连接手柄并按任意手柄键。';
    message(lost ? '手柄断开。重连后请回中并确认，也可用键盘继续。' : '');
    for (const meter of meters) setText(meter, '—');
    update();
    if (active) interrupt();
  }
  function poll() {
    let pads;
    try { pads = Array.from(navigator.getGamepads()).filter(p => p && p.connected !== false && p.axes.length >= 4); }
    catch {
      disconnect();
      setText(device, '无法读取手柄，请检查浏览器权限或使用键盘。');
      return;
    }
    const identity = p => JSON.stringify([p.id, p.axes.length, p.mapping]);
    // Keep the calibrated device when another controller occupies its slot.
    const current = pads.find(p => p.index === index);
    if (!current || identity(current) !== model) disconnect();
    const pad = index >= 0 ? current : pads.find(p => identity(p) === model) ?? pads[0];
    if (!pad) return;
    if (lost && locked && identity(pad) !== model) {
      setText(device, '请重连原手柄，或在重置飞行后校准新手柄。');
      return;
    }
    if (index < 0) {
      index = pad.index;
      if (identity(pad) !== model) {
        model = identity(pad);
        for (const s of selects) s.replaceChildren(...Array.from(pad.axes, (_, i) => new Option(`轴 ${i}`, i)));
        restore();
      }
      device.textContent = pad.id;
      if (lost) message('双杆回中并松开按键，再确认恢复。');
      update();
    }
    if (mapping().some(i => !Number.isFinite(pad.axes[i]))) { disconnect(); return; }
    return pad;
  }
  function values(pad) {
    return mapping().map((i, k) => normalize(pad.axes[i], ranges[i], dead.valueAsNumber / 100, flips[k].checked));
  }
  function preview() {
    const pad = poll();
    if (!pad) return;
    const axes = values(pad);
    mapping().forEach((i, k) => {
      if (sweep) {
        const r = sweep[i];
        r.min = Math.min(r.min, pad.axes[i]); r.max = Math.max(r.max, pad.axes[i]);
        setText(meters[k], `${r.center - r.min >= .2 ? '−' : '·'} ${r.max - r.center >= .2 ? '+' : '·'}`);
      } else setText(meters[k], `${Math.round(axes[k] * gain.valueAsNumber)}%`);
    });
    return pad;
  }
  calibrate.onclick = () => {
    const pad = preview();
    if (!pad) return;
    if (!valid()) return message('请为四个方向选择不同的轴。');
    if (!sweep) {
      sweep = Array.from(pad.axes, center => ({min: center, center, max: center}));
      message('双杆缓慢打满各方向，四行均出现 − + 后回中，保存行程。');
    } else {
      for (const i of mapping()) {
        const {min, center, max} = sweep[i];
        if (center - min < .2 || max - center < .2) return message('行程不足，请继续向两端推满。');
        if (normalize(pad.axes[i], sweep[i], dead.valueAsNumber / 100, false)) return message('请先松开双杆回中。');
      }
      for (const i of mapping()) ranges[i] = sweep[i];
      sweep = null; message('已校准。向右、向上推应为正值，请核对后启用。');
    }
    update(); preview();
  };
  find('[data-default]').onclick = restore;
  field.oninput = () => { update(); preview(); };
  enable.onclick = () => {
    const pad = poll();
    if (!pad) return;
    if (!armed) {
      if (!valid()) return message('请为四个方向选择不同的轴。');
      if (values(pad).some(Boolean) || pad.buttons.some(b => b.pressed)) return message('请回中并松开按键，或重新校准。');
    }
    armed = !armed; lost = false; reset(); update();
    message(armed ? '已启用。暂停后请先回中。' : '已停用，可调整校准。');
  };
  // Preflight has no animation loop. Sample endpoints only while the panel is open.
  panel.ontoggle = () => {
    clearInterval(timer);
    if (panel.open && !signal.aborted) { preview(); timer = setInterval(preview, 50); }
  };
  signal.addEventListener('abort', () => clearInterval(timer));
  window.addEventListener('gamepadconnected', preview, {signal});
  window.addEventListener('gamepaddisconnected', e => {
    if (e.gamepad.index === index) disconnect();
  }, {signal});
  device.textContent = '请连接手柄并按任意手柄键。';
  update(); preview();

  function lock(value) {
    if (locked === value) return;
    locked = value;
    if (locked) {
      panel.open = false;
      if (sweep) { sweep = null; message('采集已取消。'); }
    } else preview();
    update();
  }
  function sample(buttons) {
    if (!armed) return;
    const pad = poll();
    if (!armed || !pad) return;
    const axes = values(pad);
    if (!ready) {
      if (axes.some(Boolean) || pad.buttons.some(b => b.pressed)) {
        setText(status, '请回中并松键'); return;
      }
      ready = true; setText(status, '已启用');
    }
    if (buttons) {
      const down = new Set(Object.keys(actions).filter(i => pad.buttons[i]?.pressed));
      const edges = [...down].filter(i => !pressed.has(i));
      pressed = down;
      if (edges.includes('9')) action('pause');
      else for (const i of edges) action(actions[i]);
    }
    return {axes: axes.map(x => x * gain.valueAsNumber / 100), fine: pad.buttons[4]?.pressed};
  }
  return {lock, reset, sample};
}

export function createControls({pause, action}) {
  const settings = document.getElementById('pilotSettings');
  const sticks = document.getElementById('sticks');
  settings.innerHTML = `<div class="segmented" role="group" aria-label="操控布局">
    <button type="button" data-layout="mode2">美国手 Mode 2</button>
    <button type="button" data-layout="mode1">日本手 Mode 1</button></div><details></details>`;
  sticks.innerHTML = `<div class="stick-pair">${['左','右'].map((side, i) => `
    <button type="button" class="stick" aria-label="${side}摇杆">
      <span class="stick-top"></span><span>${i ? '←' : 'A'}</span>
      <i></i><span>${i ? '→' : 'D'}</span><span class="stick-bottom"></span>
    </button>`).join('')}</div>
    <div class="stick-caption"><span>左 / 右转</span><span>左 / 右移</span></div>
    <div class="stick-guide"><span></span><button type="button" aria-pressed="false">Shift 精调 ×0.3</button></div>`;
  const layouts = [...settings.querySelectorAll('[data-layout]')];
  const surfaces = [...sticks.querySelectorAll('.stick')];
  const guide = sticks.querySelector('.stick-guide span'), fine = sticks.querySelector('.stick-guide button');
  const abort = new AbortController(), {signal} = abort;
  const held = new Set(), ramp = neutral(), pointers = new Map();
  let layout = 'mode2', enabled = false, session = false, unfocused = false;
  let displayed, finePointer = null, precision = false;
  const pad = createPad(settings.querySelector('details'), signal, interrupt, action);

  function draw(axes, mode) {
    const us = mode === 'mode2';
    if (displayed !== mode) {
      displayed = mode;
      for (const b of layouts) b.setAttribute('aria-pressed', String(b.dataset.layout === mode));
      surfaces.forEach((s, i) => {
        const lift = us === (i === 0);
        s.querySelector('.stick-top').textContent = `${i ? '↑' : 'W'} ${lift ? '上升' : '前进'}`;
        s.querySelector('.stick-bottom').textContent = `${i ? '↓' : 'S'} ${lift ? '下降' : '后退'}`;
      });
    }
    surfaces.forEach((s, i) => {
      const x = clamp(axes[i*2] || 0), y = clamp(axes[i*2+1] || 0);
      const dot = s.querySelector('i');
      const left = `${+(50 + 30*x).toFixed(2)}%`, top = `${+(50 - 30*y).toFixed(2)}%`;
      if (dot.style.left !== left) dot.style.left = left;
      if (dot.style.top !== top) dot.style.top = top;
    });
  }
  function setFine(value) {
    if (precision === value) return;
    precision = value; fine.setAttribute('aria-pressed', String(value));
  }
  function reset() {
    held.clear(); ramp.fill(0); pad.reset(); setFine(false);
    for (const [s, id] of [[fine, finePointer], ...surfaces.map(s => [s, pointers.get(s)?.id])]) {
      if (id != null && s.hasPointerCapture(id)) s.releasePointerCapture(id);
    }
    pointers.clear(); finePointer = null;
    draw(neutral(), layout);
  }
  function interrupt() {
    const active = session || enabled;
    enabled = false; reset();
    if (active) pause();
  }
  function blur() {
    if (unfocused) return;
    unfocused = true; interrupt();
  }
  window.addEventListener('blur', blur, {signal});
  window.addEventListener('focus', () => { unfocused = false; }, {signal});
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) blur(); else unfocused = false;
  }, {signal});
  window.addEventListener('keydown', e => {
    if (!enabled || !flightKeys.has(e.code) || e.altKey || e.ctrlKey || e.metaKey ||
        e.target.closest?.('input,select,textarea,[contenteditable],dialog') || document.querySelector('dialog[open]')) return;
    if (!e.code.startsWith('Shift')) { e.preventDefault(); e.stopPropagation(); }
    if (!e.repeat) held.add(e.code);
  }, {capture: true, signal});
  window.addEventListener('keyup', e => held.delete(e.code), {signal, capture: true});
  for (const button of layouts) button.onclick = () => {
    layout = button.dataset.layout; reset();
  };
  for (const s of [...surfaces, fine]) {
    const move = e => {
      if (pointers.get(s)?.id !== e.pointerId) return;
      const {x, y, width, height} = s.getBoundingClientRect();
      const axis = position => Math.abs(position) <= .04 ? 0 : clamp((position - Math.sign(position)*.04) / .26);
      pointers.set(s, {id: e.pointerId, x: axis((e.clientX-x)/width - .5), y: axis(.5 - (e.clientY-y)/height)});
    };
    s.onpointerdown = e => {
      if (!enabled || e.button !== 0 || pointers.has(s) || (s === fine && finePointer !== null)) return;
      e.preventDefault(); s.setPointerCapture(e.pointerId);
      if (s === fine) finePointer = e.pointerId;
      else { pointers.set(s, {id: e.pointerId}); move(e); }
    };
    s.onpointermove = move;
    s.onpointerup = s.onpointercancel = s.onlostpointercapture = e => {
      if (s === fine && e.pointerId === finePointer) finePointer = null;
      if (pointers.get(s)?.id === e.pointerId) pointers.delete(s);
    };
  }

  function read(dt) {
    const padInput = enabled && pad.sample(false);
    if (!enabled) return command(neutral(), layout);
    const axes = padInput?.axes ?? neutral();
    setFine(held.has('ShiftLeft') || held.has('ShiftRight') || finePointer !== null || !!padInput?.fine);
    for (let i = 0; i < 4; i++) {
      const [negative, positive] = keys[i];
      const target = Number(held.has(positive)) - Number(held.has(negative));
      const step = dt * (target ? 4 : 7);
      ramp[i] += Math.max(-step, Math.min(step, target - ramp[i]));
      const pointer = pointers.get(surfaces[i >> 1]);
      if (pointer) axes[i] = i % 2 ? pointer.y : pointer.x;
      else if (ramp[i]) axes[i] = ramp[i];
      if (precision) axes[i] *= .3;
    }
    return command(axes, layout);
  }
  function show(frame, allow) {
    // Focus alone never resumes input. A host resume also covers a synthetic
    // blur with no matching focus event, provided the page really has focus.
    const live = !!allow && !document.hidden && document.hasFocus();
    if (live) unfocused = false;
    session = !!frame || live;
    pad.lock(session);
    for (const b of layouts) if (b.disabled !== session) b.disabled = session;
    if (enabled && !live) reset();
    enabled = live;
    for (const b of [...surfaces, fine]) if (b.disabled === enabled) b.disabled = !enabled;
    const data = frame?.sticks;
    const mode = data?.layout === 'mode1' || data?.layout === 'mode2' ? data.layout : layout;
    const hasAxes = data && [data.forward, data.right, data.up, data.yaw].some(Number.isFinite);
    const us = mode === 'mode2';
    draw(hasAxes ? [data.yaw, us ? data.up : data.forward, data.right, us ? data.forward : data.up] : neutral(), mode);
    setText(guide, enabled ? '按住拖动 · 松开回中' : frame ? (hasAxes ? '记录杆量' : '无杆量记录') : '机头方向为前');
    // Actions can synchronously pause and redraw. Never dispatch inside a physics step.
    if (enabled) pad.sample(true);
  }
  show(null, false);
  return {read, reset, show, setLayout(value) { if (value === 'mode1' || value === 'mode2') { layout = value; reset(); for (const b of layouts) b.setAttribute('aria-pressed', String(b.dataset.layout === layout)); } }, get layout() { return layout; }, destroy() {
    enabled = false; reset(); abort.abort(); settings.replaceChildren(); sticks.replaceChildren();
  }};
}
