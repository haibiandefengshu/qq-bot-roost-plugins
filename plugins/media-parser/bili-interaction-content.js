import { createHash } from 'node:crypto';
import { canonicalId } from './bili-client.js';

const CATEGORIES = new Set(['like', 'reply', 'follow']);
const BILIBILI_HOSTS = new Set([
  'bilibili.com',
  'www.bilibili.com',
  'm.bilibili.com',
  'message.bilibili.com',
  'space.bilibili.com',
  't.bilibili.com',
  'live.bilibili.com',
]);
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const HAS_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const MAX_URL = 2048;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const SUMMARY_BODY_MAX = 500;
const FULL_BODY_MAX = 6000;
const FULL_REPLY_CONTEXT_MAX = 3000;

export class BiliInteractionContentError extends Error {
  constructor() {
    super('B站互动通知数据无法可靠识别');
    this.name = 'BiliInteractionContentError';
    this.code = 'BI_CONTENT';
  }
}

function invalid() {
  throw new BiliInteractionContentError();
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeText(value, maximum) {
  if (typeof value !== 'string') return '';
  const normalized = value
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL, '')
    .trim();
  const characters = Array.from(normalized);
  return characters.length > maximum ? characters.slice(0, maximum).join('') : normalized;
}

function idOrEmpty(value) {
  if (value === undefined || value === null || value === '') return '';
  try {
    return canonicalId(value);
  } catch {
    return invalid();
  }
}

function requiredId(value) {
  const id = idOrEmpty(value);
  if (!id) invalid();
  return id;
}

function countOf(value) {
  let counter;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) invalid();
    counter = BigInt(value);
  } else if (typeof value === 'string' && /^(0|[1-9]\d{0,39})$/.test(value)) {
    counter = BigInt(value);
  } else {
    invalid();
  }
  if (counter > MAX_SAFE) invalid();
  return Number(counter);
}

function optionalSeconds(value) {
  if (value === undefined || value === null || value === '') return null;
  let seconds;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) invalid();
    seconds = BigInt(value);
  } else if (typeof value === 'string' && /^(0|[1-9]\d{0,39})$/.test(value)) {
    seconds = BigInt(value);
  } else {
    invalid();
  }
  if (seconds > MAX_SAFE) invalid();
  return Number(seconds);
}

function requiredSeconds(value) {
  const seconds = optionalSeconds(value);
  if (seconds === null) invalid();
  return seconds;
}

function observedTimestamp(value) {
  if (!Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}

function stringList(value, {
  coerceString = false, maximumItems = 20, maximumChars = 200,
} = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) invalid();
  return value.slice(0, maximumItems).map((entry) => {
    if (typeof entry === 'string') return safeText(entry, maximumChars);
    if (coerceString && (typeof entry === 'number' || typeof entry === 'bigint')) {
      return safeText(String(entry), maximumChars);
    }
    return invalid();
  });
}

function uniqueStrings(values) {
  return [...new Set(values.filter(Boolean))];
}

function actorData(value, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) invalid();
    return { names: [], uids: [] };
  }
  if (!Array.isArray(value)) invalid();
  const names = [];
  const uids = [];
  for (const actor of value.slice(0, 20)) {
    if (!isObject(actor)) invalid();
    const uid = requiredId(actor.mid);
    const name = safeText(actor.nickname, 200);
    if (!name) invalid();
    names.push(name);
    uids.push(uid);
  }
  return { names: uniqueStrings(names), uids: uniqueStrings(uids) };
}

function withCommentAnchor(link, id) {
  if (!link || !id) return link;
  const url = new URL(link);
  if (url.hash) return link;
  url.hash = `reply${id}`;
  return safeInteractionLink(url.href);
}

export function safeInteractionLink(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || raw.length > MAX_URL || HAS_CONTROL.test(raw)) return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  const authority = raw.match(/^https:\/\/([^/?#]*)/i)?.[1] || '';
  if (!authority || authority.toLowerCase() !== url.host.toLowerCase()) return '';
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
  if (!BILIBILI_HOSTS.has(url.hostname.toLowerCase())) return '';
  const href = url.href;
  if (!href || href.length > MAX_URL || HAS_CONTROL.test(href)) return '';
  return href;
}

function sourceFields(raw) {
  const item = isObject(raw.item) ? raw.item : null;
  if (!item) invalid();
  const objectId = idOrEmpty(item.item_id) || idOrEmpty(item.subject_id);
  return {
    item,
    objectId,
    type: safeText(item.type, 64),
    business: safeText(item.business || item.detail_name, 120),
    title: safeText(item.title || item.detail_title, 512),
    body: safeText(item.desc, 4000),
    link: safeInteractionLink(item.uri || item.native_uri),
  };
}

function eventBase(category, observedAt) {
  return {
    category,
    identity: '',
    sourceRevision: '',
    sourceAt: null,
    observedAt,
    count: 0,
    aggregate: false,
    unavailable: false,
    actorNames: [],
    actorUids: [],
    objectId: '',
    type: '',
    business: '',
    title: '',
    body: '',
    targetContent: '',
    rootContent: '',
    link: '',
  };
}

function normalizeLike(raw, observedAt) {
  const source = sourceFields(raw);
  const actors = actorData(raw.users);
  const body = safeText(source.item.desc, 4000);
  const itemId = idOrEmpty(source.item.item_id);
  const link = source.type === 'reply'
    ? withCommentAnchor(source.link, itemId)
    : source.link;
  return {
    ...eventBase('like', observedAt),
    identity: requiredId(raw.id),
    sourceAt: requiredSeconds(raw.like_time),
    count: countOf(raw.counts),
    aggregate: true,
    actorNames: actors.names,
    actorUids: actors.uids,
    objectId: source.objectId,
    type: source.type,
    business: source.business || '内容',
    title: source.title,
    body,
    link,
  };
}

function normalizeReply(raw, observedAt) {
  const source = sourceFields(raw);
  const user = isObject(raw.user) ? raw.user : null;
  if (!user) invalid();
  const uid = requiredId(user.mid);
  const name = safeText(user.nickname, 200);
  if (!name) invalid();
  const rootId = idOrEmpty(source.item.root_id);
  const sourceId = idOrEmpty(source.item.source_id);
  const linkId = rootId || sourceId;
  return {
    ...eventBase('reply', observedAt),
    identity: requiredId(raw.id),
    sourceAt: requiredSeconds(raw.reply_time),
    count: countOf(raw.counts),
    aggregate: raw.is_multi === 1 || raw.is_multi === true,
    actorNames: [name],
    actorUids: [uid],
    objectId: idOrEmpty(source.item.subject_id),
    type: source.type,
    business: source.business || '回复',
    title: source.title,
    body: safeText(source.item.source_content, 6000),
    targetContent: safeText(source.item.target_reply_content, 3000),
    rootContent: safeText(source.item.root_reply_content, 3000),
    link: withCommentAnchor(source.link, linkId),
  };
}

function normalizeFollow(raw, observedAt) {
  const uid = requiredId(raw.mid);
  const name = safeText(raw.uname, 200);
  if (!name) invalid();
  return {
    ...eventBase('follow', observedAt),
    identity: uid,
    sourceAt: optionalSeconds(raw.mtime),
    actorNames: [name],
    actorUids: [uid],
    objectId: uid,
    type: 'follow',
    business: '粉丝列表',
    title: name,
    body: safeText(raw.sign, 1000),
    link: `https://space.bilibili.com/${uid}`,
  };
}

export function interactionRevision(event) {
  const payload = [
    event?.category,
    event?.identity,
    event?.sourceAt,
    event?.count,
  ];
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function normalizeInteraction(category, raw, { observedAt = Date.now() } = {}) {
  if (!CATEGORIES.has(category) || !isObject(raw)) invalid();
  const observed = observedTimestamp(observedAt);
  let event;
  if (category === 'like') event = normalizeLike(raw, observed);
  else if (category === 'reply') event = normalizeReply(raw, observed);
  else event = normalizeFollow(raw, observed);
  event.sourceRevision = interactionRevision(event);
  return event;
}

export function isNewActivity(previous, next) {
  if (!isObject(previous) || !isObject(next)) return false;
  if (!CATEGORIES.has(previous.category) || previous.category !== next.category) return false;
  if (!previous.identity || previous.identity !== next.identity) return false;
  const previousTime = previous.sourceAt === null ? -1 : previous.sourceAt;
  const nextTime = next.sourceAt === null ? -1 : next.sourceAt;
  const previousCount = Number.isSafeInteger(previous.count) ? previous.count : -1;
  const nextCount = Number.isSafeInteger(next.count) ? next.count : -1;
  if (nextTime < previousTime || nextCount < previousCount) return false;
  return nextTime > previousTime || nextCount > previousCount;
}

function clipped(value, maximum) {
  return safeText(value, maximum);
}

function actorsFor(event) {
  const names = stringList(event?.actorNames, { maximumChars: 200 });
  const count = Number.isSafeInteger(event?.count) && event.count >= 0 ? event.count : 0;
  if (!names.length) return count > 1 ? `${count} 人` : '有人';
  if (count > names.length) return `${names.join('、')} 等 ${count} 人`;
  return names.join('、');
}

function shortIdOf(event) {
  const candidate = clipped(event?.shortId || event?.key, 32);
  return candidate ? `编号：${candidate}` : '';
}

function shanghaiTime(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return '';
  const shifted = new Date(milliseconds + 8 * 60 * 60 * 1000);
  if (!Number.isFinite(shifted.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} `
    + `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
}

function addField(lines, label, value, maximum) {
  const text = clipped(value, maximum);
  if (text) lines.push(`${label}${text}`);
}

export function renderInteraction(event, { summary = true } = {}) {
  if (!isObject(event) || !CATEGORIES.has(event.category)) invalid();
  const unavailable = event.unavailable === true;
  const bodyLimit = summary ? SUMMARY_BODY_MAX : FULL_BODY_MAX;
  const contextLimit = summary ? Math.min(SUMMARY_BODY_MAX, 800) : FULL_REPLY_CONTEXT_MAX;
  const titleLimit = summary ? SUMMARY_BODY_MAX : 512;
  const lines = [];
  const actor = actorsFor(event);
  if (event.category === 'like') {
    lines.push('【B站 · 收到的赞】');
    const business = clipped(event.business, 120) || '内容';
    lines.push(`${actor}赞了你的${business}`);
    if (!unavailable) {
      addField(lines, '内容：', event.title, titleLimit);
      if (clipped(event.body, bodyLimit) !== clipped(event.title, bodyLimit)) {
        addField(lines, '片段：', event.body, bodyLimit);
      }
    }
    const count = Number.isSafeInteger(event.count) && event.count >= 0 ? event.count : 0;
    if (count > 1) lines.push(`当前这条通知显示共 ${count} 人`);
  } else if (event.category === 'reply') {
    lines.push('【B站 · 评论与回复】');
    lines.push(`${actor}回复了你：`);
    if (!unavailable) {
      addField(lines, '', event.body, bodyLimit);
      addField(lines, '回复对象：', event.targetContent, contextLimit);
      if (!summary || !clipped(event.targetContent, contextLimit)) {
        addField(lines, '根评论（归属未确认）：', event.rootContent, contextLimit);
      }
    }
    const business = clipped(event.business, 120);
    const title = clipped(event.title, 300);
    const source = [business, title].filter(Boolean).join(' - ');
    addField(lines, '来源：', source, 500);
    if (event.aggregate === true) lines.push('这是聚合回复通知，正文按当前可见内容展示。');
  } else {
    lines.push('【B站 · 新增粉丝】');
    lines.push(`${actor}关注了你`);
    addField(lines, '主页：', event.link, MAX_URL);
  }
  if (unavailable) lines.push('当前内容不可用，请到 B站查看。');
  if (event.category !== 'follow') addField(lines, '链接：', event.link, MAX_URL);
  if (event.sourceAt !== null && Number.isFinite(event.sourceAt)) {
    const label = event.category === 'follow' ? '关系时间：' : '时间：';
    addField(lines, label, shanghaiTime(event.sourceAt * 1000), 32);
  } else {
    addField(lines, '发现时间：', shanghaiTime(event.observedAt), 32);
  }
  addField(lines, '', shortIdOf(event), 64);
  return lines.filter((line) => line !== '').join('\n');
}

export { CATEGORIES as BILI_INTERACTION_CATEGORIES };
