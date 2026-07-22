const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = __dirname;
const cacheFile = path.join(root, 'video-cache.json');
const avatarCacheFile = path.join(root, 'avatar-cache.json');
let videoCache = {};
let avatarCache = {};
let activeRequests = 0;
let apiAvailable = true;
const requestJobs = [];
const inFlight = new Map();
const avatarJobs = [];
const avatarInFlight = new Map();
let activeAvatarRequests = 0;
let wbiKeyCache = null;

try { videoCache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}
try { avatarCache = JSON.parse(fs.readFileSync(avatarCacheFile, 'utf8')); } catch {}

const BILIBILI_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
  'Referer': 'https://www.bilibili.com/'
};
const WBI_MIXIN_KEY_ORDER = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];

const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/src.txt': ['src.txt', 'text/plain; charset=utf-8'],
  '/src(liver).txt': ['src(liver).txt', 'text/plain; charset=utf-8'],
  '/src(fanmade).txt': ['src(fanmade).txt', 'text/plain; charset=utf-8'],
  '/identity.txt': ['灵视.txt', 'text/plain; charset=utf-8']
};

function sleep(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function extractVideoData(html) {
  const marker = 'window.__INITIAL_STATE__=';
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) throw new Error('视频页面缺少初始数据');
  const start = markerIndex + marker.length;
  let depth = 0, inString = false, escaped = false;
  for (let index = start; index < html.length; index++) {
    const character = html[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth++;
    else if (character === '}' && --depth === 0) {
      const state = JSON.parse(html.slice(start, index + 1));
      if (!state.videoData) throw new Error('视频页面没有 videoData');
      return state.videoData;
    }
  }
  throw new Error('视频页面数据不完整');
}

function saveVideo(bvid, data) {
  videoCache[bvid] = data;
  fs.writeFile(cacheFile, JSON.stringify(videoCache), () => {});
  return data;
}

async function fetchVideo(bvid) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      if (attempt) await sleep(1200 * attempt);
      const headers = BILIBILI_HEADERS;
      try {
        if (!apiAvailable) throw new Error('API 已切换到页面备用源');
        const apiResponse = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
          headers, signal:AbortSignal.timeout(12000)
        });
        const contentType = apiResponse.headers.get('content-type') || '';
        if (apiResponse.ok && contentType.includes('application/json')) {
          const result = await apiResponse.json();
          if (result.code === 0 && result.data) {
            await sleep(350);
            return saveVideo(bvid, result.data);
          }
        }
        apiAvailable = false;
      } catch { apiAvailable = false; }
      const pageResponse = await fetch(`https://www.bilibili.com/video/${encodeURIComponent(bvid)}`, {
        headers, signal:AbortSignal.timeout(18000)
      });
      if (!pageResponse.ok) throw new Error(`视频页面 HTTP ${pageResponse.status}`);
      const data = extractVideoData(await pageResponse.text());
      await sleep(350);
      return saveVideo(bvid, data);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function getVideo(bvid) {
  if (videoCache[bvid]) return Promise.resolve(videoCache[bvid]);
  if (inFlight.has(bvid)) return inFlight.get(bvid);
  const task = new Promise((resolve, reject) => {
    requestJobs.push({ bvid, resolve, reject });
    runQueue();
  });
  inFlight.set(bvid, task);
  task.then(() => inFlight.delete(bvid), () => inFlight.delete(bvid));
  return task;
}

function runQueue() {
  while (activeRequests < 3 && requestJobs.length) {
    const job = requestJobs.shift();
    activeRequests++;
    fetchVideo(job.bvid).then(job.resolve, job.reject).finally(() => {
      activeRequests--;
      runQueue();
    });
  }
}

function normalizeImageUrl(url = '') {
  if (url.startsWith('//')) return `https:${url}`;
  return url.replace(/^http:/, 'https:');
}

function avatarFromVideoCache(name) {
  for (const video of Object.values(videoCache)) {
    if (video?.owner?.name === name && video.owner.face) {
      return { name, mid:video.owner.mid || null, face:normalizeImageUrl(video.owner.face) };
    }
  }
  return null;
}

async function getWbiMixinKey() {
  if (wbiKeyCache && Date.now() < wbiKeyCache.expiresAt) return wbiKeyCache.key;
  const response = await fetch('https://api.bilibili.com/x/web-interface/nav', {
    headers:BILIBILI_HEADERS, signal:AbortSignal.timeout(12000)
  });
  const result = await response.json();
  const image = result.data?.wbi_img;
  if (!image?.img_url || !image?.sub_url) throw new Error('无法取得 B站搜索签名');
  const fileKey = url => url.split('/').pop().split('.')[0];
  const rawKey = fileKey(image.img_url) + fileKey(image.sub_url);
  const key = WBI_MIXIN_KEY_ORDER.map(index => rawKey[index]).join('').slice(0, 32);
  wbiKeyCache = { key, expiresAt:Date.now() + 60 * 60 * 1000 };
  return key;
}

async function searchExactBilibiliAvatar(name) {
  const mixinKey = await getWbiMixinKey();
  const parameters = { keyword:name, page:1, search_type:'bili_user', wts:Math.floor(Date.now() / 1000) };
  const query = Object.keys(parameters).sort().map(key =>
    `${encodeURIComponent(key)}=${encodeURIComponent(String(parameters[key]).replace(/[!'()*]/g, ''))}`
  ).join('&');
  const signature = crypto.createHash('md5').update(query + mixinKey).digest('hex');
  const response = await fetch(`https://api.bilibili.com/x/web-interface/wbi/search/type?${query}&w_rid=${signature}`, {
    headers:BILIBILI_HEADERS, signal:AbortSignal.timeout(15000)
  });
  if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json')) {
    throw new Error(`B站用户搜索 HTTP ${response.status}`);
  }
  const result = await response.json();
  if (result.code !== 0) throw new Error(result.message || 'B站用户搜索失败');
  const user = (result.data?.result || []).find(item => item.uname === name);
  await sleep(450);
  return user ? { name, mid:user.mid || null, face:normalizeImageUrl(user.upic) } : null;
}

function saveAvatar(name, data) {
  avatarCache[name] = data;
  fs.writeFile(avatarCacheFile, JSON.stringify(avatarCache, null, 2), () => {});
  return data;
}

function getAvatar(name) {
  if (Object.prototype.hasOwnProperty.call(avatarCache, name)) return Promise.resolve(avatarCache[name]);
  const cachedOwner = avatarFromVideoCache(name);
  if (cachedOwner) return Promise.resolve(saveAvatar(name, cachedOwner));
  if (avatarInFlight.has(name)) return avatarInFlight.get(name);
  const task = new Promise((resolve, reject) => {
    avatarJobs.push({ name, resolve, reject });
    runAvatarQueue();
  });
  avatarInFlight.set(name, task);
  task.then(() => avatarInFlight.delete(name), () => avatarInFlight.delete(name));
  return task;
}

function runAvatarQueue() {
  while (activeAvatarRequests < 1 && avatarJobs.length) {
    const job = avatarJobs.shift();
    activeAvatarRequests++;
    searchExactBilibiliAvatar(job.name).then(data => saveAvatar(job.name, data)).then(job.resolve, job.reject).finally(() => {
      activeAvatarRequests--;
      runAvatarQueue();
    });
  }
}

async function readJsonBody(request, maximumBytes = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximumBytes) throw new Error('请求内容过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const pathname = url.pathname;
  if (pathname === '/api/health') {
    response.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' });
    return response.end(JSON.stringify({ app:'joi-and-livers', status:'ok' }));
  }
  if (pathname === '/api/video') {
    const bvid = url.searchParams.get('bvid') || '';
    if (!/^BV1[0-9A-Za-z]{9}$/.test(bvid)) {
      response.writeHead(400, { 'Content-Type':'application/json; charset=utf-8' });
      return response.end(JSON.stringify({ error:'无效的 BV 号' }));
    }
    try {
      const data = await getVideo(bvid);
      response.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' });
      return response.end(JSON.stringify({ data }));
    } catch (error) {
      response.writeHead(502, { 'Content-Type':'application/json; charset=utf-8' });
      return response.end(JSON.stringify({ error:error.message }));
    }
  }
  if (pathname === '/api/avatar') {
    const name = (url.searchParams.get('name') || '').trim();
    if (!name || name.length > 100) {
      response.writeHead(400, { 'Content-Type':'application/json; charset=utf-8' });
      return response.end(JSON.stringify({ error:'无效的名字' }));
    }
    try {
      const data = await getAvatar(name);
      response.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'public, max-age=86400' });
      return response.end(JSON.stringify({ data }));
    } catch (error) {
      response.writeHead(502, { 'Content-Type':'application/json; charset=utf-8' });
      return response.end(JSON.stringify({ error:error.message }));
    }
  }
  if (pathname === '/api/scores' && request.method === 'POST') {
    try {
      const body = await readJsonBody(request);
      if (!Array.isArray(body.scores)) throw new Error('分数数据格式无效');
      const scores = body.scores.map(item => ({
        name:String(item.name || '').replace(/[\r\n\t]/g, ' ').trim(),
        score:Number(item.score)
      })).filter(item => item.name && Number.isFinite(item.score))
        .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh-CN'));
      const lines = ['排名\t名字\t分数', ...scores.map((item, index) =>
        `${index + 1}\t${item.name}\t${item.score.toFixed(2)}`
      )];
      await fs.promises.writeFile(path.join(root, 'name-scores.txt'), `${lines.join('\n')}\n`, 'utf8');
      response.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' });
      return response.end(JSON.stringify({ count:scores.length }));
    } catch (error) {
      response.writeHead(400, { 'Content-Type':'application/json; charset=utf-8' });
      return response.end(JSON.stringify({ error:error.message }));
    }
  }
  const entry = files[pathname];
  if (!entry) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return response.end('404 page not found');
  }
  fs.readFile(path.join(root, entry[0]), (error, content) => {
    if (error) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return response.end('File not found');
    }
    response.writeHead(200, { 'Content-Type': entry[1], 'Cache-Control': 'no-store' });
    response.end(content);
  });
});

const configuredPort = Number.parseInt(process.env.PORT || '8767', 10);
const firstPort = Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65503
  ? configuredPort : 8767;

function listen(port, remainingAttempts = 32) {
  server.once('error', error => {
    if (error.code === 'EADDRINUSE' && remainingAttempts > 0) {
      console.warn(`Port ${port} is in use; trying ${port + 1}.`);
      return listen(port + 1, remainingAttempts - 1);
    }
    console.error(error);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Joi and Livers is running at http://127.0.0.1:${port}/index.html`);
  });
}

listen(firstPort);
