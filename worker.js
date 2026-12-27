/**
 * DINO RACE · 恐龙跑酷挑战赛 —— Cloudflare Worker 后端
 *
 * 功能：
 *   - 静态页面托管（public/index.html，通过 ASSETS 绑定）
 *   - POST /api/auth        注册 / 登录（昵称 + 密码，首次自动注册）
 *   - POST /api/me          用 token 恢复登录态
 *   - POST /api/start       开始一局（发放 runId，用于防作弊计时）
 *   - POST /api/score       提交成绩（校验 token + 对局时长，只保留最高分）
 *   - GET  /api/leaderboard 排行榜（按最高分排名）
 *   - GET  /api/health      健康检查
 *
 * 存储：Cloudflare KV（绑定名 DB）
 *   u:<昵称>   用户记录 { hash, best, created, updated }，metadata: { n, b, t }
 *   t:<token>  登录令牌 { name }，7 天有效
 *   r:<runId>  对局记录 { name, start }，1 小时有效
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...CORS },
  });
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const NAME_RE = /^[\w\u4e00-\u9fa5-]{1,16}$/u;

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

/** 遍历 KV 前缀下的全部 key（带 metadata） */
async function listAll(kv, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await kv.list({ prefix, cursor });
    out.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

/** 根据 KV metadata 生成排序后的排行榜 */
async function buildBoard(env) {
  const keys = await listAll(env.DB, 'u:');
  const rows = [];
  for (const k of keys) {
    let m = k.metadata;
    if (!m || typeof m.b !== 'number') {
      // 兜底：老数据没有 metadata 时读一次 value
      const v = await env.DB.get(k.name, 'json');
      if (!v) continue;
      m = { n: v.name || k.name.slice(2), b: v.best || 0, t: v.updated || 0 };
    }
    rows.push({ name: m.n, best: m.b, ts: m.t || 0 });
  }
  rows.sort((a, b) => b.best - a.best || a.ts - b.ts || a.name.localeCompare(b.name));
  return rows;
}

async function tokenName(env, token) {
  if (!token || typeof token !== 'string' || token.length > 64) return null;
  const rec = await env.DB.get('t:' + token, 'json');
  return rec ? rec.name : null;
}

async function handleApi(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const path = url.pathname;

  if (path === '/api/health') return json({ ok: true, service: 'dino-race' });

  if (path === '/api/leaderboard' && request.method === 'GET') {
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '100', 10) || 100, 1), 200);
    const rows = await buildBoard(env);
    return json({
      ok: true,
      total: rows.length,
      list: rows.slice(0, limit).map((r, i) => ({ rank: i + 1, name: r.name, best: r.best, ts: r.ts })),
    });
  }

  if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: '请求格式错误' }, 400);

  // ---- 注册 / 登录 ----
  if (path === '/api/auth') {
    const name = String(body.name || '').trim();
    const password = String(body.password || '');
    if (!NAME_RE.test(name)) return json({ ok: false, error: '昵称需为 1~16 位中文、字母、数字、_ 或 -' }, 400);
    if (password.length < 4 || password.length > 64) return json({ ok: false, error: '密码长度需为 4~64 位' }, 400);

    const key = 'u:' + name;
    const hash = await sha256Hex(`dino-race:${name}:${password}`);
    const existing = await env.DB.get(key, 'json');
    let best = 0;
    if (existing) {
      if (existing.hash !== hash) return json({ ok: false, error: '该昵称已被注册，密码不正确' }, 403);
      best = existing.best || 0;
    } else {
      const now = Date.now();
      await env.DB.put(key, JSON.stringify({ name, hash, best: 0, created: now, updated: 0 }), {
        metadata: { n: name, b: 0, t: 0 },
      });
    }
    const token = crypto.randomUUID();
    await env.DB.put('t:' + token, JSON.stringify({ name }), { expirationTtl: 604800 });
    return json({ ok: true, token, name, best, isNew: !existing });
  }

  // ---- 恢复登录态 ----
  if (path === '/api/me') {
    const name = await tokenName(env, body.token);
    if (!name) return json({ ok: false, error: '登录已过期，请重新登录' }, 401);
    const user = await env.DB.get('u:' + name, 'json');
    return json({ ok: true, name, best: user ? user.best || 0 : 0 });
  }

  // ---- 开始一局 ----
  if (path === '/api/start') {
    const name = await tokenName(env, body.token);
    if (!name) return json({ ok: false, error: '登录已过期，请重新登录' }, 401);
    const runId = crypto.randomUUID();
    await env.DB.put('r:' + runId, JSON.stringify({ name, start: Date.now() }), { expirationTtl: 3600 });
    return json({ ok: true, runId });
  }

  // ---- 提交成绩 ----
  if (path === '/api/score') {
    const name = await tokenName(env, body.token);
    if (!name) return json({ ok: false, error: '登录已过期，请重新登录' }, 401);
    const run = body.runId ? await env.DB.get('r:' + body.runId, 'json') : null;
    if (!run || run.name !== name) return json({ ok: false, error: '无效对局，请重新开始游戏' }, 400);

    const score = Math.floor(Number(body.score));
    if (!Number.isFinite(score) || score < 0 || score > 999999) return json({ ok: false, error: '分数不合法' }, 400);
    const elapsedSec = (Date.now() - run.start) / 1000;
    // 游戏内每秒最多约 13 分，放宽到 25 分/秒 + 30 分余量，超速即判定作弊
    if (score > elapsedSec * 25 + 30) return json({ ok: false, error: '成绩校验未通过' }, 400);
    await env.DB.delete('r:' + body.runId);

    const key = 'u:' + name;
    const user = (await env.DB.get(key, 'json')) || { name, best: 0, created: Date.now() };
    const improved = score > (user.best || 0);
    if (improved) {
      user.best = score;
      user.updated = Date.now();
      await env.DB.put(key, JSON.stringify(user), {
        metadata: { n: name, b: score, t: user.updated },
      });
    }
    const board = await buildBoard(env);
    const rank = board.findIndex((r) => r.name === name) + 1;
    return json({ ok: true, best: user.best || 0, improved, rank: rank || null, total: board.length });
  }

  return json({ ok: false, error: 'not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        return json({ ok: false, error: '服务器开小差了，请稍后再试' }, 500);
      }
    }
    // 其余请求交给静态资源（public/index.html）
    return env.ASSETS.fetch(request);
  },
};