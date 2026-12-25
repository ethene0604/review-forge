import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { DeliveryDesk, type Summary } from '../DeliveryDesk';

const base = { updated_at: '2026-12-20T12:00:00Z' };
const projects: Summary[] = [
  { ...base, id: 'changes', title: '订单变更', stage: 'verify', pending_change: true, iteration: 3 },
  { ...base, id: 'orders', title: '订单审核', stage: 'verify' },
  { ...base, id: 'repair', title: 'API 同步', stage: 'build', progress: { total: 3, passed: 2, failed: 1, replay_due: 0 } },
  { ...base, id: 'retest', title: 'API 重试', stage: 'build', progress: { total: 2, passed: 0, failed: 0, replay_due: 1 } },
  { ...base, id: 'legacy', title: '旧版项目', stage: 'done' },
];

function mount(rows = projects) {
  const create = vi.fn();
  render(<MemoryRouter><DeliveryDesk projects={rows} create={create} busy={false} error=""/></MemoryRouter>);
  return create;
}

const click = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('DeliveryDesk', () => {
  it('combines title, stage and action filters and clears them together', () => {
    mount();
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索项目名称' }), { target: { value: '  api ' } });
    click(/^待修复\/重测\s*2/);
    expect(screen.getAllByRole('link')).toHaveLength(2);
    const row = screen.getByRole('link', { name: /API 同步.*修复失败任务/ });
    expect(within(row).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2');
    expect(within(row).getByRole('progressbar')).toHaveAttribute('aria-valuemax', '3');
    expect(screen.getByRole('link', { name: /API 重试.*重新评测/ })).toHaveAttribute('href', '/delivery/retest');
    fireEvent.change(screen.getByRole('combobox', { name: '交付阶段' }), { target: { value: 'review' } });
    expect(screen.queryByRole('link')).toBeNull();
    click(/^清除筛选$/);
    expect(screen.getAllByRole('link')).toHaveLength(projects.length);
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByRole('combobox')).toHaveValue('');
  });

  it('holds changes for review ahead of acceptance and supports older snapshots', () => {
    mount();
    click(/^待变更评审\s*1/);
    expect(screen.getByRole('link')).toHaveTextContent(/订单变更.*第 3 轮.*评审需求变更/);
    click(/^待验收\s*1/);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/delivery/orders');
    click(/^已交付\s*1/);
    expect(screen.getByRole('link')).toHaveTextContent(/旧版项目.*第 1 轮.*查看交付包/);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('offers an editable sample right away for the first project', () => {
    const create = mount([]);
    expect(screen.getByRole('button', { name: '创建项目' })).toBeDisabled();
    click(/^填入订单示例$/);
    fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: '创建项目' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '演示项目' } });
    click(/^创建项目$/);
    expect(create).toHaveBeenCalledWith({
      title: '演示项目', request: expect.stringContaining('订单号'), constraints: expect.stringContaining('脱敏'),
    });
  });

  it('keeps unsaved input when an engineer folds the creation form', () => {
    mount();
    expect(screen.queryByRole('textbox', { name: '客户原话' })).toBeNull();
    click(/^新建项目$/);
    fireEvent.change(screen.getByLabelText('客户原话'), { target: { value: '试点需求' } });
    click(/^收起表单$/);
    click(/^新建项目$/);
    expect(screen.getByRole('textbox', { name: '客户原话' })).toHaveValue('试点需求');
  });
});
