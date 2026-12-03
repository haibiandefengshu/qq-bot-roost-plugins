// The interaction lifecycle is isolated from engine and existing DM startup.
// Its data is private to ctx.dataDir; no account requests are made for GETs.
const CONFIG_KEYS = Object.freeze([
  'biliLikeNotifyEnabled', 'biliReplyNotifyEnabled', 'biliFollowNotifyEnabled',
  'biliInteractionPollSeconds', 'biliFollowerPollSeconds',
]);
const CATEGORY_KEYS = Object.freeze({
  点赞: 'biliLikeNotifyEnabled', 回复: 'biliReplyNotifyEnabled', 粉丝: 'biliFollowNotifyEnabled',
});
const CATEGORIES = Object.freeze({ 点赞: 'like', 回复: 'reply', 粉丝: 'follow' });
const LABELS = Object.freeze({ like: '点赞', reply: '评论与回复', follow: '新增粉丝' });
const ERROR_TEXT = Object.freeze({
  BI_UNAVAILABLE: 'B站互动模块尚未就绪，请稍后刷新。',
  BI_STALE: '插件或登录代次已变化，请重试。',
  BI_CONFIG: '互动配置格式不合法。',
  BI_PROVIDER: '该平台不支持B站互动通知。',
  BI_AUTH: 'B站尚未登录或登录失效，请使用 /解析 私信 B站 登录。',
  BI_NO_COOKIE: 'B站尚未登录，请使用现有B站登录入口。',
  BI_NETWORK: '暂时无法连接B站，请稍后再试。',
  BI_TIMEOUT: 'B站请求超时，请稍后再试。',
  BI_HTTP: 'B站服务暂时不可用，请稍后再试。',
  BI_RISK: 'B站要求安全验证或限制了请求，请先处理账号验证。',
  BI_API: 'B站未允许本次读取，请核对账号权限和当前类别。',
  BI_BUDGET: '共享请求或发送预算暂时不足，请等待下一次允许时间。',
  BI_RESPONSE: 'B站返回的互动数据格式不受支持，已保留进度。',
  BI_DISABLED: '互动通知已关闭，已有待发内容保留。',
  BI_PAUSED: '互动通知已暂停，已有待发内容保留。',
  BI_BASELINE: '正在建立可见范围内的历史基线。',
  BI_VISIBLE_WINDOW: '仅覆盖接口当前可见窗口。',
  BI_AMBIGUOUS_TIME: '部分时间或排序无法可靠识别，覆盖范围受限。',
  BI_CURSOR_STALL: '分页游标未前进，已保留续查位置。',
  BI_GAP: '读取范围存在缺口，已保留恢复进度。',
  BI_CREDENTIAL_CHANGED: 'B站登录已变化，等待重新验证。',
  BI_UNSUPPORTED: '当前类别的数据格式尚不受支持。',
  BI_BINDING_REQUIRED: '请先在主人 QQ 私聊发送 /解析 通知 B站 绑定。',
  BI_OWNER_REQUIRED: '互动管理与内容查询仅支持机器人主人的普通 QQ 私聊。',
  BI_STATE_CORRUPT: '互动状态文件损坏，已保留原文件，请管理员检查。',
  BI_STATE_UNSUPPORTED: '互动状态版本较新，已保留原文件，请使用兼容版本。',
  BI_STATE_READ_FAILED: '互动状态文件读取失败，请检查文件权限。',
  BI_WRITE_FAILED: '互动状态保存失败，本轮进度未推进。',
  BI_CAPACITY: '互动待发容量已满，已暂停读取；请先领取待发内容。',
  BI_RATE_LIMIT: 'B站请求正在冷却或共享发送额度暂不可用，请等待后再试。',
  BI_GROUP_INVALID: '请选择宿主已识别且启用的群。',
  BI_GROUP_UNAVAILABLE: '当前群不可用，请检查群准入和主动推送条件。',
  BI_CONTENT: 'B站返回的互动数据格式不受支持，已保留进度。',
  BILI_AUTH: 'B站尚未登录或登录失效，请重新登录。',
  BILI_NETWORK: '暂时无法连接B站，请稍后再试。',
  BILI_TIMEOUT: 'B站请求超时，请稍后再试。',
  BILI_RATE_LIMIT: 'B站正在冷却，请稍后检查。',
  BILI_RISK: 'B站要求安全验证或限制了请求，请稍后处理。',
  BILI_RESPONSE: 'B站返回的互动数据格式不受支持，已保留进度。',
});
const STATE_TEXT = Object.freeze({
  disabled: '关闭', initializing: '初始化', watching: '运行中', running: '运行中',
  ready: '运行中', scanning: '扫描中', catching_up: '续查中', paused: '暂停',
  backoff: '冷却', cooldown: '冷却', limited: '范围受限', gap: '存在缺口',
  waiting_login: '等待登录', waiting_owner: '等待主人绑定', error: '异常',
  unavailable: '未就绪', idle: '空闲', watching_limited: '运行中（范围受限）',
});

function error(code) { return Object.assign(new Error(ERROR_TEXT[code] || ERROR_TEXT.BI_UNAVAILABLE), { code }); }
export function interactionErrorText(value) {
  return ERROR_TEXT[typeof value === 'string' ? value : value?.code] || '互动操作未完成，请查看本机互动状态。';
}
function date(value) {
  return Number.isFinite(value) && value > 0
    ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—';
}
function publicConfig(settings) {
  const cfg = settings.current();
  return Object.fromEntries(CONFIG_KEYS.map((key) => [key, cfg[key]]));
}
function statusText(status) {
  const lines = [`B站互动通知：${STATE_TEXT[status.state] || '等待检查'}`];
  lines.push(`登录：${status.login?.state === 'valid' || status.account?.verified ? '已验证' : '未验证，请使用现有B站登录入口'}`);
  for (const category of ['like', 'reply', 'follow']) {
    const row = status.categories?.[category] || {};
    lines.push(`${LABELS[category]}：${row.enabled ? (STATE_TEXT[row.state] || '已开启') : '关闭'}；待发 ${Number(row.unfinished) || 0}`);
    if (row.coverage?.limited || row.coverage?.gap) lines.push(`  覆盖：${row.coverage.gap ? '存在缺口，保留续查位置' : '仅覆盖接口可见窗口'}`);
  }
  lines.push(`检查间隔：互动 ${status.config?.biliInteractionPollSeconds || 300} 秒，粉丝 ${status.config?.biliFollowerPollSeconds || 600} 秒`);
  lines.push(`互动接收目标：${status.target?.kind === 'group' ? '所选群' : '主人私聊'}（版本 ${status.target?.version || 0}）`);
  lines.push(`待发：${Number(status.queue?.unfinished) || 0}；待核对：${(Number(status.queue?.pending) || 0) + (Number(status.queue?.unknown) || 0)}`);
  if (status.nextRetryAt) lines.push(`下次允许检查：${date(status.nextRetryAt)}`);
  if (status.reasonCode) lines.push(interactionErrorText(status.reasonCode));
  return lines.join('\n');
}

// A turn is serialized across both sources; each may dispatch one call.
// Only a real attempt moves the next turn to the other source.
export function createBiliSendCoordinator({
  dmPump, interactionPump, isActive, dmEnabled, interactionEnabled, interactionCategories,
}) {
  let tail = Promise.resolve();
  let next = 'dm';
  function pump(source, options = {}) {
    const task = tail.then(async () => {
      const order = next === 'dm' ? ['dm', 'interaction'] : ['interaction', 'dm'];
      let ownResult = { attempted: 0, sent: 0 };
      for (const kind of order) {
        if (!isActive()) break;
        const ownGuard = kind === source ? options.guard : undefined;
        const guard = () => isActive() &&
          (!ownGuard || ownGuard() === true) &&
          (kind === 'dm' ? dmEnabled() : interactionEnabled());
        if (!guard()) continue;
        let result;
        try {
          result = kind === 'dm'
            ? await dmPump({
              ...(kind === source ? options : {}), guard,
              maxCalls: interactionEnabled() ? 1 : (kind === source ? options.maxCalls : undefined) ?? Infinity,
            })
            : await interactionPump({
              ...(kind === source ? options : {}), guard,
              enabledCategories: interactionCategories(),
            });
        } catch (value) {
          if (kind === source) ownResult = { attempted: 0, sent: 0, reasonCode: value?.code || 'BI_DELIVERY_ERROR' };
          continue;
        }
        if (kind === source) ownResult = result;
        if (Number(result?.attempted) > 0 || Number(result?.sent) > 0) {
          next = kind === 'dm' ? 'interaction' : 'dm';
        }
      }
      return ownResult;
    });
    tail = task.catch(() => {});
    return task;
  }
  return { pump, flush: () => tail };
}

export function attachBiliInteraction({ runtime, ctx, robotKey, client, requestScope, initialBarrier }) {
  let service = null;
  let store = null;
  let delivery = null;
  let loadError = '';
  let sendCoordinator = null;
  const active = () => runtime.isActive();
  const available = () => {
    if (!active()) throw error('BI_STALE');
    if (!service || loadError) throw error(loadError || 'BI_UNAVAILABLE');
    return service;
  };
  runtime.interactionErrorText = interactionErrorText;
  runtime.interactionStatus = () => {
    let snapshot = {};
    try { snapshot = service?.status() || {}; } catch { loadError ||= 'BI_STATE_CORRUPT'; }
    return {
      ...snapshot,
      available: Boolean(service) && !loadError,
      state: loadError ? 'unavailable' : snapshot.state || 'disabled',
      reasonCode: loadError || snapshot.reasonCode || '',
      config: publicConfig(runtime.settings),
      // Reuse the redacted existing login status, never inspect upstream here.
      login: { state: runtime.dmLoginStatus?.()?.state || 'unavailable' },
      target: snapshot.target || { kind: 'c2c', version: 0 },
    };
  };
  runtime.interactionConfigChanged = () => service?.configChanged();
  runtime.interactionSaveConfig = async (body) => {
    available();
    const source = body?.config ?? body;
    if (!source || typeof source !== 'object' || Array.isArray(source)) throw error('BI_CONFIG');
    if (!Object.keys(source).length || Object.keys(source).some((key) => !CONFIG_KEYS.includes(key))) throw error('BI_CONFIG');
    await runtime.settings.saveConfig(source, { guard: active });
    if (!active()) throw error('BI_STALE');
    await service.configChanged();
    return { ok: true, status: runtime.interactionStatus() };
  };
  runtime.interactionSetTarget = async (body) => {
    available();
    if (!body || typeof body !== 'object' || !['c2c', 'group'].includes(body.kind)) throw error('BI_CONFIG');
    await delivery.configureTarget({ kind: body.kind, groupId: body.groupId || '' });
    if (!active()) throw error('BI_STALE');
    return { ok: true, status: runtime.interactionStatus() };
  };
  runtime.interactionCheck = async () => {
    await available().check({ manual: true });
    if (!active()) throw error('BI_STALE');
    return { ok: true, status: runtime.interactionStatus() };
  };
  runtime.interactionTest = async () => {
    available();
    const result = await delivery.sendTest();
    if (!active()) throw error('BI_STALE');
    return { ...result, status: runtime.interactionStatus(), note: '示例通知；不读取真实互动，不代替真实事件验收。' };
  };
  runtime.interactionStop = () => {
    service?.deactivate();
    delivery?.deactivate();
  };
  runtime.interactionFlush = async () => {
    await runtime.interactionReady;
    await sendCoordinator?.flush();
    await Promise.all([service?.flush(), delivery?.flush(), store?.flush()]);
  };
  runtime.interactionReady = (async () => {
    await initialBarrier;
    await runtime.ready;
    // Shared binding and quota are initialized independently of the DM flag.
    await runtime.dmReady.catch(() => {});
    if (!active()) return;
    const [storageModule, serviceModule, deliveryModule] = await Promise.all([
      import('./bili-interaction-store.js'), import('./bili-interaction.js'), import('./bili-interaction-delivery.js'),
    ]);
    if (!active()) return;
    if (!runtime.dmStore || !client) throw error('BI_UNAVAILABLE');
    store = storageModule.createBiliInteractionStore({
      dataDir: ctx.dataDir, robotKey, initialBarrier, isActive: active,
    });
    await store.ready;
    if (!active()) return;
    delivery = deliveryModule.createBiliInteractionDelivery({
      store, sharedStore: runtime.dmStore, ctx, groups: runtime.dmGroups, isActive: active,
    });
    service = serviceModule.createBiliInteractionService({
      store, client, settings: runtime.settings, sharedStore: runtime.dmStore, delivery,
      requestPolicy: runtime.requestPolicy, requestScope, isActive: active,
    });
    await service.ready;
    if (!active()) { runtime.interactionStop(); return; }
    // Share the two-call window fairly. Each source gets at most one active
    // send opportunity before the other source, including when DM has backlog.
    // The established reservation/ledger code still owns the actual dispatch.
    const originalDmPump = runtime.dmDelivery.pump.bind(runtime.dmDelivery);
    const originalInteractionPump = delivery.pump.bind(delivery);
    const interactionCategories = () => Object.entries({
      like: runtime.settings.current().biliLikeNotifyEnabled,
      reply: runtime.settings.current().biliReplyNotifyEnabled,
      follow: runtime.settings.current().biliFollowNotifyEnabled,
    }).filter(([, enabled]) => enabled).map(([category]) => category);
    sendCoordinator = createBiliSendCoordinator({
      dmPump: originalDmPump, interactionPump: originalInteractionPump, isActive: active,
      dmEnabled: () => runtime.settings.current().biliDmEnabled === true &&
        runtime.dm?.status()?.account?.verified === true,
      interactionEnabled: () => service.status()?.account?.verified === true &&
        interactionCategories().length > 0,
      interactionCategories,
    });
    runtime.dmDelivery.pump = (options) => sendCoordinator.pump('dm', options);
    delivery.pump = (options) => sendCoordinator.pump('interaction', options);
    await service.start();
  })().catch((value) => {
    loadError = Object.hasOwn(ERROR_TEXT, value?.code) ? value.code : 'BI_UNAVAILABLE';
    service?.deactivate();
    delivery?.deactivate();
    ctx.logger?.info?.(`B站互动未就绪：${interactionErrorText(loadError)}`);
  });

  runtime.interactionCommand = async (msg, args = []) => {
    const stillOwner = async () => {
      if (!active() || msg?.kind !== 'c2c' || !msg.userId || String(msg.chatId ?? msg.userId) !== String(msg.userId)) return false;
      try { return await ctx.isOwner?.(String(msg.userId)) === true && active(); } catch { return false; }
    };
    const reply = async (text) => {
      if (await stillOwner()) return msg.reply(text);
      return undefined;
    };
    if (!(await stillOwner())) {
      if (active()) return msg?.reply?.(ERROR_TEXT.BI_OWNER_REQUIRED);
      return undefined;
    }
    const prefix = ctx.prefix || '/';
    const help = () => [
      'B站互动通知（仅主人 QQ 私聊管理）',
      `${prefix}解析 通知 B站 状态｜绑定｜开｜关｜检查｜测试｜待发`,
      `${prefix}解析 通知 B站 点赞|回复|粉丝 开|关`,
      `${prefix}解析 通知 B站 间隔 300｜粉丝间隔 600`,
      `${prefix}解析 通知 B站 接收 私聊｜接收 群 <群号>`,
      `${prefix}解析 通知 B站 领取 [点赞|回复|粉丝]`,
      `${prefix}解析 通知 B站 查看 <BI-编号> [页码]`,
      `登录沿用 ${prefix}解析 私信 B站 登录；首次开启建立可见窗口基线，不刷历史。`,
      '三类默认关闭，可独立于私信开启；停用保留已入队内容。读取可能影响消息中心未读数或查看时间。',
      '互动接收目标独立设置，默认主人私聊。主动发送受限时用「待发」「领取」。',
      statusText(runtime.interactionStatus()),
    ].join('\n');
    let parts = [...args].map(String);
    if (['B站', 'b站', 'bilibili', '哔哩哔哩'].includes(parts[0])) parts.shift();
    else if (parts.length && !['帮助', 'help', '状态'].includes(parts[0])) return reply('互动通知目前支持 B站。发送 /解析 通知 查看帮助。');
    const sub = parts.shift() || '帮助';
    try {
      if (['帮助', 'help', '用法'].includes(sub)) return reply(help());
      await runtime.interactionReady;
      if (!(await stillOwner())) return;
      available();
      if (sub === '状态') return reply(statusText(runtime.interactionStatus()));
      if (sub === '绑定') {
        if (!runtime.dmDelivery?.bind) throw error('BI_UNAVAILABLE');
        await runtime.dmDelivery.bind(msg, { guard: active });
        return reply('已绑定当前主人私聊；互动接收目标默认主人私聊，可再选择群。');
      }
      if (sub === '开' || sub === '关' || CATEGORY_KEYS[sub]) {
        const enabled = (CATEGORY_KEYS[sub] ? parts[0] : sub) === '开';
        if (CATEGORY_KEYS[sub] && !['开', '关'].includes(parts[0])) return reply('类别用法：点赞|回复|粉丝 开|关');
        if (enabled && !runtime.dmStore?.binding()?.target) {
          await runtime.dmDelivery.bind(msg, { guard: active });
          if (!(await stillOwner())) return;
        }
        const patch = CATEGORY_KEYS[sub] ? { [CATEGORY_KEYS[sub]]: enabled } : {
          biliLikeNotifyEnabled: enabled, biliReplyNotifyEnabled: enabled, biliFollowNotifyEnabled: enabled,
        };
        await runtime.interactionSaveConfig(patch);
        return reply(enabled ? '已开启所选互动通知；首次建立历史基线。请确认已登录B站。' : '已关闭所选互动读取与自动投递，保留已入队内容供领取。');
      }
      if (sub === '间隔' || sub === '粉丝间隔') {
        const key = sub === '间隔' ? 'biliInteractionPollSeconds' : 'biliFollowerPollSeconds';
        await runtime.interactionSaveConfig({ [key]: Number(parts[0]) });
        return reply(`已保存${sub}：${publicConfig(runtime.settings)[key]} 秒。`);
      }
      if (sub === '接收') {
        if (parts[0] === '私聊') await runtime.interactionSetTarget({ kind: 'c2c' });
        else if (parts[0] === '群' && parts[1]) await runtime.interactionSetTarget({ kind: 'group', groupId: parts[1] });
        else return reply('用法：接收 私聊｜接收 群 <群号>');
        return reply('已保存B站互动接收目标；既有批次保持原目标版本。');
      }
      if (sub === '检查') { await runtime.interactionCheck(); return reply(statusText(runtime.interactionStatus())); }
      if (sub === '测试') {
        const result = await runtime.interactionTest();
        return reply(result?.sent > 0 ? '互动示例通知已确认发送；它不代表真实事件接通。' : '示例尚未确认送达，请检查主人绑定、目标、额度和账本。');
      }
      if (sub === '待发') {
        const summary = await delivery.pendingSummary();
        return reply(`互动待发：${Number(summary.unfinished ?? summary.pending) || 0}；待核对：${Number(summary.unknown) || 0}。可用「领取 [点赞|回复|粉丝]」分批领取。`);
      }
      if (sub === '领取') {
        if (parts[0] && !CATEGORIES[parts[0]]) return reply('领取类别：点赞、回复或粉丝。');
        await service.verifyAccount();
        if (!service.status()?.account?.verified) throw error('BI_AUTH');
        const revision = runtime.settings.getBiliCookieRevision();
        const guard = () => active() && runtime.settings.getBiliCookieRevision() === revision &&
          service.status()?.account?.verified === true;
        const result = await delivery.claim(msg, { category: CATEGORIES[parts[0]], guard });
        if (result?.handled || result?.sent > 0) return;
        return reply('暂无可领取内容，或额度、目标版本、待核对账本暂不允许发送。');
      }
      if (sub === '查看') {
        if (!parts[0] || parts[1] && !/^[1-9]\d{0,5}$/.test(parts[1])) return reply('用法：查看 <BI-编号> [页码]');
        await service.verifyAccount();
        if (!service.status()?.account?.verified) throw error('BI_AUTH');
        const revision = runtime.settings.getBiliCookieRevision();
        const guard = () => active() && runtime.settings.getBiliCookieRevision() === revision &&
          service.status()?.account?.verified === true;
        const result = await delivery.view(msg, { shortId: parts[0], page: Number(parts[1] || 1), guard });
        if (result?.handled || result?.sent > 0) return;
        return reply('当前账号没有保留该编号，或本次额度不足。');
      }
      return reply(help());
    } catch (value) {
      return reply(`互动操作未完成：${interactionErrorText(value)}`);
    }
  };
}
