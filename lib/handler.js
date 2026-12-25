/**
 * 统一 API 路由处理器（同时兼容本地 Node HTTP Server 与 Vercel Serverless Functions）
 */
const fs = require('fs');
const path = require('path');
const { AmapClient } = require('./amap');
const { solveDualCommute, scoreCandidates, DEFAULT_WEIGHTS, DEFAULT_PREFERENCES } = require('./spatial');
const { normalizeBailianKey, parseNegotiationIntent, generateRecommendationBrief } = require('./agent');

// 加载本地 .env（无第三方依赖）
function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const k = trimmed.slice(0, eqIdx).trim();
    const v = trimmed.slice(eqIdx + 1).trim();
    if (k && !process.env[k]) {
      process.env[k] = v;
    }
  }
}

loadEnvFile();

const amapSingleton = new AmapClient(process.env.AMAP_API_KEY || '');

function getConfig(overrideHeaders = {}) {
  const amapKey = overrideHeaders['x-amap-key'] || process.env.AMAP_API_KEY || '';
  const bailianKey = normalizeBailianKey(
    overrideHeaders['x-bailian-key'] || process.env.DASHSCOPE_API_KEY || ''
  );
  const bailianModel = process.env.DASHSCOPE_MODEL || 'qwen-plus';
  if (amapKey) amapSingleton.setKey(amapKey);
  return { amapKey, bailianKey, bailianModel };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Amap-Key, X-Bailian-Key'
  });
  res.end(body);
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return await new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function handleApiRequest(req, res, parsedUrl) {
  if (req.method === 'OPTIONS') {
    return sendJson(res, 200, { ok: true });
  }

  const pathname = parsedUrl.pathname;
  const cfg = getConfig(req.headers || {});

  try {
    // 1. 健康检查与高德 MCP 能力探测
    if (pathname === '/api/health' && req.method === 'GET') {
      const tools = cfg.amapKey ? await amapSingleton.listMcpTools().catch(() => []) : [];
      return sendJson(res, 200, {
        ok: true,
        amapConfigured: Boolean(cfg.amapKey),
        bailianConfigured: Boolean(cfg.bailianKey),
        model: cfg.bailianModel,
        mcpServer: 'https://mcp.amap.com/mcp',
        mcpToolsCount: tools.length,
        mcpTools: tools,
        telemetry: amapSingleton.getTelemetry(15)
      });
    }

    // 2. 高德 POI 输入实时联想
    if (pathname === '/api/tips' && req.method === 'GET') {
      if (!cfg.amapKey) return sendJson(res, 400, { ok: false, error: '未配置高德 API Key' });
      const keywords = parsedUrl.searchParams.get('keywords') || '';
      const city = parsedUrl.searchParams.get('city') || '上海';
      const tips = await amapSingleton.inputTips(keywords, city);
      return sendJson(res, 200, { ok: true, tips });
    }

    // 3. 端到端双人通勤空间博弈求解
    if (pathname === '/api/solve' && req.method === 'POST') {
      if (!cfg.amapKey) return sendJson(res, 400, { ok: false, error: '未配置高德 API Key' });
      const body = await readJsonBody(req);
      const solution = await solveDualCommute(amapSingleton, body);
      let aiBrief = '';
      if (body.includeAiBrief === true && cfg.bailianKey) {
        aiBrief = await generateRecommendationBrief(
          cfg.bailianKey,
          cfg.bailianModel,
          body.userPrompt || '',
          solution
        );
      }
      return sendJson(res, 200, {
        ok: true,
        solution,
        aiBrief
      });
    }

    // 3b. 异步生成百炼 AI 选房空间诊断点评（不阻塞首屏地图渲染）
    if (pathname === '/api/brief' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const aiBrief = await generateRecommendationBrief(
        cfg.bailianKey,
        cfg.bailianModel,
        body.userPrompt || '',
        body.solution || {}
      );
      return sendJson(res, 200, { ok: true, aiBrief });
    }

    // 4. 滑块/开关毫秒级动态重排评分（无需重复请求地图算路）
    if (pathname === '/api/rescore' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const { candidates = [], maxMinutes = 40, weights = DEFAULT_WEIGHTS, preferences = DEFAULT_PREFERENCES } = body;
      const rescored = scoreCandidates(candidates, Number(maxMinutes), weights, preferences);
      return sendJson(res, 200, {
        ok: true,
        candidates: rescored,
        weights,
        preferences
      });
    }

    // 5. 百炼大模型多轮自然语言空间博弈
    if (pathname === '/api/negotiate' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const { message = '', currentState = {}, currentSolution = null } = body;
      if (!message.trim()) {
        return sendJson(res, 400, { ok: false, error: '请输入自然语言偏好或博弈条件' });
      }

      const intent = await parseNegotiationIntent(
        cfg.bailianKey,
        cfg.bailianModel,
        message,
        currentState
      );

      const mergedWeights = { ...DEFAULT_WEIGHTS, ...(currentState.weights || {}), ...(intent.weights || {}) };
      const mergedPrefs = {
        ...DEFAULT_PREFERENCES,
        ...(currentState.preferences || {}),
        ...(intent.preferences || {})
      };
      const nextParams = {
        city: intent.updatedParams?.city || currentState.city || '上海',
        placeA: intent.updatedParams?.placeA || currentState.placeA || '漕河泾开发区',
        placeB: intent.updatedParams?.placeB || currentState.placeB || '陆家嘴',
        labelA: currentState.labelA || 'TA (伴侣/室友)',
        labelB: currentState.labelB || '我',
        modeA: intent.updatedParams?.modeA || currentState.modeA || 'transit',
        modeB: intent.updatedParams?.modeB || currentState.modeB || 'transit',
        maxMinutes: Number(intent.updatedParams?.maxMinutes || currentState.maxMinutes || 40),
        weights: mergedWeights,
        preferences: mergedPrefs
      };

      const paramChanged =
        nextParams.city !== currentState.city ||
        nextParams.placeA !== currentState.placeA ||
        nextParams.placeB !== currentState.placeB ||
        nextParams.modeA !== currentState.modeA ||
        nextParams.modeB !== currentState.modeB ||
        Number(nextParams.maxMinutes) !== Number(currentState.maxMinutes);

      let finalSolution;
      if (intent.needSpatialRescan || paramChanged || !currentSolution?.candidates?.length) {
        finalSolution = await solveDualCommute(amapSingleton, nextParams);
      } else {
        const rescored = scoreCandidates(
          currentSolution.candidates,
          nextParams.maxMinutes,
          mergedWeights,
          mergedPrefs
        );
        finalSolution = {
          ...currentSolution,
          weights: mergedWeights,
          preferences: mergedPrefs,
          candidates: rescored,
          telemetry: amapSingleton.getTelemetry(28)
        };
      }

      const aiBrief = await generateRecommendationBrief(
        cfg.bailianKey,
        cfg.bailianModel,
        message,
        finalSolution
      );

      return sendJson(res, 200, {
        ok: true,
        rescanned: Boolean(intent.needSpatialRescan || paramChanged),
        actionChips: intent.actionChips || ['空间博弈权重已更新'],
        nextParams,
        solution: finalSolution,
        aiBrief
      });
    }

    return sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${pathname}` });
  } catch (err) {
    console.error('[API Error]', err);
    return sendJson(res, 500, {
      ok: false,
      error: err.message || '空间计算服务异常，请稍后重试'
    });
  }
}

module.exports = { handleApiRequest };
