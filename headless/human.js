// 拟人鼠标 / 键盘。
// 核心优势：走 CDP Input.dispatchMouseEvent，产生的 DOM 事件 isTrusted === true，
// 与真实用户输入不可区分（js 里 dispatchEvent 造的事件 isTrusted === false）。
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const pick = arr => arr[(Math.random() * arr.length) | 0];

const EASE = [
  u => u * u * (3 - 2 * u),                                        // smoothstep
  u => 1 - Math.pow(1 - u, 3),                                     // easeOutCubic
  u => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2), // easeInOutCubic
  u => 1 - Math.pow(1 - u, 2),                                     // easeOutQuad
];

const bez = (p0, p1, p2, p3, t) => {
  const m = 1 - t;
  return m * m * m * p0 + 3 * m * m * t * p1 + 3 * m * t * t * p2 + t * t * t * p3;
};

/**
 * 拟人移动。距离越远耗时越长（费茨定律），轨迹为二次贝塞尔弧线，
 * 带相关抖动与约 20% 概率的过冲回修。
 */
async function humanMove(page, tx, ty, opts = {}) {
  const bounds = opts.bounds || { w: 1280, h: 720 };
  tx = Math.max(2, Math.min(bounds.w - 3, tx));
  ty = Math.max(2, Math.min(bounds.h - 3, ty));

  const cur = page.__mouse || { x: rand(bounds.w * 0.3, bounds.w * 0.7), y: rand(bounds.h * 0.3, bounds.h * 0.7) };
  const dx = tx - cur.x, dy = ty - cur.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 2) return;

  // 费茨定律：T = a + b*log2(1 + D/W)，W 取 ~40px 的等效目标
  const duration = Math.min(1500, 110 + 95 * Math.log2(1 + dist / 40));
  const steps = Math.round(Math.min(opts.maxSteps || 64, Math.max(10, dist / 8)));

  // 垂直于位移方向的偏移，形成弧线
  const nx = -dy / (dist || 1), ny = dx / (dist || 1);
  const bend = rand(-0.22, 0.22) * dist;
  const c1x = cur.x + dx * 0.28 + nx * bend * rand(0.5, 1.3);
  const c1y = cur.y + dy * 0.28 + ny * bend * rand(0.5, 1.3);
  const c2x = cur.x + dx * 0.72 + nx * bend * rand(-1.3, -0.5);
  const c2y = cur.y + dy * 0.72 + ny * bend * rand(-1.3, -0.5);

  const over = Math.random() < 0.2 ? rand(0.02, 0.07) : 0;
  const ex = tx + dx * over, ey = ty + dy * over;
  const ease = pick(EASE);

  for (let i = 1; i <= steps; i++) {
    const u = ease(i / steps);
    let x = bez(cur.x, c1x, c2x, ex, u);
    let y = bez(cur.y, c1y, c2y, ey, u);
    // 抖动随时间衰减：起手抖，末段稳
    const j = (1 - u) * 1.6;
    x += rand(-j, j); y += rand(-j, j);
    await page.mouse.move(Math.round(x), Math.round(y));
    await sleep((duration / steps) * rand(0.55, 1.55));
  }

  if (over) {
    await sleep(rand(60, 150));
    await page.mouse.move(tx, ty);
  }
  page.__mouse = { x: tx, y: ty };
}

async function humanClick(page, x, y, opts = {}) {
  await humanMove(page, x + rand(-3, 3), y + rand(-3, 3), opts);
  await sleep(rand(45, 140));
  await page.mouse.down();
  await sleep(rand(55, 145));
  await page.mouse.up();
  await sleep(rand(80, 260));
}

async function humanType(page, text) {
  for (const ch of text) {
    await page.keyboard.type(ch);
    let d = rand(45, 165);
    if (Math.random() < 0.08) d += rand(220, 520);   // 偶尔停顿（思考/回看）
    await sleep(d);
  }
}

/** 后台空闲漂移：真人鼠标不会 20 分钟纹丝不动 */
function startIdleDrift(page, opts = {}) {
  const bounds = opts.bounds || { w: 1280, h: 720 };
  let alive = true;
  (async () => {
    while (alive) {
      await sleep(rand(4000, 11000));
      if (!alive) break;
      const p = page.__mouse || { x: bounds.w / 2, y: bounds.h / 2 };
      try {
        await humanMove(page, p.x + rand(-70, 70), p.y + rand(-45, 45), { bounds, maxSteps: 26 });
      } catch (_) { break; }
    }
  })().catch(() => { });
  return () => { alive = false; };
}

module.exports = { humanMove, humanClick, humanType, startIdleDrift, sleep, rand };
