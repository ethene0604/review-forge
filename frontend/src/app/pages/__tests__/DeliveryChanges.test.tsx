import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DeliveryChanges, type ChangeRecord, type PendingChange } from '../DeliveryChanges';

const request = '补充延期原因';
const original = { implementation: '查询订单', acceptance: '能查本人订单' };
const project = {
  version: 7,
  stage: 'verify',
  plan: { tasks: [
    { title: '界面', implementation: '渲染表格', acceptance: '空列表提示' },
    { title: '接口', ...original },
  ] },
  work: [{ status: 'passed' }, { status: 'passed', scores: [{}] }],
};
const pending: PendingChange = {
  request, version: 8,
  architecture: { summary: '修改接口', suggestions: [{ index: 1, reason: '需要延期信息', proposal: '新增原因字段' }] },
  quality: { summary: '核对字段', suggestions: [{ index: 1, reason: '避免泄漏', proposal: '仅本人可见原因' }] },
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('交付需求变更', () => {
  it.each([['手动提案', 'propose_change'], ['分析变更影响', 'analyze_change']])('提交%s', (label, action) => {
    const run = vi.fn();
    render(<DeliveryChanges project={project} run={run} busy={false} />);
    fireEvent.click(screen.getByText('登记需求变更'));
    fill('客户变更要求', ' ');
    expect(button(label).disabled).toBe(true);
    fill('客户变更要求', ' ' + request);
    fireEvent.click(button(label));
    expect(run).toHaveBeenCalledWith(action, { note: request });
  });

  it('只提交选中的变更，支持修订两位智能体的建议', () => {
    const run = vi.fn();
    render(<DeliveryChanges project={{ ...project, pending_change: pending }} run={run} busy={false} />);
    expect(screen.queryByText('登记需求变更')).toBeNull();
    fill('决策意见', ' 同意 ');
    expect(button('批准变更').disabled).toBe(true);
    fireEvent.click(button('采纳实现建议'));
    fireEvent.click(button('采纳验收建议'));
    expect(screen.getByDisplayValue('仅本人可见原因')).toBeTruthy();
    expect(screen.getByText(/沿用原样例/)).toBeTruthy();
    fill('任务 2 新验收条件', '  ');
    expect(button('批准变更').disabled).toBe(true);
    fill('任务 2 新验收条件', ' 仅本人可见延期原因 ');
    const first = screen.getByRole('checkbox', { name: /任务 1/ });
    fireEvent.click(first);
    expect(button('批准变更').disabled).toBe(true);
    fireEvent.click(first);
    fireEvent.click(button('批准变更'));
    expect(run).toHaveBeenCalledWith('approve_change', {
      note: '同意', updates: [{ index: 1, implementation: '新增原因字段', acceptance: '仅本人可见延期原因' }],
    });
    expect(project.plan.tasks[1].implementation).toBe('查询订单');
  });

  it('手动提案可只凭决策意见驳回，不能批准空改动', () => {
    const run = vi.fn();
    const empty = { summary: '', suggestions: [] };
    const manual = { ...pending, architecture: empty, quality: empty };
    render(<DeliveryChanges project={{ ...project, pending_change: manual }} run={run} busy={false} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /任务 2/ }));
    expect(button('驳回变更').disabled).toBe(true);
    fill('决策意见', '安排下一轮');
    fill('任务 2 新实现路径', ' 查询订单 ');
    expect(button('批准变更').disabled).toBe(true);
    fill('任务 2 新实现路径', '查询延期原因');
    expect(button('批准变更').disabled).toBe(false);
    fireEvent.click(button('驳回变更'));
    expect(run).toHaveBeenCalledWith('reject_change', { note: '安排下一轮' });
  });

  it('归档后只保留历史差异', () => {
    const change: ChangeRecord = {
      request, version: 9, at: '2026-01-01T00:00:00Z', decision: 'approved', note: '按新口径',
      updates: [{ index: 1, before: original, after: { ...original, acceptance: '可查延期原因' } }],
    };
    render(<DeliveryChanges project={{ ...project, stage: 'done', changes: [change] }} run={vi.fn()} busy={false} />);
    fireEvent.click(screen.getByText('变更记录 · 1'));
    expect(screen.queryByText('登记需求变更')).toBeNull();
    expect(screen.getByText('原验收条件 · 能查本人订单')).toBeTruthy();
    expect(screen.getByText('新验收条件 · 可查延期原因')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
