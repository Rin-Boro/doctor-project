import { describe, expect, it } from 'vitest';
import { alertsFor, type AlertState } from '../src/machine/notify.js';
import type { NodeApp } from '../src/machine/scan.js';

const app = (pid: number, extra: Partial<NodeApp> = {}): NodeApp => ({
  pid,
  pids: [pid],
  label: 'vite',
  kind: 'dev',
  project: '/code/shop',
  cmd: 'node vite',
  started: 0,
  rss: 3e8,
  ports: [],
  orphan: false,
  protected: false,
  reasons: [],
  ...extra,
});

describe('notifications', () => {
  it('tells about new abandoned processes once and about low memory every half an hour at most', () => {
    const state: AlertState = { sent: new Map() };
    const total = 16e9;
    const lost = app(1, { reasons: ['parent process is gone'] });
    let alerts = alertsFor({ apps: [lost, app(2)], free: 8e9, total, now: 0 }, state);
    expect(alerts.map((a) => a.title)).toEqual(['1 abandoned node process, 300 MB']);
    expect(alerts[0].body).toBe('vite (shop): parent process is gone. npx doctor-project machine --clean');

    alerts = alertsFor({ apps: [lost], free: 5e8, total, now: 60_000 }, state);
    expect(alerts.map((a) => a.key)).toEqual(['memory']);
    expect(alertsFor({ apps: [lost], free: 5e8, total, now: 10 * 60_000 }, state)).toEqual([]);
    expect(alertsFor({ apps: [lost], free: 5e8, total, now: 40 * 60_000 }, state).map((a) => a.key)).toEqual(['memory']);
  });

  it('warns about a single huge node process', () => {
    const state: AlertState = { sent: new Map() };
    const alerts = alertsFor({ apps: [app(5, { label: 'next dev', rss: 5e9 })], free: 8e9, total: 32e9, now: 0 }, state);
    expect(alerts.map((a) => a.title)).toEqual(['next dev (shop) uses 5.0 GB']);
    expect(alertsFor({ apps: [app(5, { rss: 5e9 })], free: 8e9, total: 32e9, now: 1 }, state)).toEqual([]);
  });
});
