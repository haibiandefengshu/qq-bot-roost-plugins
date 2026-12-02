import { createHash, randomUUID } from 'node:crypto';
import {
  BiliInteractionStoreError,
  createCategoryState,
  createInteractionAccount,
} from './bili-interaction-store.js';
import {
  interactionRevision,
  isNewActivity,
  normalizeInteraction,
} from './bili-interaction-content.js';

export const CATEGORIES = Object.freeze(['like', 'reply', 'follow']);
export const DEFAULT_INTERACTION_POLL_SECONDS = 300;
export const DEFAULT_FOLLOWER_POLL_SECONDS = 600;
export const MIN_INTERACTION_POLL_SECONDS = 180;
export const MAX_INTERACTION_POLL_SECONDS = 3600;
export const MIN_FOLLOWER_POLL_SECONDS = 300;
export const MAX_FOLLOWER_POLL_SECONDS = 3600;

const SETTING_KEYS = Object.freeze({
  like: 'biliLikeNotifyEnabled',
  reply: 'biliReplyNotifyEnabled',
  follow: 'biliFollowNotifyEnabled',
});
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const UID_RE = /^(0|[1-9]\d{0,39})$/;
const ROUND_DEADLINE_MS = 120_000;
const ERROR_BACKOFF_MS = 60_000;
const NAV_CACHE_TTL_MS = 60_000;
const SAFE_CODES = new Set([
  'BI_AUTH', 'BI_NETWORK', 'BI_TIMEOUT', 'BI_HTTP', 'BI_RATE_LIMIT', 'BI_RESPONSE',
  'BI_API', 'BI_RISK', 'BI_BUDGET', 'BI_CANCELLED', 'BI_CAPACITY', 'BI_GAP',
  'BI_CURSOR_STALL', 'BI_BASELINE',
  'BI_CONTENT', 'BI_STALE', 'BI_DISABLED', 'BI_PAUSED', 'BI_NO_COOKIE', 'BI_NO_OWNER',
  'BI_STATE_CORRUPT', 'BI_STATE_UNSUPPORTED', 'BI_STATE_READ_FAILED', 'BI_WRITE_FAILED',
  'BI_STATE_INVALID', 'BI_STATE_NOT_READY', 'BI_VISIBLE_WINDOW', 'BI_AMBIGUOUS_TIME',
  'BI_CREDENTIAL_CHANGED', 'BI_RECOVERED', 'BI_ERROR', 'BI_UNSUPPORTED',
]);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeCode(value) {
  if (!value) return '';
  return SAFE_CODES.has(value) ? value : 'BI_ERROR';
}

function normalizeStatusError(error) {
  const code = String(error?.code || '');
  if (code === 'BILI_AUTH') return 'BI_AUTH';
  if (code === 'BILI_NETWORK') return 'BI_NETWORK';
  if (code === 'BILI_TIMEOUT') return 'BI_TIMEOUT';
  if (code === 'BILI_RATE_LIMIT') return 'BI_RATE_LIMIT';
  if (code === 'BILI_HTTP') return 'BI_HTTP';
  if (code === 'BILI_RESPONSE') return 'BI_RESPONSE';
  if (code === 'BILI_API') return 'BI_API';
  if (code === 'BILI_RISK') return 'BI_RISK';
  if (code === 'BILI_CANCELLED' || code === 'REQUEST_CANCELLED') return 'BI_CANCELLED';
  if (code === 'REQUEST_BUDGET') return 'BI_BUDGET';
  if (code === 'REQUEST_DEADLINE') return 'BI_RATE_LIMIT';
  if (code === 'REQUEST_COOLDOWN') return 'BI_RATE_LIMIT';
  if (code === 'REQUEST_POLICY_UNAVAILABLE' || code === 'REQUEST_POLICY_CLOSED') {
    return 'BI_STATE_CORRUPT';
  }
  if (code.startsWith('BI_CONTENT')) return 'BI_CONTENT';
  if (code.startsWith('BI_')) return safeCode(code);
  return 'BI_ERROR';
}

function clampSeconds(value, min, max, fallback) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function credentialFingerprint(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function stableHash(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function safeUid(value) {
  const text = String(value ?? '');
  return UID_RE.test(text) && text !== '0' ? text : '';
}

function safeIdentity(value) {
  const text = String(value ?? '');
  if (!text || text.length > 4096 || UNSAFE_KEYS.has(text) || /[\u0000-\u001f]/.test(text)) {
    throw new BiliInteractionStoreError('BI_CONTENT', '互动身份格式不合法');
  }
  return text;
}

function pageCursor(value) {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) throw new BiliInteractionStoreError('BI_RESPONSE', '互动分页响应不合法');
  return JSON.parse(JSON.stringify(value));
}

function sameCursor(left, right) {
  if (left === null || left === undefined || right === null || right === undefined) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function hasResumeScan(categoryState) {
  return (categoryState?.scanInProgress === true || categoryState?.coverage?.gap === true)
    && categoryState?.scanCursor !== null;
}

function shouldProbeHead(categoryState) {
  return hasResumeScan(categoryState)
    && Math.max(0, Number(categoryState?.coverage?.pages) || 0) % 5 === 0;
}

function sourceMilliseconds(event) {
  return Number.isFinite(event?.sourceAt) ? event.sourceAt * 1000 : null;
}

function retryAtFor(error, at) {
  const nextAllowedAt = Number.isFinite(error?.nextAllowedAt) ? error.nextAllowedAt : 0;
  const retryAfterMs = Number.isFinite(error?.retryAfterMs) ? Math.max(0, error.retryAfterMs) : 0;
  return Math.max(at + (retryAfterMs || ERROR_BACKOFF_MS), nextAllowedAt || 0);
}

function intervalSeconds(category, config) {
  return category === 'follow' ? config.followerPollSeconds : config.pollSeconds;
}

function categoryMethod(category) {
  if (category === 'like') return 'interactionLikes';
  if (category === 'reply') return 'interactionReplies';
  if (category === 'follow') return 'interactionFollowers';
  return '';
}

function observationFor(event, previous = null, queued = false) {
  return {
    identity: event.identity,
    category: event.category,
    sourceRevision: event.sourceRevision,
    sourceAt: event.sourceAt,
    observedAt: event.observedAt,
    count: event.count,
    aggregate: event.aggregate,
    unavailable: event.unavailable,
    objectId: event.objectId,
    type: event.type,
    business: event.business,
    queuedRevision: queued ? event.sourceRevision : String(previous?.queuedRevision || ''),
    notifiedRevision: String(previous?.notifiedRevision || ''),
  };
}

function eventKey(robotKey, uid, event) {
  return `interaction:${stableHash(JSON.stringify([
    robotKey, uid, event.category, event.identity, interactionRevision(event),
  ]))}`;
}

function shortEventId(key) {
  return `BI-${stableHash(key).slice(0, 12)}`;
}

function normalizedItems(category, response, observedAt) {
  if (!isObject(response) || !Array.isArray(response.items) || typeof response.isEnd !== 'boolean') {
    throw new BiliInteractionStoreError('BI_RESPONSE', '互动响应结构不合法');
  }
  const events = response.items.map((item) => normalizeInteraction(category, item, { observedAt }));
  for (const event of events) {
    safeIdentity(event?.identity);
    if (event.category !== category || typeof event.sourceRevision !== 'string') {
      throw new BiliInteractionStoreError('BI_CONTENT', '互动内容类别或版本不合法');
    }
  }
  let direction = 0;
  for (let index = 1; index < events.length; index += 1) {
    if (!Number.isFinite(events[index - 1].sourceAt) || !Number.isFinite(events[index].sourceAt)) continue;
    const step = Math.sign(events[index].sourceAt - events[index - 1].sourceAt);
    if (step === 0) continue;
    if (direction === 0) direction = step;
    else if (direction !== step) {
      events.unordered = true;
      break;
    }
  }
  return events.sort((left, right) => {
    const a = Number.isFinite(left.sourceAt) ? left.sourceAt : -1;
    const b = Number.isFinite(right.sourceAt) ? right.sourceAt : -1;
    if (a !== b) return a - b;
    return String(left.identity).localeCompare(String(right.identity));
  });
}

function ensureCategory(account, category) {
  if (!isObject(account.categories)) account.categories = {};
  if (!isObject(account.categories[category])) account.categories[category] = createCategoryState();
  return account.categories[category];
}

function beginCategory(categoryState, at, epoch) {
  categoryState.enabled = true;
  categoryState.enabledEpoch = epoch;
  categoryState.baseline = {
    phase: 'pending',
    startedAt: at,
    completedAt: null,
    boundary: null,
    limited: false,
  };
  categoryState.coverage = { limited: false, gap: false, reason: '', pages: 0 };
  categoryState.scanCursor = null;
  categoryState.scanFloor = null;
  categoryState.scanUpper = null;
  categoryState.committedBoundary = null;
  categoryState.scanInProgress = false;
  categoryState.reasonCode = 'BI_BASELINE';
  categoryState.nextDueAt = at;
}

function stopCategory(categoryState) {
  categoryState.enabled = false;
  categoryState.scanInProgress = false;
  categoryState.scanCursor = null;
  categoryState.scanFloor = null;
  categoryState.scanUpper = null;
  categoryState.reasonCode = 'BI_DISABLED';
  categoryState.nextDueAt = 0;
}

export function createBiliInteractionService({
  store,
  client,
  settings,
  sharedStore = null,
  delivery = null,
  requestPolicy = null,
  requestScope = null,
  isActive = () => true,
  now = () => Date.now(),
  autoSchedule = true,
  setTimeoutImpl = globalThis.setTimeout,
  clearTimeoutImpl = globalThis.clearTimeout,
} = {}) {
  if (!store || typeof store.transaction !== 'function' || typeof store.read !== 'function') {
    throw new TypeError('createBiliInteractionService requires an interaction store');
  }
  if (!client || typeof client.nav !== 'function') {
    throw new TypeError('createBiliInteractionService requires a Bili client');
  }
  if (!settings || typeof settings.current !== 'function' || typeof settings.getBiliCookie !== 'function') {
    throw new TypeError('createBiliInteractionService requires the shared settings API');
  }
  if (requestPolicy !== null && requestScope === null) {
    throw new TypeError('requestScope is required when requestPolicy is supplied');
  }

  let disposed = false;
  let running = false;
  let generation = 0;
  let timer = null;
  let roundPromise = null;
  let verificationPromise = null;
  let verificationGeneration = -1;
  let activeRun = null;
  let verifiedUid = '';
  let verifiedRevision = null;
  let verifiedCookie = '';
  let lastCheckAt = null;
  let lastSuccessAt = null;
  let overallReason = '';
  let rotation = 0;
  let failureReason = '';
  let unsubscribe = null;
  let globalNextRetryAt = 0;
  let navCache = null;
  const disabledCategories = new Set();

  function readConfig() {
    let value = {};
    try { value = settings.current?.() || {}; } catch { value = {}; }
    return {
      enabled: CATEGORIES.filter((category) => value[SETTING_KEYS[category]] === true),
      pollSeconds: clampSeconds(
        value.biliInteractionPollSeconds,
        MIN_INTERACTION_POLL_SECONDS,
        MAX_INTERACTION_POLL_SECONDS,
        DEFAULT_INTERACTION_POLL_SECONDS,
      ),
      followerPollSeconds: clampSeconds(
        value.biliFollowerPollSeconds,
        MIN_FOLLOWER_POLL_SECONDS,
        MAX_FOLLOWER_POLL_SECONDS,
        DEFAULT_FOLLOWER_POLL_SECONDS,
      ),
    };
  }

  function readRevision() {
    try {
      const value = Number(settings.getBiliCookieRevision?.());
      return Number.isFinite(value) ? value : 0;
    } catch { return 0; }
  }

  function cookieValue() {
    try { return String(settings.getBiliCookie?.() || ''); } catch { return ''; }
  }

  function runCurrent(run) {
    if (!run || disposed || generation !== run.generation || isActive() === false) return false;
    if (!running && run.verificationOnly !== true) return false;
    if (readRevision() !== run.revision || cookieValue() !== run.cookie) return false;
    return true;
  }

  function clearVerified() {
    verifiedUid = '';
    verifiedRevision = null;
    verifiedCookie = '';
    navCache = null;
  }

  function cacheMatches(run) {
    return Boolean(navCache
      && navCache.uid
      && navCache.revision === run.revision
      && navCache.cookie === run.cookie
      && now() - navCache.observedAt <= NAV_CACHE_TTL_MS);
  }

  function syncCycleMap(state) {
    return isObject(state?.syncCycles) ? state.syncCycles : {};
  }

  function syncCycleKey(robotKey, fingerprint) {
    return credentialFingerprint(`${robotKey}:${fingerprint}`);
  }

  function nextWorkflowId(robotKey, fingerprint) {
    return `bili-interaction-sync:${credentialFingerprint(
      `${robotKey}:${fingerprint}:${randomUUID()}`,
    )}`;
  }

  function pruneSyncCycles(draft) {
    if (!isObject(draft.syncCycles)) {
      draft.syncCycles = {};
      return;
    }
    const entries = Object.entries(draft.syncCycles);
    if (entries.length <= 8) return;
    entries.sort((left, right) => Number(left[1]?.createdAt || 0) - Number(right[1]?.createdAt || 0));
    for (const [key] of entries.slice(0, entries.length - 8)) delete draft.syncCycles[key];
  }

  async function ensureSyncWorkflow(run, fingerprint) {
    if (!fingerprint) return '';
    const robotKey = store.read((state) => state.robotKey);
    const key = syncCycleKey(robotKey, fingerprint);
    const existing = store.read((state) => {
      const value = syncCycleMap(state)[key]?.workflowId;
      return typeof value === 'string' && value ? value : '';
    });
    if (existing) return existing;
    const workflowId = nextWorkflowId(robotKey, fingerprint);
    await store.transaction((draft) => {
      if (!isObject(draft.syncCycles)) draft.syncCycles = {};
      if (!draft.syncCycles[key]) {
        draft.syncCycles[key] = { workflowId, createdAt: now(), completed: {} };
      }
      pruneSyncCycles(draft);
    }, { guard: () => runCurrent(run) });
    return store.read((state) => syncCycleMap(state)[key]?.workflowId || workflowId);
  }

  async function rotateSyncWorkflow(run, fingerprint) {
    if (!fingerprint) return '';
    const robotKey = store.read((state) => state.robotKey);
    const key = syncCycleKey(robotKey, fingerprint);
    const workflowId = nextWorkflowId(robotKey, fingerprint);
    await store.transaction((draft) => {
      if (!isObject(draft.syncCycles)) draft.syncCycles = {};
      draft.syncCycles[key] = { workflowId, createdAt: now(), completed: {} };
      pruneSyncCycles(draft);
    }, { guard: () => runCurrent(run) });
    return workflowId;
  }

  function verificationMatchesCurrent(uid = '') {
    const currentCookie = cookieValue();
    return Boolean(
      verifiedUid
      && (!uid || uid === verifiedUid)
      && verifiedRevision === readRevision()
      && verifiedCookie === currentCookie
      && currentCookie,
    );
  }

  async function policyScope(run) {
    if (!requestScope) return null;
    try {
      const scoped = await requestScope({
        cookie: run.cookie,
        kind: 'data',
        requestKey: 'bili-interaction:verify',
        workflowId: run.workflowId,
      });
      if (isObject(scoped)) run.policyScope = { ...scoped, workflowId: run.workflowId };
      return isObject(scoped) ? { ...scoped, workflowId: run.workflowId } : null;
    } catch {
      return null;
    }
  }

  async function requestPolicyStatus(run) {
    if (!requestPolicy || typeof requestPolicy.status !== 'function' || typeof requestScope !== 'function') {
      return null;
    }
    try {
      const scoped = run.policyScope || await policyScope(run);
      if (!scoped) return null;
      return await requestPolicy.status({
        ...scoped,
        pollSeconds: readConfig().pollSeconds,
      });
    } catch {
      return null;
    }
  }

  async function waitForSharedPolicy(run) {
    const policy = await requestPolicyStatus(run);
    if (!policy) return true;
    const at = now();
    const nextAllowedAt = Number.isFinite(policy.nextAllowedAt) ? policy.nextAllowedAt : 0;
    if (!policy.paused && nextAllowedAt <= at) {
      globalNextRetryAt = 0;
      return true;
    }
    globalNextRetryAt = Math.max(globalNextRetryAt, nextAllowedAt || at + ERROR_BACKOFF_MS);
    const reason = String(policy.pauseReason || policy.cooldownReason || '');
    overallReason = reason === 'auth' ? 'BI_AUTH'
      : reason === 'challenge' ? 'BI_RISK'
        : reason === 'rejected' ? 'BI_API'
        : 'BI_RATE_LIMIT';
    failureReason = overallReason;
    if (overallReason === 'BI_AUTH') clearVerified();
    return false;
  }

  async function recordSyncSuccess(run, scope) {
    if (!requestPolicy || typeof requestPolicy.recordSyncSuccess !== 'function'
      || !run?.workflowId || !scope || !runCurrent(run)) {
      return { recorded: false };
    }
    try {
      const result = await requestPolicy.recordSyncSuccess({
        ...scope,
        workflowId: run.workflowId,
      });
      if (!runCurrent(run)) return { recorded: false, stale: true };
      return result || { recorded: false };
    } catch {
      return { recorded: false };
    }
  }

  async function completeVisibleCycle(run, uid, config, results) {
    if (!runCurrent(run) || !results.length) return;
    const robotKey = store.read((state) => state.robotKey);
    const fingerprint = credentialFingerprint(run.cookie);
    const key = syncCycleKey(robotKey, fingerprint);
    const complete = await store.transaction((draft) => {
      const cycle = draft.syncCycles?.[key];
      const account = draft.accounts?.[uid];
      if (!cycle || cycle.workflowId !== run.workflowId || draft.currentUid !== uid || !account) return false;
      cycle.completed ||= {};
      for (const result of results) {
        if (!result.gap && !result.scanInProgress) cycle.completed[result.category] = true;
      }
      return config.enabled.every((category) => cycle.completed[category] === true
        && account.categories[category].baseline.phase === 'complete'
        && !account.categories[category].scanInProgress
        && !account.categories[category].coverage.gap);
    }, { guard: () => runCurrent(run) });
    if (!complete || !runCurrent(run)) return;
    const outcome = await recordSyncSuccess(run, run.policyScope);
    if (outcome?.recorded !== false && runCurrent(run)) await rotateSyncWorkflow(run, fingerprint);
  }

  async function verifyCredential(run, { force = false } = {}) {
    if (!runCurrent(run) || !(await waitForSharedPolicy(run))) return null;
    if (!force && cacheMatches(run)) {
      const cached = navCache;
      verifiedUid = cached.uid;
      verifiedRevision = run.revision;
      verifiedCookie = run.cookie;
      run.trustedServerAt = cached.serverTime;
      run.trustedObservedAt = cached.observedAt;
      return { mid: cached.uid, serverTime: cached.serverTime };
    }
    const startedAt = now();
    const nav = await client.nav(run.cookie, {
      signal: run.controller.signal,
      expiresAt: startedAt + ROUND_DEADLINE_MS,
      workflowId: run.workflowId,
    });
    const observedAt = now();
    if (!runCurrent(run)) return null;
    const uid = safeUid(nav?.mid);
    if (!uid) throw new BiliInteractionStoreError('BI_AUTH', '互动账号验证失败');
    const serverTime = Number.isFinite(nav?.serverTime)
      ? Math.max(0, nav.serverTime + Math.max(0, observedAt - startedAt))
      : null;
    run.trustedServerAt = serverTime;
    run.trustedObservedAt = observedAt;
    navCache = {
      uid,
      revision: run.revision,
      cookie: run.cookie,
      serverTime,
      observedAt,
    };
    verifiedUid = uid;
    verifiedRevision = run.revision;
    verifiedCookie = run.cookie;
    globalNextRetryAt = 0;
    return { mid: uid, serverTime: nav?.serverTime };
  }

  function trustedRequestTime(run, at = now()) {
    if (!Number.isFinite(run?.trustedServerAt) || !Number.isFinite(run?.trustedObservedAt)) return null;
    return run.trustedServerAt + Math.max(0, at - run.trustedObservedAt);
  }

  function clearTimer() {
    if (timer === null) return;
    try { clearTimeoutImpl(timer); } catch {}
    timer = null;
  }

  function schedule(delay) {
    if (!autoSchedule || disposed || !running) return;
    clearTimer();
    timer = setTimeoutImpl(() => {
      timer = null;
      if (running && !disposed) runCheck(false).catch(() => {});
    }, Math.max(1, Math.floor(Number(delay) || 1)));
    timer?.unref?.();
  }

  function nextWakeDelay() {
    try {
      const config = readConfig();
      const state = store.current();
      const account = state.currentUid ? state.accounts[state.currentUid] : null;
      const at = now();
      let next = globalNextRetryAt > at ? globalNextRetryAt : Infinity;
      for (const category of config.enabled) {
        const categoryState = account?.categories?.[category];
        if (!categoryState || categoryState.reasonCode === 'BI_DISABLED') continue;
        const due = Number(categoryState.nextDueAt);
        if (!Number.isFinite(due) || due <= at) {
          if (globalNextRetryAt <= at) next = at + ERROR_BACKOFF_MS;
        }
        if (Number.isFinite(due) && due > at) next = Math.min(next, due);
      }
      return Number.isFinite(next)
        ? Math.max(1, next - at)
        : intervalSeconds('like', config) * 1000;
    } catch {
      return 1000;
    }
  }

  function scheduleNext() {
    if (!running || disposed || !autoSchedule) return;
    schedule(nextWakeDelay());
  }

  function enabledAt(category, config) {
    return config.enabled.includes(category);
  }

  function accountEpoch(robotKey, uid, fingerprint) {
    return stableHash(`${robotKey}\0${uid}\0${fingerprint}`).slice(0, 32);
  }

  function prepareAccount(run, uid, fingerprint, config, at) {
    const robotKey = store.read((state) => state.robotKey);
    const epoch = accountEpoch(robotKey, uid, fingerprint);
    return store.transaction((draft) => {
      if (!isObject(draft.accounts[uid])) {
        draft.accounts[uid] = createInteractionAccount(epoch);
      }
      const account = draft.accounts[uid];
      if (!account.accountEpoch) account.accountEpoch = epoch;
      draft.currentUid = uid;
      for (const category of CATEGORIES) {
        const categoryState = ensureCategory(account, category);
        const enabled = enabledAt(category, config);
        if (enabled && !categoryState.enabled) beginCategory(categoryState, at, epoch);
        else if (!enabled && categoryState.enabled) stopCategory(categoryState);
      }
      return { epoch, account: accountEpochSnapshot(account) };
    }, { guard: () => runCurrent(run) });
  }

  async function persistCategoryConfig(config, at, configGeneration) {
    let snapshot;
    try { snapshot = store.current(); } catch { return false; }
    const uid = safeUid(snapshot?.currentUid);
    if (!uid) return false;
    await store.transaction((draft) => {
      if (draft.currentUid !== uid) throw new BiliInteractionStoreError('BI_STALE', '互动账号已切换');
      if (!isObject(draft.accounts[uid])) {
        draft.accounts[uid] = createInteractionAccount();
      }
      const account = draft.accounts[uid];
      for (const category of CATEGORIES) {
        const categoryState = ensureCategory(account, category);
        const enabled = enabledAt(category, config);
        if (enabled && (!categoryState.enabled || disabledCategories.has(category))) {
          beginCategory(categoryState, at, account.accountEpoch || '');
        } else if (!enabled && categoryState.enabled) {
          stopCategory(categoryState);
        } else {
          categoryState.enabled = enabled;
          if (!enabled) categoryState.reasonCode = 'BI_DISABLED';
        }
      }
      for (const cycle of Object.values(draft.syncCycles || {})) cycle.completed = {};
      return true;
    }, { guard: () => !disposed && generation === configGeneration && isActive() !== false });
    return true;
  }

  function accountEpochSnapshot(account) {
    return {
      epoch: account.accountEpoch,
      categories: Object.fromEntries(CATEGORIES.map((category) => [
        category,
        {
          enabled: account.categories?.[category]?.enabled === true,
          scanCursor: account.categories?.[category]?.scanCursor ?? null,
          scanInProgress: account.categories?.[category]?.scanInProgress === true,
          nextDueAt: account.categories?.[category]?.nextDueAt ?? 0,
          baseline: account.categories?.[category]?.baseline ?? null,
        },
      ])),
    };
  }

  function categorySnapshot(uid, category) {
    return store.read((state) => {
      const value = state.accounts?.[uid]?.categories?.[category];
      return value ? JSON.parse(JSON.stringify(value)) : createCategoryState();
    });
  }

  function eligibleCategories(account, config, at, manual) {
    const enabled = new Set(CATEGORIES.filter((category) => {
      const value = account.categories?.[category];
      if (!value?.enabled) return false;
      if (manual) return true;
      const due = Number(value.nextDueAt);
      return !Number.isFinite(due) || due <= at;
    }));
    return CATEGORIES
      .map((_, index) => CATEGORIES[(rotation + index) % CATEGORIES.length])
      .filter((category) => enabled.has(category));
  }

  async function requestPage(run, uid, category, categoryState, config, at, manual) {
    const method = categoryMethod(category);
    if (typeof client[method] !== 'function') {
      throw new BiliInteractionStoreError('BI_UNSUPPORTED', '互动接口不受当前客户端支持');
    }
    const deadline = at + ROUND_DEADLINE_MS;
    const options = {
      signal: run.controller.signal,
      expiresAt: deadline,
      workflowId: run.workflowId,
    };
    const headProbe = shouldProbeHead(categoryState);
    const resuming = !headProbe && hasResumeScan(categoryState);
    if (category === 'follow') {
      const page = resuming
        ? Math.max(1, Math.floor(Number(categoryState.scanCursor?.page) || 1))
        : 1;
      return {
        response: await client[method](run.cookie, {
          ...options,
          accountUid: uid,
          page,
          size: 50,
        }),
        scanMode: headProbe ? 'head' : resuming ? 'resume' : 'start',
      };
    }
    const cursor = resuming && isObject(categoryState.scanCursor)
      ? JSON.parse(JSON.stringify(categoryState.scanCursor))
      : null;
    return {
      response: await client[method](run.cookie, { ...options, cursor }),
      scanMode: headProbe ? 'head' : resuming ? 'resume' : 'start',
    };
  }

  function queueEvent(draft, uid, event, at) {
    const account = draft.accounts?.[uid];
    if (!account) throw new BiliInteractionStoreError('BI_STALE', '互动账号分区不存在');
    if (!isObject(account.events)) account.events = {};
    for (const [existingKey, existing] of Object.entries(account.events)) {
      if (existing?.state === 'queued' && !existing.batchKey
        && existing.category === event.category && existing.identity === event.identity) {
        delete account.events[existingKey];
      }
    }
    const key = eventKey(draft.robotKey, uid, event);
    if (isObject(account.events[key])) return { key, queued: false };
    account.events[key] = {
      ...JSON.parse(JSON.stringify(event)),
      key,
      shortId: shortEventId(key),
      state: 'queued',
      createdAt: at,
      updatedAt: at,
      batchKey: '',
    };
    return { key, queued: true };
  }

  function commitRegularPage(run, uid, category, events, response, at, interval, trustedAt, scanMode) {
    return store.transaction((draft) => {
      const account = draft.accounts?.[uid];
      if (draft.currentUid !== uid || !account) {
        throw new BiliInteractionStoreError('BI_STALE', '互动账号已切换');
      }
      const categoryState = ensureCategory(account, category);
      if (!categoryState.enabled) {
        throw new BiliInteractionStoreError('BI_STALE', '互动类别已关闭');
      }
      const baseline = categoryState.baseline;
      const nextCursor = pageCursor(response.cursor);
      let limited = response.limited === true;
      let gap = response.gap === true;
      let reason = limited ? 'BI_VISIBLE_WINDOW' : gap ? 'BI_GAP' : '';
      let queuedCount = 0;
      const queueIfNewer = (event, previous) => {
        const queued = previous ? isNewActivity(previous, event) : true;
        if (!queued) return false;
        const result = queueEvent(draft, uid, event, at);
        if (result.queued) queuedCount += 1;
        categoryState.observations[event.identity] = observationFor(event, previous, result.queued);
        return true;
      };

      if (baseline.phase === 'complete' && !Number.isFinite(baseline.boundary)
        && Number.isFinite(trustedAt)) {
        const boundary = Math.floor(trustedAt / 1000) * 1000;
        baseline.boundary = boundary;
        categoryState.committedBoundary = boundary;
      }

      if (baseline.phase !== 'complete') {
        const boundary = Number.isFinite(trustedAt)
          ? Math.floor(trustedAt / 1000) * 1000
          : null;
        const sameSecond = boundary !== null
          && events.some((event) => Number.isFinite(event.sourceAt)
            && event.sourceAt * 1000 === boundary);
        baseline.phase = 'complete';
        baseline.startedAt = Number.isFinite(baseline.startedAt) ? baseline.startedAt : at;
        baseline.completedAt = at;
        baseline.boundary = boundary;
        baseline.limited = limited || boundary === null || sameSecond || events.unordered === true
          || response.isEnd !== true
          || events.some((event) => !Number.isFinite(event.sourceAt));
        categoryState.committedBoundary = boundary;
        categoryState.scanFloor = null;
        categoryState.scanUpper = null;
        categoryState.coverage.limited = baseline.limited;
        categoryState.coverage.gap = gap;
        categoryState.coverage.reason = gap ? 'BI_GAP' : baseline.limited
          ? (boundary === null || sameSecond || events.unordered
            ? 'BI_AMBIGUOUS_TIME' : 'BI_BASELINE') : '';
        limited = baseline.limited;
        reason = categoryState.coverage.reason;

        for (const event of events) {
          const identity = safeIdentity(event.identity);
          const observed = categoryState.observations[identity];
          if (!observed || isNewActivity(observed, event)) {
            const eventMs = Number.isFinite(event.sourceAt) ? event.sourceAt * 1000 : null;
            const queued = eventMs !== null && boundary !== null && eventMs > boundary;
            if (queued && queueEvent(draft, uid, event, at).queued) queuedCount += 1;
            categoryState.observations[identity] = observationFor(event, observed, queued);
          }
        }
        categoryState.scanCursor = null;
        categoryState.scanInProgress = false;
      } else if (category === 'follow') {
        const currentPage = hasResumeScan(categoryState) && Number.isFinite(categoryState.scanCursor?.page)
          ? Math.max(1, Math.floor(categoryState.scanCursor.page)) : 1;
        const resuming = (categoryState.scanInProgress || categoryState.coverage.gap)
          && Number.isFinite(categoryState.scanFloor) && Number.isFinite(categoryState.scanUpper);
        const boundary = resuming ? categoryState.scanFloor
          : Number.isFinite(categoryState.committedBoundary)
            ? categoryState.committedBoundary : baseline.boundary;
        const upper = resuming ? categoryState.scanUpper
          : Number.isFinite(trustedAt) ? trustedAt : null;
        categoryState.scanFloor = boundary;
        categoryState.scanUpper = upper;
        if (!Number.isFinite(boundary)) {
          limited = true;
          reason = 'BI_AMBIGUOUS_TIME';
        }
        for (const event of events) {
          const identity = safeIdentity(event.identity);
          const previous = categoryState.observations[identity];
          const newer = !previous || isNewActivity(previous, event);
          const eventMs = sourceMilliseconds(event);
          const queued = Boolean(newer && eventMs !== null && Number.isFinite(boundary)
            && eventMs > boundary);
          if (queued && queueEvent(draft, uid, event, at).queued) queuedCount += 1;
          if (eventMs === null) {
            limited = true;
            reason = 'BI_AMBIGUOUS_TIME';
          }
          if (newer) {
            categoryState.observations[identity] = observationFor(event, previous, queued);
          }
        }
        const total = Number.isFinite(response.total) ? response.total : null;
        if (events.unordered) {
          limited = true;
          reason = 'BI_AMBIGUOUS_TIME';
        }
        // The follower endpoint is a mutable visible window, so even an exhausted
        // response is not proof of complete historical coverage.
        limited = true;
        reason ||= 'BI_VISIBLE_WINDOW';
        categoryState.coverage.limited = categoryState.coverage.limited || limited;
        categoryState.coverage.reason = reason;
        const nextPage = currentPage + 1;
        const returnedCursor = pageCursor(response.cursor);
        if (scanMode !== 'head' && response.isEnd !== true
          && (events.length === 0 || response.gap === true)) {
          gap = true;
          reason = 'BI_CURSOR_STALL';
          categoryState.scanCursor = { page: currentPage, size: 50 };
          categoryState.scanInProgress = false;
        } else if (scanMode !== 'head') {
          categoryState.scanCursor = response.isEnd === true
            ? null : returnedCursor || { page: nextPage, size: 50 };
          categoryState.scanInProgress = response.isEnd !== true;
          if (response.isEnd === true && !gap) {
            categoryState.coverage.gap = false;
            if (Number.isFinite(upper)) categoryState.committedBoundary = upper;
            categoryState.scanFloor = null;
            categoryState.scanUpper = null;
          }
        } else {
          categoryState.scanInProgress = true;
        }
        categoryState.coverage.limited = true;
        categoryState.coverage.gap = categoryState.coverage.gap || gap;
        categoryState.coverage.reason = reason;
      } else {
        const previousBoundary = Number.isFinite(categoryState.committedBoundary)
          ? categoryState.committedBoundary
          : baseline.boundary;
        const resuming = (categoryState.scanInProgress === true || categoryState.coverage?.gap === true)
          && Number.isFinite(categoryState.scanFloor)
          && Number.isFinite(categoryState.scanUpper);
        const floor = resuming ? categoryState.scanFloor
          : Number.isFinite(previousBoundary) ? previousBoundary : null;
        const upper = resuming ? categoryState.scanUpper
          : Number.isFinite(trustedAt) ? trustedAt : null;
        categoryState.scanFloor = floor;
        categoryState.scanUpper = upper;
        categoryState.scanInProgress = true;
        if (events.unordered) {
          limited = true;
          reason = 'BI_AMBIGUOUS_TIME';
        }
        for (const event of events) {
          const identity = safeIdentity(event.identity);
          const previous = categoryState.observations[identity];
          const newer = !previous || isNewActivity(previous, event);
          const eventMs = sourceMilliseconds(event);
          if (eventMs === null) {
            limited = true;
            reason ||= 'BI_AMBIGUOUS_TIME';
            if (newer) categoryState.observations[identity] = observationFor(event, previous, false);
          } else if (!Number.isFinite(floor)) {
            limited = true;
            reason ||= 'BI_AMBIGUOUS_TIME';
            if (newer) categoryState.observations[identity] = observationFor(event, previous, false);
          } else if (previous && newer) {
            // A known aggregate may gain participants without changing its
            // timestamp. isNewActivity already rejects time/count regression.
            queueIfNewer(event, previous);
          } else if (eventMs > floor) {
            if (newer) queueIfNewer(event, previous);
          } else if (eventMs === floor && newer) {
            // A different item in the boundary second is discoverable after the
            // baseline, but the second itself cannot prove strict ordering.
            limited = true;
            reason ||= 'BI_AMBIGUOUS_TIME';
            queueIfNewer(event, previous);
          } else if (newer) {
            categoryState.observations[identity] = observationFor(event, previous, false);
          }
        }
        const requestedCursor = hasResumeScan(categoryState)
          ? categoryState.scanCursor : null;
        if (scanMode !== 'head' && !response.isEnd && events.length === 0) {
          gap = true;
          reason = 'BI_CURSOR_STALL';
          categoryState.scanCursor = requestedCursor;
          categoryState.scanInProgress = false;
        } else if (scanMode !== 'head' && !response.isEnd
          && (sameCursor(requestedCursor, nextCursor) || nextCursor === null)) {
          gap = true;
          reason = 'BI_CURSOR_STALL';
          categoryState.scanInProgress = false;
          categoryState.scanCursor = requestedCursor;
        } else if (scanMode !== 'head') {
          categoryState.scanCursor = response.isEnd ? null : nextCursor;
          categoryState.scanInProgress = !response.isEnd;
        }
        if (scanMode !== 'head' && response.isEnd === true && !gap) {
          if (Number.isFinite(upper)) categoryState.committedBoundary = upper;
          categoryState.scanFloor = null;
          categoryState.scanUpper = null;
          categoryState.scanCursor = null;
          categoryState.scanInProgress = false;
          categoryState.coverage.gap = false;
        }
        categoryState.coverage.limited = categoryState.coverage.limited || limited;
        categoryState.coverage.gap = categoryState.coverage.gap || gap;
        if (reason) categoryState.coverage.reason = reason;
      }

      categoryState.coverage.pages = Math.max(0, Number(categoryState.coverage.pages) || 0) + 1;
      categoryState.lastCheckAt = at;
      categoryState.nextDueAt = at + interval * 1000;
      categoryState.reasonCode = gap ? 'BI_CURSOR_STALL'
        : limited ? reason || 'BI_VISIBLE_WINDOW'
          : '';
      if (!gap) categoryState.lastSuccessAt = at;
      return {
        category,
        queued: queuedCount,
        limited,
        gap,
        scanInProgress: categoryState.scanInProgress,
      };
    }, { guard: () => runCurrent(run) });
  }

  function markCategoryFailure(run, uid, category, error, at) {
    const code = normalizeStatusError(error);
    const nextAttemptAt = retryAtFor(error, at);
    return store.transaction((draft) => {
      const account = draft.accounts?.[uid];
      if (draft.currentUid !== uid || !account) return false;
      const categoryState = ensureCategory(account, category);
      categoryState.lastCheckAt = at;
      categoryState.nextDueAt = nextAttemptAt;
      categoryState.reasonCode = code;
      if (code === 'BI_RESPONSE' || code === 'BI_CONTENT' || code === 'BI_AMBIGUOUS_TIME') {
        categoryState.coverage.limited = true;
        categoryState.coverage.reason = code;
      }
      return true;
    }, { guard: () => runCurrent(run) }).catch(() => false);
  }

  async function runRound(run) {
    await readiness;
    if (!runCurrent(run)) return;
    if (globalNextRetryAt > now()) {
      overallReason = overallReason || 'BI_RATE_LIMIT';
      failureReason = overallReason;
      return;
    }
    const config = readConfig();
    lastCheckAt = now();
    if (!config.enabled.length) {
      overallReason = 'BI_DISABLED';
      return;
    }
    if (!cookieValue()) {
      overallReason = 'BI_NO_COOKIE';
      return;
    }
    let nav;
    try {
      run.workflowId = await ensureSyncWorkflow(run, credentialFingerprint(run.cookie));
      if (!runCurrent(run)) return;
      await policyScope(run);
      if (!runCurrent(run)) return;
      nav = await verifyCredential(run);
    } catch (error) {
      if (!runCurrent(run)) return;
      overallReason = normalizeStatusError(error);
      failureReason = overallReason;
      globalNextRetryAt = Math.max(globalNextRetryAt, retryAtFor(error, now()));
      if (overallReason === 'BI_AUTH') {
        clearVerified();
      }
      return;
    }
    if (!runCurrent(run) || !nav) return;
    const uid = safeUid(nav.mid);
    if (!uid) return;
    const prepared = await prepareAccount(
      run,
      uid,
      credentialFingerprint(run.cookie),
      config,
      now(),
    );
    if (!runCurrent(run)) return;
    const categories = eligibleCategories(prepared.account, config, now(), run.manual);
    let anyFailure = false;
    let authFailure = false;
    const completedPages = [];
    for (const category of categories) {
      if (!runCurrent(run)) return;
      const categoryState = categorySnapshot(uid, category);
      const requestStartedAt = now();
      try {
        const { response, scanMode } = await requestPage(
          run, uid, category, categoryState, config, requestStartedAt, run.manual,
        );
        if (!runCurrent(run)) return;
        const events = normalizedItems(category, response, now());
        if (!runCurrent(run)) return;
        const result = await commitRegularPage(
          run,
          uid,
          category,
          events,
          response,
          now(),
          intervalSeconds(category, config),
          trustedRequestTime(run, requestStartedAt),
          scanMode,
        );
        if (result && scanMode !== 'head') completedPages.push(result);
        if (result?.gap) {
          anyFailure = true;
          failureReason = 'BI_CURSOR_STALL';
        }
      } catch (error) {
        if (!runCurrent(run)) return;
        anyFailure = true;
        failureReason = normalizeStatusError(error);
        await markCategoryFailure(run, uid, category, error, now());
        if (failureReason === 'BI_AUTH') {
          clearVerified();
          authFailure = true;
          overallReason = 'BI_AUTH';
          globalNextRetryAt = Math.max(globalNextRetryAt, retryAtFor(error, now()));
          break;
        }
        const policyOpen = await waitForSharedPolicy(run);
        if (!policyOpen) {
          authFailure = overallReason === 'BI_AUTH';
          if (authFailure) clearVerified();
          break;
        }
      }
    }
    rotation = (rotation + 1) % CATEGORIES.length;
    if (!anyFailure) {
      overallReason = '';
      lastSuccessAt = now();
      failureReason = '';
    } else {
      overallReason = failureReason || 'BI_ERROR';
      lastSuccessAt = lastSuccessAt || null;
    }
    if (!anyFailure && runCurrent(run)) {
      await completeVisibleCycle(run, uid, config, completedPages);
    }
    if (delivery && typeof delivery.pump === 'function' && !authFailure) {
      try {
        await delivery.pump({
          guard: () => runCurrent(run),
          enabledCategories: config.enabled,
          accountUid: uid,
        });
      } catch {}
    }
    if (!authFailure) {
      try { await store.prune?.(now(), { guard: () => runCurrent(run) }); } catch {}
    }
  }

  function runCheck(manual) {
    if (disposed) return Promise.resolve(status());
    if (verificationPromise) return verificationPromise.then(() => runCheck(manual));
    if (globalNextRetryAt > now()) {
      overallReason = overallReason || 'BI_RATE_LIMIT';
      failureReason = overallReason;
      return Promise.resolve(status());
    }
    if (!running) {
      const config = readConfig();
      if (!config.enabled.length) return Promise.resolve(status());
      running = true;
    }
    if (roundPromise) return roundPromise;
    const run = {
      generation,
      revision: readRevision(),
      controller: new AbortController(),
      manual: manual === true,
      verificationOnly: false,
      workflowId: `bili-interaction:${randomUUID()}`,
    };
    run.cookie = cookieValue();
    activeRun = run;
    let promise;
    promise = (async () => {
      try {
        await runRound(run);
      } catch (error) {
        if (runCurrent(run)) overallReason = normalizeStatusError(error);
      } finally {
        if (activeRun === run) activeRun = null;
        if (roundPromise === promise) roundPromise = null;
        if (running && !disposed) scheduleNext();
      }
      return status();
    })();
    roundPromise = promise;
    return promise;
  }

  function verifyAccount() {
    if (verificationPromise && verificationGeneration === generation) return verificationPromise;
    const currentGeneration = generation;
    const previousRound = roundPromise;
    const previousVerification = verificationPromise;
    const promise = (async () => {
      await Promise.allSettled([previousRound, previousVerification]);
      if (disposed || generation !== currentGeneration) return status();
      return verifyAccountRound();
    })();
    verificationGeneration = currentGeneration;
    verificationPromise = promise;
    promise.finally(() => {
      if (verificationPromise === promise) verificationPromise = null;
    }).catch(() => {});
    return promise;
  }

  async function verifyAccountRound() {
    await readiness;
    if (disposed || isActive() === false) return status();
    const cookie = cookieValue();
    if (!cookie) {
      clearVerified();
      overallReason = 'BI_NO_COOKIE';
      failureReason = overallReason;
      return status();
    }
    const config = readConfig();
    const wasRunning = running;
    const run = {
      generation,
      revision: readRevision(),
      cookie,
      controller: new AbortController(),
      manual: true,
      verificationOnly: true,
      workflowId: `bili-interaction:${randomUUID()}`,
    };
    activeRun = run;
    try {
      if (globalNextRetryAt > now()) return status();
      run.workflowId = await ensureSyncWorkflow(run, credentialFingerprint(run.cookie));
      if (!runCurrent(run)) return status();
      await policyScope(run);
      if (!runCurrent(run)) return status();
      const nav = await verifyCredential(run);
      if (!runCurrent(run) || !nav) return status();
      const uid = safeUid(nav.mid);
      if (!uid) throw new BiliInteractionStoreError('BI_AUTH', '互动账号验证失败');
      await prepareAccount(run, uid, credentialFingerprint(run.cookie), config, now());
      if (!runCurrent(run)) return status();
      lastCheckAt = now();
      if (globalNextRetryAt <= now()) {
        overallReason = '';
        failureReason = '';
      }
    } catch (error) {
      if (!runCurrent(run)) return status();
      overallReason = normalizeStatusError(error);
      failureReason = overallReason;
      globalNextRetryAt = Math.max(globalNextRetryAt, retryAtFor(error, now()));
      if (overallReason === 'BI_AUTH') clearVerified();
    } finally {
      if (activeRun === run) activeRun = null;
      if (wasRunning && running && !disposed) scheduleNext();
    }
    return status();
  }

  function start() {
    if (disposed) return status();
    const config = readConfig();
    running = true;
    if (!config.enabled.length) overallReason = 'BI_DISABLED';
    else if (!cookieValue()) overallReason = 'BI_NO_COOKIE';
    else if (overallReason === 'BI_DISABLED' || overallReason === 'BI_NO_COOKIE') overallReason = '';
    if (autoSchedule && config.enabled.length) schedule(1);
    return status();
  }

  function pause(reason = 'BI_PAUSED') {
    running = false;
    generation += 1;
    clearTimer();
    try { activeRun?.controller?.abort(); } catch {}
    activeRun = null;
    overallReason = safeCode(reason);
    return status();
  }

  function deactivate() {
    if (disposed) return status();
    disposed = true;
    generation += 1;
    clearTimer();
    try { activeRun?.controller?.abort(); } catch {}
    activeRun = null;
    running = false;
    try { unsubscribe?.(); } catch {}
    try { delivery?.deactivate?.(); } catch {}
    overallReason = 'BI_PAUSED';
    return status();
  }

  async function flush() {
    await Promise.allSettled([roundPromise, verificationPromise]);
    await store.flush?.();
    await delivery?.flush?.();
  }

  async function configChanged() {
    if (disposed) return status();
    const configGeneration = ++generation;
    clearTimer();
    try { activeRun?.controller?.abort(); } catch {}
    activeRun = null;
    const config = readConfig();
    for (const category of CATEGORIES) {
      if (!config.enabled.includes(category)) disabledCategories.add(category);
    }
    let configPersisted = false;
    try {
      configPersisted = await persistCategoryConfig(config, now(), configGeneration);
    } catch {
      if (disposed || generation !== configGeneration) return status();
      overallReason = 'BI_WRITE_FAILED';
      failureReason = overallReason;
      running = false;
      return status();
    }
    if (disposed || generation !== configGeneration) return status();
    for (const category of config.enabled) disabledCategories.delete(category);
    if (!config.enabled.length) {
      running = false;
      overallReason = 'BI_DISABLED';
      return status();
    }
    running = true;
    overallReason = !cookieValue() ? 'BI_NO_COOKIE'
      : globalNextRetryAt > now() ? (overallReason || 'BI_RATE_LIMIT') : '';
    if (autoSchedule) {
      if (!configPersisted) schedule(1);
      else scheduleNext();
    }
    return status();
  }

  function categoryStatus(value, configEnabled, authBlocked, cooling) {
    let state = 'disabled';
    if (configEnabled) {
      if (authBlocked || cooling) state = 'paused';
      else if (value?.scanInProgress) state = 'scanning';
      else if (value?.baseline?.phase !== 'complete') state = 'initializing';
      else if (value.coverage?.gap) state = 'error';
      else if (value.coverage?.limited) state = 'limited';
      else if (['BI_AUTH', 'BI_NETWORK', 'BI_TIMEOUT', 'BI_HTTP', 'BI_RATE_LIMIT',
        'BI_API', 'BI_RISK', 'BI_BUDGET', 'BI_RESPONSE', 'BI_CONTENT'].includes(value.reasonCode)) state = 'paused';
      else state = 'watching';
    }
    return {
      enabled: configEnabled === true,
      state,
      baseline: value?.baseline ? {
        phase: value.baseline.phase,
        startedAt: value.baseline.startedAt ?? null,
        completedAt: value.baseline.completedAt ?? null,
        limited: value.baseline.limited === true,
      } : { phase: 'idle', startedAt: null, completedAt: null, limited: false },
      coverage: value?.coverage ? {
        limited: value.coverage.limited === true,
        gap: value.coverage.gap === true,
        reason: safeCode(value.coverage.reason),
        pages: Math.max(0, Number(value.coverage.pages) || 0),
      } : { limited: false, gap: false, reason: '', pages: 0 },
      lastCheckAt: value?.lastCheckAt ?? null,
      lastSuccessAt: value?.lastSuccessAt ?? null,
      nextDueAt: value?.nextDueAt ?? null,
      reasonCode: value?.reasonCode ? safeCode(value.reasonCode) : '',
      unfinished: 0,
    };
  }

  function status() {
    const config = readConfig();
    let snapshot = null;
    try { snapshot = store.current(); } catch { snapshot = null; }
    const available = Boolean(snapshot);
    const uid = snapshot?.currentUid || verifiedUid || '';
    const account = uid && snapshot?.accounts?.[uid] ? snapshot.accounts[uid] : null;
    const authBlocked = !cookieValue() || !verificationMatchesCurrent(uid)
      || overallReason === 'BI_AUTH';
    const at = now();
    const cooling = globalNextRetryAt > at;
    const categories = {};
    const accountEvents = account?.events && isObject(account.events) ? account.events : {};
    for (const category of CATEGORIES) {
      categories[category] = categoryStatus(
        account?.categories?.[category],
        config.enabled.includes(category),
        authBlocked,
        cooling,
      );
      categories[category].unfinished = Object.values(accountEvents)
        .filter((event) => event.category === category && event.state !== 'sent').length;
    }
    const accountBatches = account?.batches && isObject(account.batches) ? account.batches : {};
    const events = Object.values(accountEvents);
    const batches = Object.values(accountBatches);
    const queue = {
      unfinished: events.filter((event) => event.state !== 'sent').length,
      queued: events.filter((event) => event.state === 'queued').length,
      pending: batches.filter((batch) => batch.state === 'pending').length,
      unknown: batches.filter((batch) => batch.state === 'unknown').length,
      sent: events.filter((event) => event.state === 'sent').length,
    };
    const enabledStates = config.enabled.map((category) => account?.categories?.[category]).filter(Boolean);
    const anyLimited = enabledStates.some((value) => value.coverage?.limited || value.coverage?.gap);
    const initializing = config.enabled.length > 0
      && (!account || enabledStates.some((value) => value.baseline?.phase !== 'complete'));
    let state = 'disabled';
    if (!available) state = 'error';
    else if (!config.enabled.length) state = 'disabled';
    else if (!running) state = 'paused';
    else if (!cookieValue()) state = 'waiting_login';
    else if (cooling || authBlocked) state = 'paused';
    else if (activeRun || enabledStates.some((value) => value.scanInProgress)) state = 'scanning';
    else if (initializing) state = 'initializing';
    else if (anyLimited) state = 'watching_limited';
    else state = 'watching';
    const checkTimes = enabledStates.map((value) => value.lastCheckAt).filter(Number.isFinite);
    const successTimes = enabledStates.map((value) => value.lastSuccessAt).filter(Number.isFinite);
    const dueTimes = enabledStates.map((value) => Number(value.nextDueAt))
      .filter((value) => Number.isFinite(value) && value > 0);
    const target = snapshot?.target || { kind: 'c2c', groupId: '', version: 0 };
    return {
      available,
      state,
      reasonCode: safeCode(overallReason || failureReason || ''),
      account: {
        loggedIn: Boolean(cookieValue()),
        verified: verificationMatchesCurrent(uid),
      },
      categories,
      queue,
      target: {
        kind: target.kind === 'group' ? 'group' : 'c2c',
        ...(target.kind === 'group' && target.groupId ? { groupId: String(target.groupId) } : {}),
        version: Number(target.version) || 0,
      },
      lastCheckAt: checkTimes.length ? Math.max(...checkTimes) : lastCheckAt,
      lastSuccessAt: successTimes.length ? Math.max(...successTimes) : lastSuccessAt,
      nextRetryAt: globalNextRetryAt > at
        ? globalNextRetryAt
        : dueTimes.length ? Math.min(...dueTimes) : null,
    };
  }

  if (typeof settings.subscribeBiliCookie === 'function') {
    try {
      unsubscribe = settings.subscribeBiliCookie(() => {
        if (disposed) return;
        generation += 1;
        clearTimer();
        try { activeRun?.controller?.abort(); } catch {}
        activeRun = null;
        clearVerified();
        globalNextRetryAt = 0;
        overallReason = cookieValue() ? 'BI_CREDENTIAL_CHANGED' : 'BI_NO_COOKIE';
        if (running && autoSchedule) scheduleNext();
      });
    } catch { unsubscribe = null; }
  }

  const readiness = Promise.all([
    settings.ready ? settings.ready : Promise.resolve(),
    store.ready ? store.ready : Promise.resolve(),
  ]).then(() => {
    if (!disposed && readConfig().enabled.length) start();
    return api;
  }).catch((error) => {
    overallReason = normalizeStatusError(error);
    throw error;
  });
  readiness.catch(() => {});

  const api = {
    ready: readiness,
    start,
    check: (options = {}) => {
      const manual = options !== false && options?.manual !== false;
      return runCheck(manual);
    },
    configChanged,
    verifyAccount,
    pause,
    deactivate,
    flush,
    status,
  };
  return api;
}
