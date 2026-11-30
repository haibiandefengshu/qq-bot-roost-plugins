export const PRIVATE_MESSAGE_PROVIDER_IDS = Object.freeze(['bilibili', 'xiaoheihe', 'douyin']);

// Douyin runtime codes. The worker/runtime may report a subset,
// but the public integration surface accepts only this finite vocabulary and
// maps each value to local, non-credential text. No raw SDK exception or
// account data is ever forwarded from these codes.
export const DOUYIN_RUNTIME_REASON_TEXT = Object.freeze({
  DY_CANCELLED: '操作已取消。',
  DY_AUTH: '抖音登录状态已失效，请重新扫码登录。',
  DY_RATE_LIMIT: '请求频率已达上限，稍后会自动重试。',
  DY_RISK: '抖音触发了风控限制，已暂停请求。',
  DY_CHALLENGE: '抖音要求完成安全验证，已暂停自动动作。',
  DY_TIMEOUT: '请求抖音超时，请稍后重试。',
  DY_NETWORK: '暂时无法连接抖音，稍后会自动重试。',
  DY_HTTP: '抖音服务暂时不可用，请稍后重试。',
  DY_RESPONSE: '抖音返回了无法识别的数据，已暂停同步。',
  DY_API: '抖音拒绝了请求。',
  DY_BUDGET: '本轮请求预算已用完，稍后继续。',
  DY_COOLDOWN: '本地请求冷却中，请稍后重试。',
  DY_DEADLINE: '请求已超过允许时限，未发送。',
  DY_PRECISION: '抖音返回的标识精度不安全，已暂停同步。',
  DY_QR: '抖音二维码响应无效。',
  DY_QR_CREDENTIAL: '扫码成功但未取得可核验的账号身份。',
  DY_STORAGE: '登录成功但本地凭据保存失败，请稍后重试。',
  DY_LOGIN: '抖音登录未完成。',
  DY_REJECTED: '抖音拒绝了当前操作。',
  DY_GAP: '历史边界不完整，仅处理可确认窗口内的新消息。',
  DY_WATCHING_LIMITED: '历史窗口有限，已保留缺口，不声称完整同步。',
  DY_BASELINE: '正在建立首次历史基线。',
  DY_CATCHUP: '正在继续读取未完成的历史窗口。',
  DY_NO_OWNER: '尚未绑定接收通知的主人。',
  DY_NO_COOKIE: '尚未登录抖音。',
  DY_OWNER_REQUIRED: '当前用户不是机器人主人，已暂停通知。',
  DY_BINDING_REQUIRED: '尚未配置接收通知的目标。',
  DY_BINDING_INVALID: '接收目标格式不合法。',
  DY_CREDENTIAL_CHANGED: '抖音账号已变化，等待重新检查。',
  DY_NO_SERVER_TIME: '缺少可信服务器时间，未建立完整基线。',
  DY_MESSAGE_INVALID: '存在无法可靠识别的消息，已保留缺口。',
  DY_MESSAGE_ID_INVALID: '存在缺少可靠 ID 的消息，已保留缺口。',
  DY_CONTENT_INVALID: '存在超过安全上限的消息内容，未推进进度。',
  DY_STATE_CORRUPT: '本地抖音私信状态异常，需要检查状态文件。',
  DY_STATE_UNSUPPORTED: '本地抖音私信状态版本过高，需要更新插件。',
  DY_STATE_READ_FAILED: '本地抖音私信状态读取失败，需要检查文件权限。',
  DY_STATE_NOT_READY: '抖音私信状态尚未加载完成。',
  DY_WRITE_FAILED: '本地抖音私信状态写入失败，需要检查磁盘空间。',
  DY_CAPACITY: '待处理私信数量已达上限，已暂停继续拉取。',
  DY_DISABLED: '抖音私信提醒未开启。',
  DY_PAUSED: '抖音私信提醒已暂停。',
  DY_MODULE_UNAVAILABLE: '抖音接入模块不可用。',
  DY_RUNTIME_UNAVAILABLE: '抖音运行时不满足，其他平台和媒体解析继续工作。',
  DY_POLICY_UNAVAILABLE: '请求调度状态不可用，已安全暂停。',
  DY_ERROR: '抖音私信处理发生错误。',
  DY_RECOVERED: '抖音私信连接已恢复。',
  DY_LOGOUT: '已退出抖音登录。',
  DY_ACCOUNT_INVALID: '抖音账号状态无效。',
  DY_CONFIG: '抖音配置不完整。',
  DY_STALE: '旧代次任务结果已丢弃。',
  DY_GROUP_INVALID: '所选群不存在、已停用或当前不可用。',
  DY_GROUP_UNAVAILABLE: '当前宿主不支持该群目标。',
  DY_NOT_FOUND: '未找到保留期内的内容。',
  DY_PAGE_OUT_OF_RANGE: '查看页码超出范围。',
  DY_SDK_MISSING: '未找到固定版本的抖音 SDK，请检查安装包。',
  DY_SDK_ENTRY_INVALID: '抖音 SDK 入口路径无效。',
  DY_SDK_IMPORT_FAILED: '抖音 SDK 导入失败，运行时不可用。',
  DY_SDK_EXPORTS_INVALID: '抖音 SDK 导出不完整，运行时不可用。',
  DY_NODE_PATH_MISSING: '未找到兼容的 Node 运行时，请在高级设置中填写路径。',
  DY_NODE_PATH_INVALID: 'Node 运行时路径无效，请在高级设置中检查。',
  DY_NODE_VERSION_UNSUPPORTED: 'Node 版本不满足抖音 SDK 要求。',
  DY_OK: '抖音运行时检查通过。',
  DY_SQLITE_UNAVAILABLE: 'Node 缺少 node:sqlite 能力，抖音运行时不可用。',
  DY_SPAWN_FAILED: '抖音接入进程启动失败。',
  DY_PROBE_FAILED: '抖音运行时探测失败。',
  DY_PROBE_INVALID_OUTPUT: '抖音运行时探测返回了无法识别的结果。',
  DY_GATE_NOT_INSTALLED: '抖音安全网关尚未安装，请求已停止。',
  DY_GATE_CONFIG: '抖音安全网关配置无效。',
  DY_URL_REJECTED: '请求地址不在允许范围内，已停止。',
  DY_HOST_REJECTED: '请求主机不在固定允许列表内，已停止。',
  DY_PATH_REJECTED: '请求路径不在固定允许列表内，已停止。',
  DY_METHOD_REJECTED: '请求方法不在允许列表内，已停止。',
  DY_BUSINESS_BLOCKED: '检测到未授权的业务写命令，已停止。',
  DY_WS_URL_REJECTED: 'WebSocket 建连地址不在固定允许列表内，已停止。',
  DY_WS_SEND_BLOCKED: 'WebSocket 发送不在白名单内，已停止。',
  DY_IDENTITY_MISSING: '未取得可核验的抖音账号身份，登录未完成。',
  DY_LOGIN_ERROR: '抖音登录过程失败。',
  DY_OFFLINE: '抖音连接已离线，正在等待受控恢复。',
  DY_DISCONNECT: '抖音长连接已断开，正在等待受控恢复。',
  DY_STOPPED: '抖音接入已停止。',
  DY_INTERNAL: '抖音接入内部错误，已安全停止。',
  DY_ACTION_INVALID: '抖音接入请求的操作无效，已停止。',
  DY_BRIDGE_CAPACITY: '抖音待接收消息已达上限，已暂停并保留未完成内容。',
  DY_BRIDGE_CORRUPT: '抖音接收桥接状态已损坏，已保留原文件并暂停。',
  DY_BRIDGE_WRITE: '抖音接收桥接状态写入失败，未推进确认。',
  DY_CACHE_UNAVAILABLE: '抖音本地缓存暂不可用，补拉范围可能受限。',
  DY_CLOSED: '抖音接入已关闭。',
  DY_GAP_CACHE: '抖音缓存存在无法确认的历史缺口。',
  DY_GAP_CONVERSATION: '部分会话的历史边界无法确认，已保留缺口。',
  DY_GAP_HISTORY: '抖音历史范围有限，已保留缺口，不声称完整同步。',
  DY_GAP_SCHEMA: '本地抖音数据结构版本不匹配，已保留缺口。',
  DY_GAP_STRANGER: '陌生人私信历史范围无法确认，已保留缺口。',
  DY_IDENTITY_MISMATCH: '扫码后取得的账号身份不一致，登录未完成。',
  DY_NO_LOGIN: '尚未登录抖音。',
  DY_PAYLOAD_INVALID: '抖音接入消息或请求载荷不合法，已丢弃。',
  DY_POLICY_PAUSED: '抖音请求调度已暂停，未发送上游请求。',
  DY_RECOVERY_INCOMPLETE: '抖音恢复流程未完整结束，继续保留待补位置。',
  DY_RESTORE_QR: '恢复登录未使用二维码回退，请重新扫码登录。',
  DY_RUNTIME_UNSUPPORTED: '当前 Node 或 SDK 运行时不满足抖音接入要求。',
  DY_STORAGE_CAPACITY: '抖音本地存储容量已达上限，已暂停写入。',
  DY_WORKER_EXIT: '抖音接入进程已退出，等待受控恢复。',
});
export const DOUYIN_FAILURE_CODES = Object.freeze(Object.keys(DOUYIN_RUNTIME_REASON_TEXT));

const PROVIDERS = Object.freeze({
  bilibili: Object.freeze({
    id: 'bilibili',
    label: 'B站',
    statusLabel: 'B站',
    aliases: Object.freeze(['bilibili', 'b站', '哔哩哔哩']),
    capabilities: Object.freeze({
      supportsPrivateMessages: true,
      supportsQrLogin: true,
      supportsManualLogin: true,
      transport: 'poll',
      verified: true,
    }),
  }),
  xiaoheihe: Object.freeze({
    id: 'xiaoheihe',
    label: '小黑盒',
    statusLabel: '小黑盒',
    aliases: Object.freeze(['xiaoheihe', 'heybox', '小黑盒']),
    capabilities: Object.freeze({
      supportsPrivateMessages: true,
      supportsQrLogin: true,
      supportsManualLogin: true,
      transport: 'poll',
      verified: true,
    }),
  }),
  douyin: Object.freeze({
    id: 'douyin',
    label: '抖音',
    statusLabel: '抖音',
    aliases: Object.freeze(['douyin', 'dy', '抖音']),
    capabilities: Object.freeze({
      supportsPrivateMessages: true,
      supportsQrLogin: true,
      supportsManualLogin: false,
      transport: 'stream',
      verified: true,
    }),
  }),
});

function normalized(value) {
  return String(value ?? '').trim().toLowerCase();
}

export function getPrivateMessageProvider(providerId) {
  const id = normalized(providerId);
  return Object.prototype.hasOwnProperty.call(PROVIDERS, id) ? PROVIDERS[id] : null;
}

export function resolvePrivateMessageProvider(value) {
  const text = normalized(value);
  if (!text) return null;
  for (const id of PRIVATE_MESSAGE_PROVIDER_IDS) {
    const provider = PROVIDERS[id];
    if (provider.aliases.includes(text)) return provider;
  }
  return null;
}

export function isPrivateMessageProviderId(value) {
  return getPrivateMessageProvider(value) !== null;
}

export function publicProviderCapabilities(provider) {
  const value = getPrivateMessageProvider(provider?.id ?? provider);
  if (!value) return null;
  const out = {
    ...value.capabilities,
    available: value.capabilities.supportsPrivateMessages === true,
  };
  // Keep the established Bilibili capability shape. Xiaoheihe and Douyin no
  // longer publish an experimental marker now that they are formal capabilities.
  if (value.id !== 'xiaoheihe' && value.id !== 'douyin') {
    out.experimental = value.capabilities.experimental === true;
  }
  return out;
}

export function providerDisplayName(providerId) {
  return getPrivateMessageProvider(providerId)?.label ?? '';
}
