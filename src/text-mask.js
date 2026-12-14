/* 按页面上文字与交互控件的实际位置生成灰度让位遮罩（白=可落点，黑=让开文字）。
   两层绘制：先画外扩羽化黑影让圆点渐缩，再叠一层无模糊纯黑核心确保文字区零漏点。 */

const SCALE = 0.5;
const PAD_SOLID = 12;   // 文字本体外围 100% 纯白无点留白（像素）
const PAD_FEATHER = 22; // 羽化外扩边距（像素）
const BLUR_PX = 16;     // 羽化过渡模糊半径（像素）

function visibleBox(el, root) {
  let l = -Infinity, top = -Infinity, r = Infinity, b = Infinity;
  for (let e = el; e && e !== root.parentElement; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    if (cs.overflow !== 'visible') {
      const box = e.getBoundingClientRect();
      l = Math.max(l, box.left);
      top = Math.max(top, box.top);
      r = Math.min(r, box.right);
      b = Math.min(b, box.bottom);
    }
  }
  return r - l > 1 && b - top > 1 ? { l, t: top, r, b } : null;
}

export function createTextMask(container) {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 2;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 2, 2);

  let lastSig = '';

  function update() {
    if (!container) return { changed: false, resized: false };
    const w = Math.max(2, Math.floor(container.clientWidth * SCALE));
    const h = Math.max(2, Math.floor(container.clientHeight * SCALE));
    const resized = canvas.width !== w || canvas.height !== h;

    const root = document.querySelector('main');
    const rects = [];
    let sig = `${w}x${h}`;

    if (root) {
      const base = container.getBoundingClientRect();
      const range = document.createRange();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.nodeValue.trim()) continue;
        const clip = visibleBox(n.parentElement, root);
        if (!clip) continue;
        const control = n.parentElement.closest('a, button');
        let lines;
        if (control && root.contains(control)) {
          lines = [control.getBoundingClientRect()];
        } else {
          range.selectNodeContents(n);
          lines = range.getClientRects();
        }
        for (const q of lines) {
          const l = Math.max(q.left, clip.l);
          const top = Math.max(q.top, clip.t);
          const r = Math.min(q.right, clip.r);
          const b = Math.min(q.bottom, clip.b);
          if (r - l < 1 || b - top < 1) continue;
          const x = Math.round(l - base.left);
          const y = Math.round(top - base.top);
          const rw = Math.round(r - l);
          const rh = Math.round(b - top);
          rects.push([x, y, rw, rh]);
          sig += `|${x},${y},${rw},${rh}`;
        }
      }
    }

    if (!resized && sig === lastSig) {
      return { changed: false, resized: false };
    }
    lastSig = sig;

    if (resized) {
      canvas.width = w;
      canvas.height = h;
    }

    ctx.save();
    ctx.filter = 'none';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);

    if (rects.length) {
      ctx.fillStyle = '#000';

      // 1. 外圈羽化层：圆点靠近文字时逐级平滑缩小
      ctx.filter = `blur(${Math.round(BLUR_PX * SCALE)}px)`;
      const fPad = PAD_FEATHER * SCALE;
      for (const [x, y, rw, rh] of rects) {
        ctx.fillRect(x * SCALE - fPad, y * SCALE - fPad, rw * SCALE + fPad * 2, rh * SCALE + fPad * 2);
      }

      // 2. 实心核心层（无模糊）：确保小字与浅色正文内部保持绝对 0 墨点
      ctx.filter = 'none';
      const sPad = PAD_SOLID * SCALE;
      for (const [x, y, rw, rh] of rects) {
        ctx.fillRect(x * SCALE - sPad, y * SCALE - sPad, rw * SCALE + sPad * 2, rh * SCALE + sPad * 2);
      }
    }

    ctx.restore();
    return { changed: true, resized };
  }

  return { canvas, update };
}
