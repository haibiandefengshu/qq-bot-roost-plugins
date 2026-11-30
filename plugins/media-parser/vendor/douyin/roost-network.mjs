import { createDouyinNetworkGate } from '../../douyin-network-gate.js';

let installedGate = null;

export class RoostNetworkGateError extends Error {
  constructor(code, options = {}) {
    super(options.message || '抖音安全网关已停止请求。');
    this.name = 'RoostNetworkGateError';
    this.code = code;
  }
}

export function installRoostNetworkGate(gateOrOptions = {}) {
  let gate = gateOrOptions;
  if (!gate || typeof gate.fetch !== 'function' || typeof gate.connect !== 'function') {
    gate = createDouyinNetworkGate(gateOrOptions);
  }
  installedGate = gate;
  return () => {
    if (installedGate === gate) installedGate = null;
  };
}

export function roostGateInstalled() {
  return installedGate !== null;
}

export async function roostFetch(url, init, meta) {
  if (!installedGate) throw new RoostNetworkGateError('DY_GATE_NOT_INSTALLED');
  return installedGate.fetch(url, init, meta);
}

export async function roostConnect(options, callback) {
  if (!installedGate) throw new RoostNetworkGateError('DY_GATE_NOT_INSTALLED');
  return installedGate.connect(options, callback);
}

export async function roostGuardWsSend(data, kind) {
  if (!installedGate) throw new RoostNetworkGateError('DY_GATE_NOT_INSTALLED');
  return installedGate.guardWsSend(data, kind);
}
