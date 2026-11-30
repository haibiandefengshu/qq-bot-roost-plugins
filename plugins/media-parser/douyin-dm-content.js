import {
  DY_MAX_MEDIA_REFERENCES, isDecimalId, isOpaqueId, makeDyMessageKey, shortDyMessageId,
} from './douyin-dm-store.js';

export const DY_TEXT_LIMIT = 1500;
export const DY_VIEW_PAGE_SIZE = 3;
export const DY_MAX_VIEW_MEDIA = 4;
export const DY_HEADER_LABEL = '【抖音私信】';
export const DY_VIEW_LABEL = '【抖音私信·重复查看】';

const FILTERED_STATUSES = new Set(['deleted', 'recalled', 'removed', 'system']);
const SAFE_CONTENT_TYPES = new Set([
  'text', 'image', 'video', 'emoji', 'file', 'link', 'user', 'audio',
  'share', 'comment', 'unknown',
]);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, max = 2048) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .slice(0, max);
}

function cleanUrl(value) {
  const text = cleanText(value, 2048).trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

function positiveInt(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

export function normalizeSentAt(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    const ms = value >= 1e12 ? value : value * 1000;
    return ms >= Date.UTC(2000, 0, 1) && ms <= Date.UTC(2101, 0, 1)
      ? Math.floor(ms) : null;
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    if (/^\d{1,16}$/.test(text)) return normalizeSentAt(Number(text));
    const parsed = Date.parse(text);
    if (!Number.isFinite(parsed)) return null;
    return parsed >= Date.UTC(2000, 0, 1) && parsed <= Date.UTC(2101, 0, 1)
      ? Math.floor(parsed) : null;
  }
  return null;
}

function coerceStableId(value, max = 512) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return String(value);
  }
  if (typeof value !== 'string') return null;
  if (!value) return '';
  if (value === '0') return '';
  return isOpaqueId(value) && value.length <= max ? value : null;
}

export function sanitizeMediaReferences(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const raw of value) {
    if (!isObject(raw)) continue;
    const kind = cleanText(raw.kind ?? raw.type ?? '', 32).trim().toLowerCase();
    const url = cleanUrl(raw.url ?? raw.originUrl ?? raw.uri ?? '');
    const title = cleanText(raw.title ?? '', 512).trim();
    const description = cleanText(raw.description ?? raw.desc ?? '', 1024).trim();
    if (!kind && !url && !title && !description) continue;
    const item = { kind: kind || 'unknown' };
    if (url) item.url = url;
    if (title) item.title = title;
    if (description) item.description = description;
    const width = positiveInt(raw.width);
    const height = positiveInt(raw.height);
    if (width !== undefined) item.width = width;
    if (height !== undefined) item.height = height;
    out.push(item);
    if (out.length >= DY_MAX_MEDIA_REFERENCES) break;
  }
  return out;
}

export function douyinIdentityKeys(record) {
  const keys = [];
  for (const [prefix, value] of [
    ['sid', record?.serverMessageId],
    ['cid', record?.clientMessageId],
    ['seq', record?.sequence],
  ]) {
    if (typeof value === 'string' && value && value !== '0') keys.push(`${prefix}:${value}`);
  }
  return keys;
}

export function normalizeDouyinMessage(event, {
  accountId = '', imAccountId = '', robotKey = '', accountScope = '',
} = {}) {
  if (!isObject(event)) {
    return { ok: false, filtered: false, reasonCode: 'DY_MESSAGE_INVALID', bridgeId: '' };
  }
  const bridgeId = coerceStableId(event.bridgeId, 512);
  if (bridgeId === null) {
    return { ok: false, filtered: false, reasonCode: 'DY_MESSAGE_INVALID', bridgeId: '' };
  }
  const ownAccountId = coerceStableId(event.accountId ?? accountId, 512);
  const ownImAccountId = coerceStableId(event.imAccountId ?? imAccountId, 512);
  if (ownAccountId === null || ownImAccountId === null
    || !isDecimalId(ownAccountId) || !isDecimalId(ownImAccountId)) {
    return { ok: false, filtered: false, reasonCode: 'DY_ACCOUNT_INVALID', bridgeId };
  }
  const conversationId = coerceStableId(event.conversationId ?? event.threadId, 512);
  if (conversationId === null || !conversationId) {
    return { ok: false, filtered: false, reasonCode: 'DY_MESSAGE_INVALID', bridgeId };
  }
  const conversationType = Number(event.conversationType ?? 1);
  if (conversationType === 2) {
    return { ok: false, filtered: true, reasonCode: 'DY_GROUP_FILTERED', bridgeId };
  }
  if (conversationType !== 1) {
    return { ok: false, filtered: false, reasonCode: 'DY_MESSAGE_INVALID', bridgeId };
  }
  const inboxType = Number(event.inboxType ?? 0);
  if (!Number.isSafeInteger(inboxType) || inboxType < 0 || inboxType > 100) {
    return { ok: false, filtered: false, reasonCode: 'DY_MESSAGE_INVALID', bridgeId };
  }
  const senderId = coerceStableId(event.senderId ?? event.senderUid, 512);
  if (senderId === null || !senderId) {
    return { ok: false, filtered: false, reasonCode: 'DY_MESSAGE_INVALID', bridgeId };
  }
  if (senderId === ownAccountId || senderId === ownImAccountId) {
    return { ok: false, filtered: true, reasonCode: 'DY_SELF_FILTERED', bridgeId };
  }
  const rawContentType = cleanText(event.contentType ?? event.type ?? 'unknown', 32)
    .trim().toLowerCase();
  const contentType = SAFE_CONTENT_TYPES.has(rawContentType) ? rawContentType : 'unknown';
  if (rawContentType === 'group' || rawContentType === 'system' || rawContentType === 'notice') {
    return { ok: false, filtered: true, reasonCode: 'DY_SYSTEM_FILTERED', bridgeId };
  }
  const sourceStatus = cleanText(event.sourceStatus ?? 'normal', 32).trim().toLowerCase() || 'normal';
  if (FILTERED_STATUSES.has(sourceStatus)) {
    return { ok: false, filtered: true, reasonCode: 'DY_DELETED_FILTERED', bridgeId };
  }
  const serverMessageId = coerceStableId(event.serverMessageId ?? event.msgId, 512);
  const clientMessageId = coerceStableId(event.clientMessageId ?? event.clientId, 512);
  const sequence = coerceStableId(event.sequence ?? event.seq ?? event.indexInConversation, 512);
  if (serverMessageId === null || clientMessageId === null || sequence === null) {
    return { ok: false, filtered: false, reasonCode: 'DY_MESSAGE_ID_INVALID', bridgeId };
  }
  if (!serverMessageId && !clientMessageId && !sequence) {
    return { ok: false, filtered: false, reasonCode: 'DY_MESSAGE_ID_INVALID', bridgeId };
  }
  const sentAtRaw = event.sentAt ?? event.createTime ?? event.time;
  const sentAtMs = normalizeSentAt(sentAtRaw);
  if (!sentAtMs) {
    return { ok: false, filtered: false, reasonCode: 'DY_MESSAGE_INVALID', bridgeId };
  }
  const text = typeof event.text === 'string' ? event.text : '';
  const mediaReferences = sanitizeMediaReferences(event.mediaReferences);
  const senderName = cleanText(event.senderName ?? event.nickname ?? '', 128).trim();
  const record = {
    conversationId,
    conversationType: 1,
    inboxType,
    accountId: ownAccountId,
    imAccountId: ownImAccountId,
    bridgeId: bridgeId || '',
    serverMessageId: serverMessageId || '',
    clientMessageId: clientMessageId || '',
    sequence: sequence || '',
    senderId,
    senderName,
    sentAt: typeof sentAtRaw === 'number' && Number.isFinite(sentAtRaw)
      ? sentAtRaw : String(sentAtRaw ?? ''),
    sentAtMs,
    contentType,
    text,
    mediaReferences,
    sourceStatus,
  };
  record.key = robotKey && accountScope ? makeDyMessageKey({
    robotKey,
    accountScope,
    conversationId,
    serverMessageId: record.serverMessageId,
    clientMessageId: record.clientMessageId,
    sequence: record.sequence,
  }) : '';
  record.shortId = record.key ? shortDyMessageId(record.key) : '';
  return { ok: true, filtered: false, reasonCode: '', bridgeId: bridgeId || '', record };
}

function fallbackChunks(text, limit) {
  const chunks = [];
  let rest = text;
  while (rest.length > limit) {
    let end = limit;
    const last = rest.charCodeAt(end - 1);
    const next = rest.charCodeAt(end);
    if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
    if (end <= 0) end = limit;
    chunks.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function graphemesOf(text) {
  if (typeof Intl?.Segmenter !== 'function') return null;
  try {
    return [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text)]
      .map((item) => item.segment);
  } catch {
    return null;
  }
}

export function splitDyText(text, size = DY_TEXT_LIMIT) {
  const value = String(text ?? '');
  const limit = Math.max(1, Math.floor(Number(size) || DY_TEXT_LIMIT));
  if (!value) return [''];
  const graphemes = graphemesOf(value);
  if (!graphemes) return fallbackChunks(value, limit);
  const chunks = [];
  let current = '';
  for (const grapheme of graphemes) {
    if (grapheme.length > limit) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      chunks.push(...fallbackChunks(grapheme, limit));
      continue;
    }
    if (current && current.length + grapheme.length > limit) {
      chunks.push(current);
      current = '';
    }
    current += grapheme;
  }
  if (current) chunks.push(current);
  if (!chunks.length) chunks.push('');
  return chunks;
}

export function formatDyTime(timestampMs) {
  const value = Number(timestampMs);
  const ms = Number.isFinite(value) && value > 0 ? value : 0;
  const date = new Date(ms + 8 * 60 * 60 * 1000);
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} `
    + `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

export function describeDouyinContent(record) {
  const text = String(record?.text ?? '');
  const media = Array.isArray(record?.mediaReferences) ? record.mediaReferences : [];
  const type = String(record?.contentType ?? 'unknown');
  const lines = [];
  if (text) lines.push(text);
  const shown = media.slice(0, DY_MAX_VIEW_MEDIA);
  for (const item of shown) {
    const label = item.kind === 'image' ? '[图片]'
      : item.kind === 'emoji' ? '[表情]'
        : item.kind === 'share' ? '[作品分享]'
          : item.kind === 'video' ? '[视频]'
            : `[${item.kind || '媒体'}]`;
    const detail = [item.title, item.description].filter(Boolean).join('：');
    lines.push(detail ? `${label} ${detail}${item.url ? `\n${item.url}` : ''}`
      : `${label}${item.url ? `\n${item.url}` : ''}`);
  }
  if (!lines.length) {
    if (type === 'text') return '';
    const names = {
      image: '图片', video: '视频', emoji: '表情', file: '文件', link: '链接',
      user: '用户名片', audio: '语音', share: '作品分享', comment: '评论',
      unknown: '未知类型',
    };
    return `[${names[type] || type}] 当前版本无法取得完整内容，请到抖音查看。`;
  }
  if (type !== 'text' && !media.length && text) {
    lines.push(`[${type}] 请到抖音查看完整内容。`);
  }
  return lines.join('\n\n');
}

function sourceLine(record) {
  const status = String(record?.sourceStatus ?? 'normal');
  if (status === 'normal' || status === '') return '';
  return `来源状态：${status}`;
}

export function buildDouyinSegmentBodies(record, {
  limit = DY_TEXT_LIMIT, label = DY_HEADER_LABEL,
} = {}) {
  const sender = String(record?.senderName || '') || '对方';
  const status = sourceLine(record);
  const header = `${label}\n来自：${sender}\n时间：${formatDyTime(record?.sentAtMs)}\n`
    + `编号：DY-${shortOf(record)}\n${status ? `${status}\n` : ''}\n`;
  const content = describeDouyinContent(record);
  const markerRoom = 16;
  let chunks = splitDyText(content, Math.max(1, Math.floor(limit) - header.length - markerRoom));
  if (chunks.length > 1) {
    const markerMax = `[${chunks.length}/${chunks.length}]\n`.length;
    chunks = splitDyText(content, Math.max(1, Math.floor(limit) - header.length - markerMax));
  }
  return chunks.map((chunk, index) => {
    const marker = chunks.length > 1 ? `[${index + 1}/${chunks.length}]\n` : '';
    return `${header}${marker}${chunk}`;
  });
}

function shortOf(record) {
  if (record?.shortId) return String(record.shortId);
  if (record?.key) return shortDyMessageId(record.key);
  return shortDyMessageId(record?.serverMessageId || record?.clientMessageId
    || record?.sequence || '');
}
