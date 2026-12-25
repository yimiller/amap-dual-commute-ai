/**
 * 高德开放平台双协议引擎：
 * 1) 高德官方 Streamable HTTP MCP Server (https://mcp.amap.com/mcp) - JSON-RPC 2.0
 * 2) 高德 Web服务 REST OpenAPI (https://restapi.amap.com/v3 & v4)
 * 内置：并发限流信号量 (防 QPS 超限)、内存 TTL 缓存、自动指数退避重试、实时调用监控日志
 */

class Semaphore {
  constructor(maxConcurrency = 3, minIntervalMs = 110) {
    this.max = maxConcurrency;
    this.minIntervalMs = minIntervalMs;
    this.active = 0;
    this.queue = [];
    this.lastLaunch = 0;
  }

  async acquire() {
    if (this.active >= this.max) {
      await new Promise((resolve) => this.queue.push(resolve));
    }
    this.active++;
    const now = Date.now();
    const wait = Math.max(0, this.lastLaunch + this.minIntervalMs - now);
    this.lastLaunch = now + wait;
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  release() {
    this.active--;
    if (this.queue.length > 0) {
      const next = this.queue.shift();
      next();
    }
  }

  async run(fn) {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}

class AmapClient {
  constructor(apiKey) {
    this.apiKey = apiKey;
    this.sem = new Semaphore(3, 120);
    this.cache = new Map();
    this.telemetry = [];
    this.mcpToolsCache = null;
    this.rpcId = 1;
  }

  setKey(apiKey) {
    if (apiKey && apiKey !== this.apiKey) {
      this.apiKey = apiKey;
      this.mcpToolsCache = null;
    }
  }

  recordLog(entry) {
    const item = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      ...entry
    };
    this.telemetry.unshift(item);
    if (this.telemetry.length > 60) {
      this.telemetry.length = 60;
    }
  }

  getTelemetry(limit = 25) {
    return this.telemetry.slice(0, limit);
  }

  getCached(key) {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return hit.value;
  }

  setCached(key, value, ttlMs = 10 * 60 * 1000) {
    this.cache.set(key, { value, expiresAt: Date.now() + ttlMs });
    if (this.cache.size > 500) {
      const firstKey = this.cache.keys().next().value;
      this.cache.delete(firstKey);
    }
  }

  async fetchWithRetry(url, options = {}, retries = 2) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 9500);
        try {
          const res = await fetch(url, { ...options, signal: controller.signal });
          clearTimeout(timer);
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          return await res.json();
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        lastErr = err;
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        }
      }
    }
    throw lastErr;
  }

  /**
   * 调用高德官方 MCP Server (https://mcp.amap.com/mcp)
   */
  async callMcp(method, params = {}, summaryLabel = '') {
    const cacheKey = `mcp:${method}:${JSON.stringify(params)}`;
    const cached = this.getCached(cacheKey);
    if (cached) {
      this.recordLog({
        protocol: '高德 MCP (Cache)',
        capability: params?.name || method,
        latencyMs: 1,
        status: 'OK',
        summary: summaryLabel || `${params?.name || method} 命中空间缓存`
      });
      return cached;
    }

    const t0 = Date.now();
    const result = await this.sem.run(async () => {
      const url = `https://mcp.amap.com/mcp?key=${encodeURIComponent(this.apiKey)}`;
      return await this.fetchWithRetry(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: this.rpcId++,
          method,
          params
        })
      });
    });

    const latencyMs = Date.now() - t0;
    const isErr = Boolean(result?.error || result?.result?.isError);
    this.recordLog({
      protocol: '高德 MCP Server',
      capability: params?.name || method,
      latencyMs,
      status: isErr ? 'WARN' : 'OK',
      summary: summaryLabel || `JSON-RPC 调用 ${params?.name || method}`
    });

    if (!isErr) {
      this.setCached(cacheKey, result);
    }
    return result;
  }

  async listMcpTools() {
    if (this.mcpToolsCache) return this.mcpToolsCache;
    const res = await this.callMcp('tools/list', {}, '探测高德官方 MCP Server 工具清单');
    const tools = res?.result?.tools || [];
    this.mcpToolsCache = tools.map((t) => ({ name: t.name, description: t.description }));
    return this.mcpToolsCache;
  }

  async callMcpTool(toolName, args, summaryLabel = '') {
    const res = await this.callMcp(
      'tools/call',
      { name: toolName, arguments: args },
      summaryLabel || `${toolName}(${Object.values(args).slice(0, 2).join(', ')})`
    );
    const text = res?.result?.content?.[0]?.text || '';
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  /**
   * 调用高德开放平台 REST Web 服务 API
   */
  async callRest(path, query = {}, capabilityName = '', summaryLabel = '') {
    const qs = new URLSearchParams({ ...query, key: this.apiKey }).toString();
    const cacheKey = `rest:${path}:${qs}`;
    const cached = this.getCached(cacheKey);
    if (cached) {
      this.recordLog({
        protocol: '高德 OpenAPI (Cache)',
        capability: capabilityName || path,
        latencyMs: 1,
        status: 'OK',
        summary: summaryLabel || `${capabilityName || path} 命中缓存`
      });
      return cached;
    }

    const t0 = Date.now();
    const data = await this.sem.run(async () => {
      const url = `https://restapi.amap.com${path}?${qs}`;
      const json = await this.fetchWithRetry(url);
      // 若偶发 QPS 限制，等待后重试一次
      if (json?.infocode === '10021' || json?.info === 'CUQPS_HAS_EXCEEDED_THE_LIMIT') {
        await new Promise((r) => setTimeout(r, 450));
        return await this.fetchWithRetry(url);
      }
      return json;
    });

    const latencyMs = Date.now() - t0;
    const ok = data?.status === '1' || data?.errcode === 0;
    this.recordLog({
      protocol: '高德 Web服务 API',
      capability: capabilityName || path,
      latencyMs,
      status: ok ? 'OK' : 'WARN',
      summary: summaryLabel || `${capabilityName || path}`
    });

    if (ok) {
      this.setCached(cacheKey, data);
    }
    return data;
  }

  /**
   * 解析办公地点名称 -> 精确 GCJ-02 坐标 (优先使用高德 MCP maps_text_search + maps_geo 双保险)
   */
  async resolvePlace(placeText, city = '上海') {
    const cleanCity = (city || '上海').trim();
    // 1. 先通过高德 MCP maps_text_search 获取最精准的地标/写字楼/地铁站 POI
    try {
      const mcpSearch = await this.callMcpTool(
        'maps_text_search',
        { keywords: placeText, city: cleanCity, citylimit: true },
        `MCP定位地点: ${cleanCity} · ${placeText}`
      );
      const firstPoi = mcpSearch?.pois?.[0];
      if (firstPoi?.id) {
        // 用 REST place/detail 或 text 搜索补全精确坐标（MCP text_search有时只返id/address或含location）
        if (firstPoi.location && firstPoi.location.includes(',')) {
          const [lon, lat] = firstPoi.location.split(',').map(Number);
          return {
            name: firstPoi.name || placeText,
            address: firstPoi.address || cleanCity,
            lon,
            lat,
            poiId: firstPoi.id,
            city: cleanCity
          };
        }
      }
    } catch {
      // fallback below
    }

    // 2. 高德 REST POI 关键字检索获取精确坐标与 POI ID
    const poiRes = await this.callRest(
      '/v3/place/text',
      { keywords: placeText, city: cleanCity, citylimit: 'true', offset: '3', page: '1' },
      'v3/place/text',
      `POI精准坐标解析: ${placeText}`
    );
    if (poiRes?.pois?.length > 0) {
      const p = poiRes.pois[0];
      const [lon, lat] = p.location.split(',').map(Number);
      return {
        name: p.name || placeText,
        address: Array.isArray(p.address) ? p.adname || cleanCity : p.address || p.adname || cleanCity,
        lon,
        lat,
        poiId: p.id,
        adname: p.adname || '',
        city: p.cityname || cleanCity
      };
    }

    // 3. 兜底：高德 MCP maps_geo 结构化地理编码
    const geo = await this.callMcpTool(
      'maps_geo',
      { address: placeText, city: cleanCity },
      `MCP地理编码: ${placeText}`
    );
    const g = geo?.results?.[0];
    if (g?.location) {
      const [lon, lat] = g.location.split(',').map(Number);
      return {
        name: placeText,
        address: `${g.district || ''}${placeText}`,
        lon,
        lat,
        poiId: 'B00155Q56Z',
        adname: g.district || '',
        city: g.city || cleanCity
      };
    }

    throw new Error(`未能解析地点“${placeText}”，请输入更具体的地标或写字楼名称`);
  }

  /**
   * 实时输入联想 (Autocomplete)
   */
  async inputTips(keywords, city = '上海') {
    if (!keywords || !keywords.trim()) return [];
    const data = await this.callRest(
      '/v3/assistant/inputtips',
      { keywords: keywords.trim(), city, datatype: 'poi' },
      'v3/assistant/inputtips',
      `输入联想: ${keywords}`
    );
    return (data?.tips || [])
      .filter((t) => t.location && typeof t.location === 'string' && t.location.includes(','))
      .slice(0, 6)
      .map((t) => {
        const [lon, lat] = t.location.split(',').map(Number);
        return {
          id: t.id,
          name: t.name,
          district: t.district || '',
          address: Array.isArray(t.address) ? '' : t.address || '',
          lon,
          lat
        };
      });
  }

  /**
   * 批量路网距离与耗时矩阵 (单次支持最多24个起点 -> 1个终点)
   * type: 1=驾车路网耗时, 3=步行/慢行路网距离
   */
  async batchRoadMatrix(points, destLon, destLat, type = '1', label = '') {
    const origins = points.map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join('|');
    const dest = `${destLon.toFixed(5)},${destLat.toFixed(5)}`;
    const data = await this.callRest(
      '/v3/distance',
      { origins, destination: dest, type: String(type) },
      'v3/distance',
      label || `批量路网等时矩阵 (${points.length}锚点)`
    );
    return data?.results || [];
  }

  /**
   * 门到门真实路径规划（提取精确耗时、换乘/红绿灯详情 + 完整地图轨迹坐标串 polyline）
   */
  async planCommuteRoute(originLon, originLat, destLon, destLat, mode = 'transit', city = '上海', label = '') {
    const origin = `${originLon.toFixed(6)},${originLat.toFixed(6)}`;
    const destination = `${destLon.toFixed(6)},${destLat.toFixed(6)}`;

    if (mode === 'driving') {
      const data = await this.callRest(
        '/v3/direction/driving',
        { origin, destination, strategy: '0', extensions: 'all' },
        'v3/direction/driving',
        label || '驾车通勤算路'
      );
      const path = data?.route?.paths?.[0];
      if (!path) return null;
      const coords = [];
      for (const step of path.steps || []) {
        if (step.polyline) {
          for (const pair of step.polyline.split(';')) {
            const [lon, lat] = pair.split(',').map(Number);
            if (!Number.isNaN(lon) && !Number.isNaN(lat)) coords.push([lat, lon]);
          }
        }
      }
      const mins = Math.max(4, Math.round(Number(path.duration || 0) / 60));
      const km = +(Number(path.distance || 0) / 1000).toFixed(1);
      const lights = Number(path.traffic_lights || 0);
      return {
        mode: 'driving',
        modeLabel: '驾车',
        minutes: mins,
        distanceKm: km,
        transfers: 0,
        walkingMeters: 150,
        trafficLights: lights,
        summary: `全程 ${km}km · 约 ${lights} 个红绿灯`,
        lines: ['城市道路/快速路'],
        polyline: this.downsamplePolyline(coords, 140)
      };
    }

    if (mode === 'bicycling') {
      const data = await this.callRest(
        '/v4/direction/bicycling',
        { origin, destination },
        'v4/direction/bicycling',
        label || '骑行通勤算路'
      );
      const path = data?.data?.paths?.[0];
      if (!path) return null;
      const coords = [];
      for (const step of path.steps || []) {
        if (step.polyline) {
          for (const pair of step.polyline.split(';')) {
            const [lon, lat] = pair.split(',').map(Number);
            if (!Number.isNaN(lon) && !Number.isNaN(lat)) coords.push([lat, lon]);
          }
        }
      }
      const mins = Math.max(4, Math.round(Number(path.duration || 0) / 60));
      const km = +(Number(path.distance || 0) / 1000).toFixed(1);
      return {
        mode: 'bicycling',
        modeLabel: '骑行/电驴',
        minutes: mins,
        distanceKm: km,
        transfers: 0,
        walkingMeters: 0,
        trafficLights: 0,
        summary: `慢行骑行 ${km}km · 零换乘直达`,
        lines: ['非机动车道骑行'],
        polyline: this.downsamplePolyline(coords, 120)
      };
    }

    // 默认：公共交通（地铁+公交综合规划）
    const data = await this.callRest(
      '/v3/direction/transit/integrated',
      { origin, destination, city, cityd: city, strategy: '0' },
      'v3/direction/transit',
      label || '地铁/公交综合算路'
    );
    const transit = data?.route?.transits?.[0];
    if (!transit) {
      // 若距离极近无需坐地铁，降级为骑行/步行估算
      const fallbackDistKm =
        Math.hypot((destLon - originLon) * 95, (destLat - originLat) * 111);
      const estMin = Math.max(6, Math.round(fallbackDistKm * 4.5));
      return {
        mode: 'transit',
        modeLabel: '地铁/公交',
        minutes: estMin,
        distanceKm: +fallbackDistKm.toFixed(1),
        transfers: 0,
        walkingMeters: Math.round(fallbackDistKm * 600),
        trafficLights: 0,
        summary: `近距步行/短驳约 ${fallbackDistKm.toFixed(1)}km`,
        lines: ['步行/社区短驳'],
        polyline: [
          [originLat, originLon],
          [destLat, destLon]
        ]
      };
    }

    const coords = [];
    const lineNames = [];
    let railSegments = 0;

    for (const seg of transit.segments || []) {
      if (seg.walking?.steps) {
        for (const s of seg.walking.steps) {
          if (s.polyline) {
            for (const pair of s.polyline.split(';')) {
              const [lon, lat] = pair.split(',').map(Number);
              if (!Number.isNaN(lon) && !Number.isNaN(lat)) coords.push([lat, lon]);
            }
          }
        }
      }
      const busline = seg.bus?.buslines?.[0];
      if (busline) {
        railSegments++;
        const shortName = String(busline.name || '').split('(')[0].trim();
        if (shortName && !lineNames.includes(shortName)) lineNames.push(shortName);
        if (busline.polyline) {
          for (const pair of busline.polyline.split(';')) {
            const [lon, lat] = pair.split(',').map(Number);
            if (!Number.isNaN(lon) && !Number.isNaN(lat)) coords.push([lat, lon]);
          }
        }
      }
    }

    const mins = Math.max(6, Math.round(Number(transit.duration || 0) / 60));
    const walkM = Math.round(Number(transit.walking_distance || 0));
    const transfers = Math.max(0, railSegments - 1);
    const km = +(Number(transit.distance || data?.route?.distance || 0) / 1000).toFixed(1);

    return {
      mode: 'transit',
      modeLabel: '地铁/公交',
      minutes: mins,
      distanceKm: km,
      transfers,
      walkingMeters: walkM,
      trafficLights: 0,
      summary:
        lineNames.length > 0
          ? `${lineNames.slice(0, 2).join(' → ')} (${transfers === 0 ? '直达免换乘' : `换乘${transfers}次`} · 步行${walkM}m)`
          : `公共交通 ${km}km · 步行${walkM}m`,
      lines: lineNames,
      polyline:
        coords.length >= 2
          ? this.downsamplePolyline(coords, 140)
          : [
              [originLat, originLon],
              [destLat, destLon]
            ]
    };
  }

  downsamplePolyline(coords, maxPts = 140) {
    if (!coords || coords.length <= maxPts) return coords;
    const step = (coords.length - 1) / (maxPts - 1);
    const out = [];
    for (let i = 0; i < maxPts; i++) {
      out.push(coords[Math.round(i * step)]);
    }
    return out;
  }
}

module.exports = { AmapClient };
