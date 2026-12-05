// Browser interaction smoke test using deterministic API fixtures; no external model calls.
import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';

await mkdir('../output/evaluation', { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.addInitScript(() => localStorage.setItem('token', 'test-fixture'));
  const artifact = { summary: '基于业务约束，建议先交付订单核心链路，并补充故障恢复验证。', findings: [{ severity: 'high', issue: '故障恢复时间尚未验证', recommendation: '执行恢复演练并记录结果' }] };
  let item;
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data = [];
    if (path.endsWith('/auth/me')) data = { id: 'test', username: '评估负责人' };
    else if (path === '/api/v1/evaluations' && route.request().method() === 'POST') {
      item = { id: 'fixture', version: 0, stage: 'analysis', round: 1, brief: route.request().postDataJSON(), artifacts: {}, history: [], decisions: [], error: null };
      data = item;
    } else if (path.endsWith('/advance')) {
      const stages = ['analysis', 'design', 'review', 'report', 'awaiting_decision'];
      const stage = item.stage;
      for (const role of stage === 'review' ? ['quality', 'security'] : [stage]) item.artifacts[role] = artifact;
      item.history.push({ stage, round: item.round, at: new Date().toISOString() });
      item.stage = stages[stages.indexOf(stage) + 1]; item.version++; data = item;
    } else if (path.endsWith('/decision')) {
      const { action, note } = route.request().postDataJSON();
      item.decisions.push({ action, note, round: item.round });
      if (action === 'revise') { item.round++; item.stage = 'design'; item.artifacts = { analysis: artifact }; }
      else item.stage = action === 'approve' ? 'approved' : 'rejected';
      item.version++; data = item;
    } else if (path.endsWith('/fixture')) data = item;
    else if (path.endsWith('/export')) return route.fulfill({ body: '# 评估报告', contentType: 'text/markdown' });
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.goto(`${process.env.EVALUATION_UI_URL || 'http://127.0.0.1:5174'}/evaluations`);
  await page.getByLabel('评估名称').fill('订单系统架构评估');
  await page.getByLabel('业务目标').fill('支持企业订单处理，保证故障恢复和数据一致性');
  await page.getByLabel('预算、交付期限与技术约束').fill('两个月交付，使用 PostgreSQL');
  await page.getByRole('button', { name: '创建评估' }).click();
  await page.getByRole('button', { name: '继续评估' }).click();
  await page.getByRole('heading', { name: '确认评估结论' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '要求修改' }).isDisabled(), true);
  await page.screenshot({ path: '../output/evaluation/desktop.png', fullPage: true });
  await page.getByLabel('决策意见').fill('请补充恢复演练计划');
  await page.getByRole('button', { name: '要求修改' }).click();
  await page.getByRole('button', { name: '继续评估' }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: '继续评估' }).click();
  await page.getByRole('button', { name: '通过方案' }).click();
  await page.getByRole('heading', { name: '已通过', exact: true }).waitFor();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 Markdown' }).click();
  assert.equal((await download).suggestedFilename(), 'enterprise-evaluation.md');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '../output/evaluation/mobile.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  console.log('PASS: create, run, revision validation, revise, reload, approve, export, mobile width');
} finally { await browser.close(); }
