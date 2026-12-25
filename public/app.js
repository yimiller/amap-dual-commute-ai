/* global L, turf, echarts, qrcode */

const PRESETS = {
  shanghai: {
    city: '上海',
    labelA: 'TA (女友/伴侣)',
    placeA: '腾讯大厦(漕河泾)',
    modeA: 'transit',
    labelB: '我',
    placeB: '上海中心大厦(陆家嘴)',
    modeB: 'transit',
    maxMinutes: 40
  },
  beijing: {
    city: '北京',
    labelA: 'TA (伴侣)',
    placeA: '中关村软件园',
    modeA: 'transit',
    labelB: '我',
    placeB: '国贸大厦',
    modeB: 'transit',
    maxMinutes: 45
  },
  hangzhou: {
    city: '杭州',
    labelA: 'TA (伴侣)',
    placeA: '欧美金融城(未来科技城)',
    modeA: 'transit',
    labelB: '我',
    placeB: '网易大厦(滨江)',
    modeB: 'driving',
    maxMinutes: 45
  },
  shenzhen: {
    city: '深圳',
    labelA: 'TA (室友)',
    placeA: '深圳湾科技生态园',
    modeA: 'transit',
    labelB: '我',
    placeB: '平安金融中心(福田)',
    modeB: 'transit',
    maxMinutes: 40
  }
};

const state = {
  city: '上海',
  labelA: 'TA (女友/伴侣)',
  placeA: '腾讯大厦(漕河泾)',
  modeA: 'transit',
  labelB: '我',
  placeB: '上海中心大厦(陆家嘴)',
  modeB: 'transit',
  maxMinutes: 40,
  weights: { efficiency: 35, fairness: 25, life: 20, quiet: 10, traffic: 10 },
  preferences: {
    biasA: 0,
    avoidOverpass: false,
    preferSubwayNear: false,
    preferGymMarket: false,
    maxTransfersA: null,
    maxTransfersB: null
  },
  solution: null,
  selectedId: null,
  mcpTools: []
};

// ======================== 地图初始化 (高德官方 GCJ-02 瓦片) ========================
const mapEl = document.getElementById('map');
mapEl.classList.add('amap-dark-tiles');

const map = L.map('map', {
  center: [31.205, 121.455],
  zoom: 12,
  zoomControl: false
});
L.control.zoom({ position: 'bottomright' }).addTo(map);

// 高德标准矢量瓦片 (GCJ-02 零偏移)
const amapVectorLayer = L.tileLayer(
  'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=2&style=8&x={x}&y={y}&z={z}',
  {
    subdomains: ['1', '2', '3', '4'],
    maxZoom: 18,
    attribution: '© 高德地图 Amap MCP & 千舆空间智能'
  }
).addTo(map);

// 高德卫星影像 + 路网注记混合图层
const amapSatGroup = L.layerGroup([
  L.tileLayer('https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}', {
    subdomains: ['1', '2', '3', '4'],
    maxZoom: 18
  }),
  L.tileLayer('https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}', {
    subdomains: ['1', '2', '3', '4'],
    maxZoom: 18
  })
]);

const layerGroups = {
  isochrones: L.layerGroup().addTo(map),
  qianyuGrid: L.layerGroup(),
  routes: L.layerGroup().addTo(map),
  markers: L.layerGroup().addTo(map)
};

// 底图风格切换
document.querySelectorAll('.bm-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.bm-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const st = btn.dataset.style;
    if (st === 'sat') {
      mapEl.classList.remove('amap-dark-tiles');
      if (map.hasLayer(amapVectorLayer)) map.removeLayer(amapVectorLayer);
      if (!map.hasLayer(amapSatGroup)) map.addLayer(amapSatGroup);
    } else {
      if (map.hasLayer(amapSatGroup)) map.removeLayer(amapSatGroup);
      if (!map.hasLayer(amapVectorLayer)) map.addLayer(amapVectorLayer);
      if (st === 'dark') mapEl.classList.add('amap-dark-tiles');
      else mapEl.classList.remove('amap-dark-tiles');
    }
  });
});

document.getElementById('toggleIsochrone').addEventListener('change', (e) => {
  if (e.target.checked) map.addLayer(layerGroups.isochrones);
  else map.removeLayer(layerGroups.isochrones);
});

document.getElementById('toggleRoutes').addEventListener('change', (e) => {
  if (e.target.checked) map.addLayer(layerGroups.routes);
  else map.removeLayer(layerGroups.routes);
});

document.getElementById('toggleQianyuGrid').addEventListener('change', (e) => {
  if (e.target.checked) map.addLayer(layerGroups.qianyuGrid);
  else map.removeLayer(layerGroups.qianyuGrid);
});

// ======================== ECharts 五维雷达图 ========================
const radarChart = echarts.init(document.getElementById('radarChart'));
window.addEventListener('resize', () => radarChart.resize());

function updateRadarChart(selectedCand, top1Cand) {
  if (!selectedCand) return;
  const s = selectedCand.scores;
  const t = top1Cand ? top1Cand.scores : s;

  const seriesData = [
    {
      value: [s.efficiencyScore, s.fairnessScore, s.lifeScore, s.quietScore, s.trafficScore],
      name: `当前选中：${selectedCand.name}`,
      areaStyle: { color: 'rgba(16, 185, 129, 0.30)' },
      lineStyle: { color: '#10b981', width: 2 },
      itemStyle: { color: '#34d399' }
    }
  ];

  if (top1Cand && top1Cand.id !== selectedCand.id) {
    seriesData.push({
      value: [t.efficiencyScore, t.fairnessScore, t.lifeScore, t.quietScore, t.trafficScore],
      name: `榜首基准：${top1Cand.name}`,
      areaStyle: { color: 'rgba(59, 130, 246, 0.14)' },
      lineStyle: { color: '#60a5fa', width: 1.5, type: 'dashed' },
      itemStyle: { color: '#60a5fa' }
    });
  }

  radarChart.setOption({
    tooltip: { trigger: 'item' },
    legend: {
      bottom: 0,
      textStyle: { color: '#cbd5e1', fontSize: 11 }
    },
    radar: {
      radius: '62%',
      center: ['50%', '46%'],
      indicator: [
        { name: '通勤效率', max: 100 },
        { name: '双人公平', max: 100 },
        { name: '生活配套', max: 100 },
        { name: '安静避高架', max: 100 },
        { name: '千舆抗堵', max: 100 }
      ],
      axisName: { color: '#93c5fd', fontSize: 11 },
      splitArea: { areaStyle: { color: ['rgba(30,41,59,0.35)', 'rgba(15,23,42,0.55)'] } },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.2)' } },
      axisLine: { lineStyle: { color: 'rgba(148,163,184,0.2)' } }
    },
    series: [{ type: 'radar', data: seriesData }]
  });
}

// ======================== 渲染地图图层与候选列表 ========================
function formatMarkdownBold(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br/>');
}

function renderSolutionOnMap(sol, fitBounds = true) {
  layerGroups.isochrones.clearLayers();
  layerGroups.qianyuGrid.clearLayers();
  layerGroups.markers.clearLayers();

  const wpA = sol.workplaces.personA;
  const wpB = sol.workplaces.personB;

  document.getElementById('legendLabelA').textContent = `${wpA.label} ${sol.meta.maxMinutes}min等时圈`;
  document.getElementById('legendLabelB').textContent = `${wpB.label} ${sol.meta.maxMinutes}min等时圈`;

  // 1. 绘制双人等时圈 + Turf.js 精确求交集多边形
  const geoA = sol.isochrones.personA.geojson;
  const geoB = sol.isochrones.personB.geojson;

  const polyLayerA = L.geoJSON(geoA, {
    style: {
      color: '#60a5fa',
      weight: 2,
      dashArray: '6, 5',
      fillColor: '#3b82f6',
      fillOpacity: 0.14
    }
  }).addTo(layerGroups.isochrones);

  const polyLayerB = L.geoJSON(geoB, {
    style: {
      color: '#fb923c',
      weight: 2,
      dashArray: '6, 5',
      fillColor: '#f97316',
      fillOpacity: 0.14
    }
  }).addTo(layerGroups.isochrones);

  let interAreaKm2 = 0;
  try {
    const inter = turf.intersect(geoA, geoB);
    if (inter) {
      interAreaKm2 = +(turf.area(inter) / 1e6).toFixed(1);
      L.geoJSON(inter, {
        style: {
          color: '#34d399',
          weight: 3,
          fillColor: '#10b981',
          fillOpacity: 0.32
        }
      })
        .bindTooltip(`🟢 双人${sol.meta.maxMinutes}分钟黄金交集居住带 (${interAreaKm2} km²)`, {
          sticky: true
        })
        .addTo(layerGroups.isochrones);
    }
  } catch (e) {
    console.warn('Turf intersect fallback:', e);
  }

  // 更新底部 HUD
  document.getElementById('hudDist').textContent = `${sol.meta.directDistKm} km`;
  document.getElementById('hudArea').textContent =
    interAreaKm2 > 0 ? `${interAreaKm2} km²` : '折中走廊最优带';
  document.getElementById('hudTraffic').textContent =
    `${sol.meta.trafficOverview.expedite} (${sol.meta.trafficOverview.description})`;
  document.getElementById('hudWeather').textContent = sol.meta.weatherBrief;

  // 2. 绘制高德千舆客流×车流空间活力热力网格
  for (const cell of sol.qianyuGrid || []) {
    const v = cell.compositeVitality;
    const fillColor = v >= 85 ? '#10b981' : v >= 76 ? '#3b82f6' : '#f59e0b';
    L.rectangle(cell.bounds, {
      color: fillColor,
      weight: 1,
      fillColor,
      fillOpacity: 0.22
    })
      .bindTooltip(
        `<b>高德千舆空间活力网格</b><br/>商圈客流活力指数：<b>${cell.crowdIndex}</b><br/>高峰车流压力指数：<b>${cell.vehicleFlowIndex}</b><br/>职住综合推荐度：<b>${v}</b>`,
        { sticky: true }
      )
      .addTo(layerGroups.qianyuGrid);
  }

  // 3. 绘制双人工作地点地标
  L.marker([wpA.lat, wpA.lon], {
    icon: L.divIcon({
      className: '',
      html: `<div class="work-marker a">🏢 ${wpA.label} · ${wpA.name}</div>`,
      iconAnchor: [65, 16]
    })
  }).addTo(layerGroups.markers);

  L.marker([wpB.lat, wpB.lon], {
    icon: L.divIcon({
      className: '',
      html: `<div class="work-marker b">🏢 ${wpB.label} · ${wpB.name}</div>`,
      iconAnchor: [65, 16]
    })
  }).addTo(layerGroups.markers);

  // 4. 绘制候选小区气泡与列表
  if (!state.selectedId || !sol.candidates.some((c) => c.id === state.selectedId)) {
    state.selectedId = sol.candidates[0]?.id || null;
  }
  renderCandidatesAndRoutes(sol);

  if (fitBounds) {
    const group = L.featureGroup([polyLayerA, polyLayerB]);
    map.fitBounds(group.getBounds().pad(0.08));
  }

  // 更新监控台徽标
  updateTelemetryModal(sol.telemetry || []);
  updateAmapQrModal(sol.meta);
}

function renderCandidatesAndRoutes(sol) {
  // 清理旧小区气泡（保留前两个公司marker）
  layerGroups.markers.clearLayers();
  const wpA = sol.workplaces.personA;
  const wpB = sol.workplaces.personB;

  L.marker([wpA.lat, wpA.lon], {
    icon: L.divIcon({
      className: '',
      html: `<div class="work-marker a">🏢 ${wpA.label} · ${wpA.name}</div>`,
      iconAnchor: [65, 16]
    }),
    zIndexOffset: 900
  }).addTo(layerGroups.markers);

  L.marker([wpB.lat, wpB.lon], {
    icon: L.divIcon({
      className: '',
      html: `<div class="work-marker b">🏢 ${wpB.label} · ${wpB.name}</div>`,
      iconAnchor: [65, 16]
    }),
    zIndexOffset: 900
  }).addTo(layerGroups.markers);

  const listEl = document.getElementById('candidateList');
  listEl.innerHTML = '';

  const top1 = sol.candidates[0];
  let activeCand = top1;

  sol.candidates.forEach((cand) => {
    const isSelected = cand.id === state.selectedId;
    if (isSelected) activeCand = cand;

    // 地图气泡
    const warnIcon = cand.amenities.overpassNear ? '⚠️' : '';
    const crown = cand.rank === 1 ? '👑' : `#${cand.rank}`;
    const marker = L.marker([cand.lat, cand.lon], {
      icon: L.divIcon({
        className: '',
        html: `<div class="comm-bubble ${cand.rank === 1 ? 'top1' : ''} ${isSelected ? 'active' : ''}">
          <span>${crown} ${cand.name}${warnIcon}</span>
          <span class="score-pill">${cand.scores.finalScore}分</span>
        </div>`,
        iconAnchor: [70, 16]
      }),
      zIndexOffset: isSelected ? 1200 : 1000 - cand.rank * 10
    }).addTo(layerGroups.markers);

    marker.on('click', () => {
      state.selectedId = cand.id;
      renderCandidatesAndRoutes(state.solution);
    });

    // 右栏排行榜卡片
    const card = document.createElement('div');
    card.className = `cand-card ${isSelected ? 'selected' : ''}`;
    card.innerHTML = `
      <div class="cand-top">
        <div class="cand-title-wrap">
          <span class="rank-badge ${cand.rank === 1 ? 'r1' : ''}">${cand.rank}</span>
          <div>
            <div class="cand-name">${cand.name}</div>
            <div class="cand-area">${cand.district}${cand.businessArea ? ' · ' + cand.businessArea : ''} | ${cand.qianyu.zoneName}</div>
          </div>
        </div>
        <div class="cand-score">${cand.scores.finalScore}<small>分</small></div>
      </div>

      <div class="commute-dual-grid">
        <div class="commute-box a">
          <div class="c-time">🔵 ${wpA.label}: ${cand.commuteA.minutes} 分钟</div>
          <div class="c-desc" title="${cand.commuteA.summary}">${cand.commuteA.summary}</div>
        </div>
        <div class="commute-box b">
          <div class="c-time">🟠 ${wpB.label}: ${cand.commuteB.minutes} 分钟</div>
          <div class="c-desc" title="${cand.commuteB.summary}">${cand.commuteB.summary}</div>
        </div>
      </div>

      <div class="tag-row">
        ${cand.tags.map((t) => `<span class="tag-good">${t}</span>`).join('')}
        <span class="tag-qianyu">千舆活力 ${cand.qianyu.crowdVitality} · 畅通 ${cand.qianyu.expediteRate}</span>
        ${cand.warnings.map((w) => `<span class="tag-warn">⚠️ ${w}</span>`).join('')}
      </div>
    `;
    card.addEventListener('click', () => {
      state.selectedId = cand.id;
      renderCandidatesAndRoutes(state.solution);
      map.panTo([cand.lat, cand.lon], { animate: true });
    });
    listEl.appendChild(card);
  });

  // 绘制当前选中小区的双人真实通勤路线
  layerGroups.routes.clearLayers();
  if (activeCand) {
    if (activeCand.commuteA?.polyline?.length >= 2) {
      L.polyline(activeCand.commuteA.polyline, {
        color: '#60a5fa',
        weight: 5,
        opacity: 0.9
      })
        .bindTooltip(`${wpA.label}通勤路线: ${activeCand.commuteA.minutes}分钟 (${activeCand.commuteA.summary})`)
        .addTo(layerGroups.routes);
    }
    if (activeCand.commuteB?.polyline?.length >= 2) {
      L.polyline(activeCand.commuteB.polyline, {
        color: '#fb923c',
        weight: 5,
        opacity: 0.9
      })
        .bindTooltip(`${wpB.label}通勤路线: ${activeCand.commuteB.minutes}分钟 (${activeCand.commuteB.summary})`)
        .addTo(layerGroups.routes);
    }
    updateRadarChart(activeCand, top1);
  }
}

// ======================== API 交互逻辑 ========================
function setLoading(loading, text = '') {
  const overlay = document.getElementById('loadingOverlay');
  const solveBtn = document.getElementById('solveBtn');
  if (text) document.getElementById('loadingText').textContent = text;
  if (loading) {
    overlay.classList.remove('hidden');
    solveBtn.disabled = true;
  } else {
    overlay.classList.add('hidden');
    solveBtn.disabled = false;
  }
}

function appendChatMessage(role, htmlText, actionChips = []) {
  const box = document.getElementById('chatHistory');
  const div = document.createElement('div');
  div.className = `chat-msg ${role}`;
  const chipsHtml =
    actionChips.length > 0
      ? `<div class="action-chips-wrap">${actionChips.map((c) => `<span class="action-chip">⚙ ${c}</span>`).join('')}</div>`
      : '';
  div.innerHTML =
    role === 'ai'
      ? `<div class="msg-role">🤖 空间博弈 AI 顾问</div>${chipsHtml}<div class="msg-text">${htmlText}</div>`
      : `<div class="msg-text">${htmlText}</div>`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

function syncUiFromState() {
  document.getElementById('cityInput').value = state.city;
  document.getElementById('labelAInput').value = state.labelA;
  document.getElementById('placeAInput').value = state.placeA;
  document.getElementById('labelBInput').value = state.labelB;
  document.getElementById('placeBInput').value = state.placeB;
  document.getElementById('maxMinSlider').value = state.maxMinutes;
  document.getElementById('maxMinDisplay').textContent = `${state.maxMinutes} 分钟`;

  document.querySelectorAll('.mode-pills[data-target="modeA"] .mode-pill').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === state.modeA);
  });
  document.querySelectorAll('.mode-pills[data-target="modeB"] .mode-pill').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === state.modeB);
  });

  // 同步权重滑块
  const mapIds = {
    efficiency: 'valW_eff',
    fairness: 'valW_fair',
    life: 'valW_life',
    quiet: 'valW_quiet',
    traffic: 'valW_traffic'
  };
  document.querySelectorAll('.w-slider').forEach((sl) => {
    const k = sl.dataset.w;
    if (state.weights[k] !== undefined) {
      sl.value = Math.round(state.weights[k]);
      document.getElementById(mapIds[k]).textContent = Math.round(state.weights[k]);
    }
  });
  const biasVal = Math.round((state.preferences.biasA || 0) * 100);
  document.getElementById('biasSlider').value = biasVal;
  document.getElementById('valBias').textContent =
    biasVal < -4 ? `照顾TA (+${Math.round(Math.abs(biasVal) * 0.34)}min)` : biasVal > 4 ? `照顾我 (+${Math.round(biasVal * 0.34)}min)` : '绝对均衡';
  document.getElementById('avoidOverpassCheck').checked = Boolean(state.preferences.avoidOverpass);
}

async function runSolve(userPrompt = '') {
  state.city = document.getElementById('cityInput').value.trim() || '上海';
  state.labelA = document.getElementById('labelAInput').value.trim() || 'TA';
  state.placeA = document.getElementById('placeAInput').value.trim();
  state.labelB = document.getElementById('labelBInput').value.trim() || '我';
  state.placeB = document.getElementById('placeBInput').value.trim();
  state.maxMinutes = Number(document.getElementById('maxMinSlider').value || 40);

  setLoading(true, `正在通过高德 MCP + 路网矩阵求解【${state.placeA} × ${state.placeB}】双人等时交集...`);
  try {
    const res = await fetch('/api/solve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        city: state.city,
        placeA: state.placeA,
        placeB: state.placeB,
        labelA: state.labelA,
        labelB: state.labelB,
        modeA: state.modeA,
        modeB: state.modeB,
        maxMinutes: state.maxMinutes,
        weights: state.weights,
        preferences: state.preferences,
        userPrompt
      })
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '求解失败');

    state.solution = data.solution;
    state.selectedId = data.solution.candidates[0]?.id || null;
    renderSolutionOnMap(data.solution, true);
    setLoading(false);

    // 地图秒出后，异步请求百炼 Qwen-Plus 生成选房博弈点评
    fetch('/api/brief', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ solution: data.solution, userPrompt })
    })
      .then((r) => r.json())
      .then((b) => {
        if (b.ok && b.aiBrief) {
          appendChatMessage('ai', formatMarkdownBold(b.aiBrief), [
            `${state.city}双圈交集求解完成`,
            `TOD枢纽召回 Top ${data.solution.candidates.length} 小区`
          ]);
        }
      })
      .catch(() => {});
  } catch (err) {
    appendChatMessage('ai', `⚠️ 求解遇到问题：${err.message}`);
  } finally {
    setLoading(false);
  }
}

async function runNegotiate(message) {
  if (!message || !message.trim()) return;
  appendChatMessage('user', formatMarkdownBold(message));
  document.getElementById('chatInput').value = '';

  setLoading(true, '百炼 Qwen-Plus 正在解析空间博弈偏好并联动高德重算...');
  try {
    const res = await fetch('/api/negotiate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        currentState: {
          city: state.city,
          placeA: state.placeA,
          placeB: state.placeB,
          labelA: state.labelA,
          labelB: state.labelB,
          modeA: state.modeA,
          modeB: state.modeB,
          maxMinutes: state.maxMinutes,
          weights: state.weights,
          preferences: state.preferences
        },
        currentSolution: state.solution
      })
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '博弈推演失败');

    if (data.nextParams) {
      Object.assign(state, {
        city: data.nextParams.city,
        placeA: data.nextParams.placeA,
        placeB: data.nextParams.placeB,
        modeA: data.nextParams.modeA,
        modeB: data.nextParams.modeB,
        maxMinutes: data.nextParams.maxMinutes,
        weights: data.nextParams.weights,
        preferences: data.nextParams.preferences
      });
      syncUiFromState();
    }

    state.solution = data.solution;
    state.selectedId = data.solution.candidates[0]?.id || null;
    renderSolutionOnMap(data.solution, Boolean(data.rescanned));

    appendChatMessage('ai', formatMarkdownBold(data.aiBrief), data.actionChips || []);
  } catch (err) {
    appendChatMessage('ai', `⚠️ 博弈推演异常：${err.message}`);
  } finally {
    setLoading(false);
  }
}

// 毫秒级手动滑块重排
let rescoreTimer = null;
function triggerInstantRescore() {
  if (!state.solution?.candidates?.length) return;
  const w = {};
  document.querySelectorAll('.w-slider').forEach((sl) => {
    w[sl.dataset.w] = Number(sl.value);
  });
  state.weights = w;
  const biasRaw = Number(document.getElementById('biasSlider').value || 0);
  state.preferences.biasA = +(biasRaw / 100).toFixed(2);
  state.preferences.avoidOverpass = document.getElementById('avoidOverpassCheck').checked;
  syncUiFromState();

  clearTimeout(rescoreTimer);
  rescoreTimer = setTimeout(async () => {
    const res = await fetch('/api/rescore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        candidates: state.solution.candidates,
        maxMinutes: state.maxMinutes,
        weights: state.weights,
        preferences: state.preferences
      })
    });
    const data = await res.json();
    if (data.ok) {
      state.solution.candidates = data.candidates;
      state.selectedId = data.candidates[0]?.id || state.selectedId;
      renderCandidatesAndRoutes(state.solution);
    }
  }, 40);
}

// ======================== 弹窗：高德App二维码 & 监控台 ========================
function updateAmapQrModal(meta) {
  const qrBox = document.getElementById('qrcodeBox');
  const pLink = document.getElementById('personalMapLink');
  const tLink = document.getElementById('taxiLink');

  const uri = meta?.personalMapUri || 'https://ditu.amap.com/';
  pLink.href = uri;
  tLink.href = meta?.taxiUri || 'https://ditu.amap.com/';

  try {
    const qr = qrcode(0, 'M');
    qr.addData(uri);
    qr.make();
    qrBox.innerHTML = qr.createImgTag(4, 0);
  } catch {
    qrBox.innerHTML = '<span style="color:#0f172a;font-size:12px;">已生成高德URI</span>';
  }
}

function updateTelemetryModal(logs = []) {
  document.getElementById('telemetryCount').textContent = logs.length;
  const tbody = document.getElementById('telemetryBody');
  tbody.innerHTML = logs
    .map(
      (item) => `
      <tr>
        <td>${item.time}</td>
        <td><span class="cap-chip">${item.protocol}</span></td>
        <td><code>${item.capability}</code></td>
        <td>${item.latencyMs} ms</td>
        <td style="color:${item.status === 'OK' ? '#34d399' : '#fbbf24'}">${item.status}</td>
        <td>${item.summary}</td>
      </tr>
    `
    )
    .join('');
}

// ======================== 输入联想 Autocomplete ========================
function bindAutocomplete(inputId, dropdownId) {
  const input = document.getElementById(inputId);
  const box = document.getElementById(dropdownId);
  let timer = null;

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const kw = input.value.trim();
    if (kw.length < 2) {
      box.classList.add('hidden');
      return;
    }
    timer = setTimeout(async () => {
      try {
        const city = document.getElementById('cityInput').value.trim() || '上海';
        const res = await fetch(
          `/api/tips?keywords=${encodeURIComponent(kw)}&city=${encodeURIComponent(city)}`
        );
        const data = await res.json();
        if (!data.ok || !data.tips?.length) {
          box.classList.add('hidden');
          return;
        }
        box.innerHTML = data.tips
          .map(
            (t) => `<div class="tip-item" data-name="${t.name}">
              <div>${t.name}</div>
              <div class="tip-sub">${t.district} ${t.address}</div>
            </div>`
          )
          .join('');
        box.classList.remove('hidden');
        box.querySelectorAll('.tip-item').forEach((el) => {
          el.addEventListener('click', () => {
            input.value = el.dataset.name;
            box.classList.add('hidden');
          });
        });
      } catch {
        box.classList.add('hidden');
      }
    }, 260);
  });

  document.addEventListener('click', (e) => {
    if (!input.contains(e.target) && !box.contains(e.target)) {
      box.classList.add('hidden');
    }
  });
}

// ======================== 事件绑定与启动 ========================
document.querySelectorAll('.mode-pills').forEach((group) => {
  const target = group.dataset.target;
  group.querySelectorAll('.mode-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      group.querySelectorAll('.mode-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state[target] = btn.dataset.mode;
    });
  });
});

document.getElementById('maxMinSlider').addEventListener('input', (e) => {
  state.maxMinutes = Number(e.target.value);
  document.getElementById('maxMinDisplay').textContent = `${state.maxMinutes} 分钟`;
});

document.getElementById('solveBtn').addEventListener('click', () => runSolve());

document.getElementById('sendChatBtn').addEventListener('click', () => {
  runNegotiate(document.getElementById('chatInput').value);
});

document.getElementById('chatInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') runNegotiate(e.target.value);
});

document.querySelectorAll('.prompt-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    runNegotiate(chip.dataset.prompt);
  });
});

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const p = PRESETS[btn.dataset.preset];
    if (!p) return;
    Object.assign(state, p, {
      weights: { efficiency: 35, fairness: 25, life: 20, quiet: 10, traffic: 10 },
      preferences: {
        biasA: 0,
        avoidOverpass: false,
        preferSubwayNear: false,
        preferGymMarket: false,
        maxTransfersA: null,
        maxTransfersB: null
      }
    });
    syncUiFromState();
    runSolve();
  });
});

document.getElementById('toggleSlidersBtn').addEventListener('click', () => {
  document.getElementById('weightSandbox').classList.toggle('hidden');
});

document.querySelectorAll('.w-slider').forEach((sl) => {
  sl.addEventListener('input', triggerInstantRescore);
});
document.getElementById('biasSlider').addEventListener('input', triggerInstantRescore);
document.getElementById('avoidOverpassCheck').addEventListener('change', triggerInstantRescore);

document.getElementById('openAmapModalBtn').addEventListener('click', () => {
  document.getElementById('amapAppModal').classList.remove('hidden');
});
document.getElementById('closeAmapModalBtn').addEventListener('click', () => {
  document.getElementById('amapAppModal').classList.add('hidden');
});

document.getElementById('openTelemetryBtn').addEventListener('click', () => {
  document.getElementById('telemetryModal').classList.remove('hidden');
});
document.getElementById('closeTelemetryBtn').addEventListener('click', () => {
  document.getElementById('telemetryModal').classList.add('hidden');
});

bindAutocomplete('placeAInput', 'tipsA');
bindAutocomplete('placeBInput', 'tipsB');

// 启动自检与首屏默认场景自动加载
(async function init() {
  syncUiFromState();
  try {
    const res = await fetch('/api/health');
    const h = await res.json();
    if (h.ok) {
      state.mcpTools = h.mcpTools || [];
      document.getElementById('mcpStatusBadge').textContent =
        `🟢 高德 MCP (${h.mcpToolsCount || 15} Tools)`;
      document.getElementById('mcpToolsList').innerHTML = state.mcpTools
        .map((t) => `<span class="cap-chip" title="${t.description}">MCP · ${t.name}</span>`)
        .join('');
    }
  } catch {
    // ignore
  }
  await runSolve();
})();
