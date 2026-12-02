import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const html = await fs.readFile(new URL('../page.html', import.meta.url), 'utf8');
const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
function extract(name) {
  const asyncStart = script.indexOf(`async function ${name}(`);
  const start = asyncStart >= 0 ? asyncStart : script.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `missing ${name}`);
  let depth = 0;
  const brace = script.indexOf('{', start);
  for (let index = brace; index < script.length; index += 1) {
    if (script[index] === '{') depth += 1;
    if (script[index] === '}' && --depth === 0) return script.slice(start, index + 1);
  }
  throw new Error(`unterminated ${name}`);
}

function harness() {
  const state = {
    selectedProviderId: 'bilibili', interactionDirty: false, interactionTargetDirty: false,
    interactionFormLoaded: false, interactionEditRevision: 0, interactionTargetRevision: 0,
    interactionTarget: { kind: 'c2c', groupId: '', version: 0 }, generation: 1,
  };
  const elements = new Map();
  const element = (tag, textContent) => ({
    tag, textContent, value: '', checked: false, disabled: false, children: [], listeners: {},
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
  });
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, element('div', ''));
    return elements.get(id);
  };
  const pending = [];
  const actions = [];
  const groups = [{ id: 'group-1', name: '虚构测试群' }];
  const api = (url, method, body) => new Promise((resolve, reject) => pending.push({ url, method, body, resolve, reject }));
  const functions = [
    'interactionPath', 'renderInteractionGroups', 'renderInteractions', 'loadInteractions',
  ].map(extract).join('\n');
  const handlers = script.slice(
    script.indexOf("$('bili-interaction-form').addEventListener"),
    script.indexOf("$('dm-card').addEventListener('toggle'"),
  );
  const source = (functions + '\n' + handlers).replace(
    /\b(selectedProviderId|interactionDirty|interactionTargetDirty|interactionFormLoaded|interactionEditRevision|interactionTargetRevision|interactionTarget)\b/g,
    'state.$1',
  );
  const result = new Function(
    'state', '$', 'element', 'dmGroups', 'fillForm', 'timeText', 'numberValue', 'textValue',
    'api', 'captureView', 'readStale', 'beginAction', 'viewStale', 'runAction', 'formValues', 'feedback',
    source + '\nreturn { loadInteractions, renderInteractions, renderInteractionGroups };',
  )(
    state, $, element, groups,
    (form, value) => { form.config = structuredClone(value); },
    (value) => String(value || '—'), (value) => Number(value) || 0, (value) => String(value || ''),
    api, () => state.generation, (capture) => capture !== state.generation,
    () => state.generation, (capture) => capture !== state.generation,
    (button, capture, fn) => { const promise = fn(); actions.push(promise); return promise; },
    (form) => structuredClone(form.config), () => {},
  );
  return { state, $, pending, actions, groups, ...result };
}

test('interaction response arriving after a platform switch cannot overwrite the active panel', async () => {
  const env = harness();
  env.$('bili-interaction-status').textContent = '原状态';
  const load = env.loadInteractions();
  env.state.selectedProviderId = 'douyin';
  env.state.generation += 1;
  env.pending[0].resolve({ config: { biliLikeNotifyEnabled: true }, categories: {} });
  assert.equal(await load, null);
  assert.equal(env.$('bili-interaction-status').textContent, '原状态');
  assert.equal(env.$('bili-interaction-form').config, undefined);
});

test('status refresh preserves unsaved interaction toggles and the independently edited group target', () => {
  const env = harness();
  env.state.interactionDirty = true;
  env.state.interactionTargetDirty = true;
  env.$('bili-interaction-form').config = { biliLikeNotifyEnabled: true };
  env.$('bili-interaction-group').value = 'group-1';
  env.renderInteractions({ config: { biliLikeNotifyEnabled: false }, target: { kind: 'c2c', version: 0 } });
  assert.equal(env.$('bili-interaction-form').config.biliLikeNotifyEnabled, true);
  assert.equal(env.$('bili-interaction-group').value, 'group-1');
});

test('editing while a save is in flight preserves the newer input when the save completes', async () => {
  const env = harness();
  const form = env.$('bili-interaction-form');
  form.config = { biliLikeNotifyEnabled: true };
  form.listeners.input();
  form.listeners.submit({ preventDefault() {}, submitter: {} });
  assert.equal(env.pending[0].body.config.biliLikeNotifyEnabled, true);
  form.config.biliLikeNotifyEnabled = false;
  form.listeners.input();
  env.pending[0].resolve({ status: { config: { biliLikeNotifyEnabled: true } } });
  await Promise.all(env.actions);
  assert.equal(form.config.biliLikeNotifyEnabled, false);
  assert.equal(env.state.interactionDirty, true);
});

test('an unmodified default interaction target stays C2C even if DM groups are available', () => {
  const env = harness();
  env.renderInteractions({ config: {}, target: { kind: 'c2c', version: 0 } });
  assert.equal(env.$('bili-interaction-send-group').checked, false);
  assert.equal(env.$('bili-interaction-group').disabled, true);
  assert.equal(env.$('bili-interaction-group').value, '');
});

test('refreshing the group directory updates choices while preserving the unsaved target', () => {
  const env = harness();
  env.state.interactionTargetDirty = true;
  env.$('bili-interaction-send-group').checked = true;
  env.$('bili-interaction-group').value = 'group-1';
  env.groups.push({ id: 'group-2', name: '新识别测试群' });
  env.renderInteractionGroups();
  assert.equal(env.$('bili-interaction-group').children.some((option) => option.value === 'group-2'), true);
  assert.equal(env.$('bili-interaction-group').value, 'group-1');
  assert.equal(env.$('bili-interaction-group').disabled, false);
});
