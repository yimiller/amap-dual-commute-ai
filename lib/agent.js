/**
 * 阿里云百炼 (Qwen-Plus) 多目标空间博弈 AI Agent
 * 职责：
 * 1) 将用户自然语言偏好（如“女朋友怕吵远离高架”、“我开车多开10分钟没关系，她坐地铁别换乘”、“500米内要有盒马健身房”）
 *    精准解析为博弈模型权重向量、纳什倾斜系数、硬性排雷约束或交通方式变更；
 * 2) 基于高德 MCP + OpenAPI + 千舆融合算出的真实小区数据，输出有理有据的选房空间博弈诊断报告。
 */

function normalizeBailianKey(rawKey) {
  if (!rawKey) return '';
  const k = rawKey.trim();
  if (k.startsWith('-ws-')) return `sk${k}`;
  return k;
}

async function callBailianChat(apiKey, model, messages, jsonMode = false) {
  const key = normalizeBailianKey(apiKey);
  if (!key) throw new Error('未配置百炼 API Key');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22000);
  try {
    const body = {
      model: model || 'qwen-plus',
      messages,
      temperature: 0.3,
      max_tokens: 450,
      enable_thinking: false
    };
    if (jsonMode) {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Bailian HTTP ${res.status}: ${errText.slice(0, 160)}`);
    }
    const data = await res.json();
    return data?.choices?.[0]?.message?.content || '';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 第一阶段：将用户自然语言博弈诉求解析为结构化空间参数变更
 */
async function parseNegotiationIntent(apiKey, model, userMessage, currentState) {
  const sysPrompt = `你是“双人通勤最优解”空间博弈AI引擎的参数编译器。
当前双人设定：
- 城市: ${currentState.city}
- 角色A (${currentState.labelA || 'TA'}): 办公点="${currentState.placeA}", 交通方式="${currentState.modeA}" (transit=地铁公交, driving=驾车, bicycling=骑行)
- 角色B (${currentState.labelB || '我'}): 办公点="${currentState.placeB}", 交通方式="${currentState.modeB}"
- 最大通勤时长上限 maxMinutes: ${currentState.maxMinutes} 分钟
- 当前五维权重(和为100): ${JSON.stringify(currentState.weights)}
  (efficiency=通勤总效率, fairness=双人均衡公平度, life=生活配套便利度, quiet=安静避高架排雷, traffic=路网抗拥堵)
- 当前偏好: ${JSON.stringify(currentState.preferences)}
  (biasA范围[-0.35, 0.35]: >0代表角色A愿意多花时间照顾角色B；<0代表角色B(“我”)愿意多花时间照顾角色A(“TA/女朋友/老婆”))

请分析用户最新指令，输出严格的 JSON 对象（不要输出多余文字），字段如下：
{
  "needSpatialRescan": boolean, // 仅当用户要求修改办公地点、城市、交通方式(modeA/modeB)、最大时长(maxMinutes)或大幅改变偏向导致中心显著位移时为 true；若只是调整高架噪音/商超健身/地铁远近/换乘/权重微调则为 false
  "updatedParams": {
    "city": string,
    "placeA": string,
    "placeB": string,
    "modeA": "transit" | "driving" | "bicycling",
    "modeB": "transit" | "driving" | "bicycling",
    "maxMinutes": number
  },
  "weights": {
    "efficiency": number,
    "fairness": number,
    "life": number,
    "quiet": number,
    "traffic": number
  },
  "preferences": {
    "biasA": number, // [-0.35, 0.35]，“我多开/多坐10分钟照顾她(TA)” -> biasA设为 -0.25；“让TA多走点照顾我” -> biasA设为 +0.25；“绝对公平一样长” -> 0
    "avoidOverpass": boolean, // 怕吵/睡眠浅/远离高架快速路主干道 -> true
    "preferSubwayNear": boolean, // 离地铁口近/少走路 -> true
    "preferGymMarket": boolean, // 要菜场/生鲜超市/盒马/健身房/公园 -> true
    "maxTransfersA": number | null, // 若限制角色A地铁换乘次数则填数字(如0或1)，否则null
    "maxTransfersB": number | null  // 若限制角色B地铁换乘次数则填数字，否则null
  },
  "actionChips": ["简短4-10字策略标签1", "标签2", "标签3"] // 最多4个，展示AI调整了哪些空间博弈参数
}`;

  try {
    const raw = await callBailianChat(
      apiKey,
      model,
      [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userMessage }
      ],
      true
    );
    const parsed = JSON.parse(raw);
    return parsed;
  } catch (err) {
    // 稳健规则兜底（防网络抖动）
    const msg = String(userMessage || '');
    const weights = { ...currentState.weights };
    const preferences = { ...currentState.preferences };
    const updatedParams = {
      city: currentState.city,
      placeA: currentState.placeA,
      placeB: currentState.placeB,
      modeA: currentState.modeA,
      modeB: currentState.modeB,
      maxMinutes: currentState.maxMinutes
    };
    const chips = [];
    let needSpatialRescan = false;

    if (/(怕吵|安静|睡眠|高架|噪音|快速路)/.test(msg)) {
      weights.quiet = 30;
      preferences.avoidOverpass = true;
      chips.push('安静避高架权重 ↑ 30%', '开启180m高架噪音强排雷');
    }
    if (/(买菜|盒马|超市|生鲜|健身|公园|配套)/.test(msg)) {
      weights.life = 32;
      preferences.preferGymMarket = true;
      chips.push('15分钟生活圈权重 ↑ 32%');
    }
    if (/(地铁口|少走路|近地铁)/.test(msg)) {
      preferences.preferSubwayNear = true;
      chips.push('强化近地铁口优先级');
    }
    if (/(我开车|我改成开车|我自驾)/.test(msg)) {
      updatedParams.modeB = 'driving';
      needSpatialRescan = true;
      chips.push('我的出行切换为驾车');
    }
    if (/(她开车|TA开车|他开车)/.test(msg)) {
      updatedParams.modeA = 'driving';
      needSpatialRescan = true;
      chips.push('TA的出行切换为驾车');
    }
    if (/(我多开|我多坐|照顾她|让她少)/.test(msg)) {
      preferences.biasA = -0.24;
      chips.push('纳什均衡向TA倾斜 (+8~10min)');
    }
    if (/(不换乘|直达|0换乘)/.test(msg)) {
      preferences.maxTransfersA = 0;
      chips.push('限制地铁0换乘直达');
    } else if (/(换乘1次|少换乘|换乘不超过1)/.test(msg)) {
      preferences.maxTransfersA = 1;
      chips.push('限制TA地铁换乘 ≤ 1次');
    }
    if (chips.length === 0) chips.push('多目标博弈权重动态重平衡');

    return {
      needSpatialRescan,
      updatedParams,
      weights,
      preferences,
      actionChips: chips,
      fallbackError: err.message
    };
  }
}

/**
 * 第二阶段：基于真实重排后的高德候选小区列表，生成专业、接地气的选房空间博弈点评
 */
async function generateRecommendationBrief(apiKey, model, userMessage, solution) {
  const top3 = (solution.candidates || []).slice(0, 3).map((c) => ({
    rank: c.rank,
    name: c.name,
    district: `${c.district}${c.businessArea ? '·' + c.businessArea : ''}`,
    finalScore: c.scores.finalScore,
    commuteA: `${c.commuteA.minutes}分钟 (${c.commuteA.summary})`,
    commuteB: `${c.commuteB.minutes}分钟 (${c.commuteB.summary})`,
    subway: `${c.amenities.nearestSubway} ${c.amenities.nearestSubwayDist}m`,
    markets: c.amenities.marketsCount,
    gymsParks: c.amenities.gymsParksCount,
    overpassWarning: c.amenities.overpassNear ? `临近${c.amenities.overpassName}(${c.amenities.overpassDist}m)` : '无高架紧邻干扰',
    qianyuZone: `${c.qianyu.zoneName} (客流活力${c.qianyu.crowdVitality}/畅通率${c.qianyu.expediteRate})`
  }));

  const penalized = (solution.candidates || [])
    .slice(3)
    .find((c) => c.warnings && c.warnings.length > 0);

  const prompt = `你是高德空间智能驱动的“双人通勤空间博弈选房顾问”。
用户诉求：${userMessage || '寻找兼顾双人通勤效率、公平度与生活品质的最优居住小区'}
双人办公点：
- ${solution.workplaces.personA.label}：${solution.workplaces.personA.name} (${solution.workplaces.personA.mode})
- ${solution.workplaces.personB.label}：${solution.workplaces.personB.name} (${solution.workplaces.personB.mode})
直线跨度：${solution.meta.directDistKm} km，区域实时畅通率：${solution.meta.trafficOverview.expedite}。

高德MCP+千舆底数实测 Top 3 最优小区：
${JSON.stringify(top3, null, 2)}
${penalized ? `被降权排雷样本：${penalized.name}（原因：${penalized.warnings.join('；')}）` : ''}

请用 160~230 字输出一段精炼、有温度、数据详实的博弈决策建议（支持简短加粗，不分大标题）：
1. 直接点明冠军小区【${top3[0]?.name}】为何胜出（引用具体双方通勤分钟数、地铁口/换乘、商超配套与千舆板块活力）；
2. 给出备选【${top3[1]?.name}】的差异化优势；
3. 若有高架噪音或超标被排雷的小区，顺带提醒一句避坑价值。`;

  try {
    const reply = await callBailianChat(
      apiKey,
      model,
      [{ role: 'user', content: prompt }],
      false
    );
    return reply.trim();
  } catch {
    const c1 = top3[0];
    const c2 = top3[1];
    if (!c1) return '已完成空间博弈重算，请点击地图气泡查看各小区双人通勤路线详情。';
    return `综合双人空间博弈计算，首推 **${c1.name}**（综合博弈分 **${c1.finalScore}**）：TA通勤 **${c1.commuteA}**，你通勤 **${c1.commuteB}**，距 **${c1.subway}**，650m内拥有 ${c1.markets} 处商超生鲜且${c1.overpassWarning}。${c2 ? `次选可关注 **${c2.name}**（${c2.finalScore}分），地处${c2.qianyuZone}。` : ''}点击右侧卡片可一键扫码导入高德地图实地看房。`;
  }
}

module.exports = {
  normalizeBailianKey,
  parseNegotiationIntent,
  generateRecommendationBrief
};
