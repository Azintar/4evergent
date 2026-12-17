import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import ApprovalDetail from '../ApprovalDetail';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    approvalDetail: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    getPolicy: vi.fn(),
    getAgentSpending: vi.fn(),
  },
}));

vi.mock('../../api', () => ({ api: mockApi }));

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={['/approvals/aprv-1']}>
      <Routes>
        <Route path="/approvals/:approvalId" element={<ApprovalDetail />} />
      </Routes>
    </MemoryRouter>
  );
}

function makeApproval(): any {
  return {
    id: 'aprv-1',
    activityId: 'act-1',
    agentId: 'agent-a',
    intent: { type: 'payment', asset: 'XLM', amount: '50', destination: 'GXXX', reason: 'test' },
    policyDecision: { result: 'requires_approval', reason: 'test', rule: 'test', intent: {} as any },
    status: 'pending_approval',
    requestedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe('ApprovalDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // approvalThreshold is decorative; the enforced threshold is
    // requireHumanApprovalForAmountAbove (#326/#436).
    mockApi.getPolicy.mockResolvedValue({
      agentId: 'agent-a',
      policy: { approvalThreshold: '999', requireHumanApprovalForAmountAbove: '25' },
      version: 1,
      updatedAt: null,
    });
    mockApi.getAgentSpending.mockResolvedValue({
      agentId: 'agent-a',
      spending: { XLM: { used: 10, limit: '100', remaining: 90 } },
    });
  });

  it('renders loading state initially', () => {
    mockApi.approvalDetail.mockReturnValue(new Promise(() => {}));
    renderDetail();
    expect(screen.getByText(/Loading approval/i)).toBeInTheDocument();
  });

  it('renders approval detail on success', async () => {
    mockApi.approvalDetail.mockResolvedValue({ approval: makeApproval() });
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText(/Approval/i)).toBeInTheDocument();
    });
    expect(screen.getByText('agent-a')).toBeInTheDocument();
  });

  it('renders the Amount card in the shared amount style and leaves the Asset card unchanged', async () => {
    mockApi.approvalDetail.mockResolvedValue({ approval: makeApproval() });
    renderDetail();

    const amountCard = (await screen.findByText('Amount')).closest('.detail-card') as HTMLElement;
    expect(within(amountCard).getByText('50')).toHaveClass('amount');

    const assetCard = screen.getByText('Asset').closest('.detail-card') as HTMLElement;
    expect(within(assetCard).getByText('XLM')).not.toHaveClass('amount');
  });

  it('rejects only after confirming the pending approval', async () => {
    const approval = makeApproval();
    mockApi.approvalDetail.mockResolvedValueOnce({ approval })
      .mockResolvedValue({ approval: { ...approval, status: 'rejected' } });
    mockApi.reject.mockResolvedValue({});
    renderDetail();
    const trigger = await screen.findByRole('button', { name: 'Reject' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Reject this approval?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockApi.reject).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reject' }));
    expect(mockApi.reject).toHaveBeenCalledWith('aprv-1');
    await waitFor(() => expect(trigger).not.toBeInTheDocument());
  });

  it('renders error state', async () => {
    mockApi.approvalDetail.mockRejectedValue(new Error('API error'));
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText('API error')).toBeInTheDocument();
    });
  });

  it('renders not-found when approval is null', async () => {
    mockApi.approvalDetail.mockResolvedValue({ approval: null });
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText('Approval not found')).toBeInTheDocument();
    });
  });

  it('does not offer approve/reject buttons for an expired approval', async () => {
    const expired = {
      ...makeApproval(),
      expiresAt: new Date(Date.now() - 3600_000).toISOString(),
    };
    mockApi.approvalDetail.mockResolvedValue({ approval: expired });
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText(/Approval/i)).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /approve/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reject/i })).not.toBeInTheDocument();
  });

  it('surfaces rejection error when approving for a paused or disabled agent', async () => {
    const approval = makeApproval();
    mockApi.approvalDetail.mockResolvedValue({ approval });
    mockApi.approve.mockRejectedValue({
      status: 409,
      code: 'AGENT_NOT_ACTIVE',
      message: 'agent is paused; cannot approve intent',
    });
    renderDetail();
    const trigger = await screen.findByRole('button', { name: 'Approve' });
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Confirm approval' })).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      expect(screen.getByText('agent is paused; cannot approve intent')).toBeInTheDocument();
    });
  });

  it('shows decision context: enforced threshold, daily spending, result/rule, activity link', async () => {
    const approval = makeApproval();
    approval.policyDecision = {
      result: 'requires_approval',
      reason: 'Amount exceeds approval threshold',
      rule: 'requireHumanApprovalForAmountAbove',
      intent: {} as any,
    };
    mockApi.approvalDetail.mockResolvedValue({ approval });
    renderDetail();

    // Enforced threshold (25), not the decorative approvalThreshold (999);
    // amount 50 exceeds it by 25.
    expect(await screen.findByText(/Approval threshold: 25 XLM — exceeds the threshold by 25 XLM/)).toBeInTheDocument();
    expect(screen.queryByText(/999/)).not.toBeInTheDocument();
    expect(mockApi.getPolicy).toHaveBeenCalledWith('agent-a');

    // Daily spending for the intent asset.
    expect(screen.getByText(/Used today: 10 of 100 XLM · Remaining: 90 XLM/)).toBeInTheDocument();
    expect(screen.getByText(/Remaining after approval: 40 XLM/)).toBeInTheDocument();
    expect(mockApi.getAgentSpending).toHaveBeenCalledWith('agent-a');

    // Policy decision result (human wording) and rule, not only reason.
    expect(screen.getByText('Result: Requires Approval')).toBeInTheDocument();
    expect(screen.getByText('Rule: requireHumanApprovalForAmountAbove')).toBeInTheDocument();
    expect(screen.getByText('Amount exceeds approval threshold')).toBeInTheDocument();

    // Activity reference links to the activity detail page.
    const links = screen.getAllByRole('link').filter(
      (a) => a.getAttribute('href') === '/agents/agent-a/activity/act-1',
    );
    expect(links.length).toBeGreaterThan(0);
  });

  it('degrades to unavailable notes when policy/spending fail, without blocking the decision', async () => {
    mockApi.approvalDetail.mockResolvedValue({ approval: makeApproval() });
    mockApi.getPolicy.mockRejectedValue(new Error('policy down'));
    mockApi.getAgentSpending.mockRejectedValue(new Error('spending down'));
    mockApi.approve.mockResolvedValue({});
    renderDetail();

    expect(await screen.findByText('Approval threshold unavailable')).toBeInTheDocument();
    expect(screen.getByText('Daily spending unavailable')).toBeInTheDocument();

    const approve = screen.getByRole('button', { name: 'Approve' });
    expect(approve).toBeEnabled();
    fireEvent.click(approve);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Confirm approval' })).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(mockApi.approve).toHaveBeenCalledWith('aprv-1'));
  });

  it('requires confirmation via Modal showing summary before calling api.approve', async () => {
    const approval = makeApproval();
    mockApi.approvalDetail.mockResolvedValueOnce({ approval })
      .mockResolvedValue({ approval: { ...approval, status: 'approved' } });
    mockApi.approve.mockResolvedValue({});
    renderDetail();

    const trigger = await screen.findByRole('button', { name: 'Approve' });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Confirm approval' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByText('agent-a')).toBeInTheDocument();
    expect(within(dialog).getByText('payment')).toBeInTheDocument();
    expect(within(dialog).getByText('50 XLM')).toBeInTheDocument();
    expect(within(dialog).getByText('GXXX')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockApi.approve).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Confirm approval' })).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(mockApi.approve).toHaveBeenCalledWith('aprv-1'));
  });

  it('renders decision fields for an approved approval and omits them for a pending approval', async () => {
    const pending = makeApproval();
    mockApi.approvalDetail.mockResolvedValueOnce({ approval: pending });
    const { unmount } = renderDetail();

    await screen.findByText('agent-a');
    expect(screen.queryByText('Approver')).not.toBeInTheDocument();
    expect(screen.queryByText('Approved At')).not.toBeInTheDocument();
    expect(screen.queryByText('Rejected At')).not.toBeInTheDocument();
    expect(screen.queryByText('Transaction Hash')).not.toBeInTheDocument();
    unmount();

    const approved = {
      ...makeApproval(),
      status: 'approved',
      approver: 'operator-1',
      approvedAt: '2026-01-02T03:04:05Z',
      txHash: 'abcdef1234567890abcdef1234567890',
    };
    mockApi.approvalDetail.mockResolvedValueOnce({ approval: approved });
    renderDetail();

    expect(await screen.findByText('Approver')).toBeInTheDocument();
    expect(screen.getByText('operator-1')).toBeInTheDocument();
    expect(screen.getByText('Approved At')).toBeInTheDocument();
    expect(screen.getByText('Transaction Hash')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy address abcdef1234567890abcdef1234567890' })).toBeInTheDocument();
  });

  it('renders LifecycleTrail with Approval as the active step', async () => {
    mockApi.approvalDetail.mockResolvedValue({ approval: makeApproval() });
    const { container } = renderDetail();
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Intent lifecycle' })).toBeInTheDocument();
    });
    const current = container.querySelector('.lifecycle-step.current');
    expect(current).toHaveTextContent('Approval');
  });
});
