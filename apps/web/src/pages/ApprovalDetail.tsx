import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { api } from '../api';
import { useAgentNames, resolveAgentName } from '../agentNames';
import { describeApiError } from '../apiErrors';
import type { ApprovalRecord, PolicyRules } from '../types';
import {
  Address,
  AgentName,
  ApproveConfirmationModal,
  ConfirmationModal,
  DetailCard,
  EmptyState,
  LifecycleTrail,
  Skeleton,
  StatusBadge,
  getLifecycleState,
} from '../components';

type SpendingData = Record<string, { used: number; limit: string; remaining: number }>;

const POLICY_RESULT_LABELS: Record<string, string> = {
  allow: 'Allowed',
  deny: 'Denied',
  requires_approval: 'Requires Approval',
};

function formatAmount(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  return String(Math.round(value * 1e7) / 1e7);
}

export default function ApprovalDetail() {
  const { approvalId } = useParams<{ approvalId: string }>();
  const [approval, setApproval] = useState<ApprovalRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [policy, setPolicy] = useState<PolicyRules | null>(null);
  const [policyUnavailable, setPolicyUnavailable] = useState(false);
  const [spending, setSpending] = useState<SpendingData | null>(null);
  const [spendingUnavailable, setSpendingUnavailable] = useState(false);
  const agentNames = useAgentNames();

  useEffect(() => {
    if (!approvalId) return;
    setLoading(true);
    setError(null);
    api.approvalDetail(approvalId)
      .then((r) => setApproval(r.approval))
      .catch((e: any) => setError(describeApiError(e, 'Failed to load approval')))
      .finally(() => setLoading(false));
  }, [approvalId, reloadKey]);

  // Decision context is advisory: policy/spending load independently of the
  // approval itself, and a failure only marks that card unavailable — it must
  // never block the approve/reject decision (#436).
  const agentId = approval?.agentId;
  useEffect(() => {
    if (!agentId) return;
    let cancelled = false;
    setPolicy(null);
    setPolicyUnavailable(false);
    setSpending(null);
    setSpendingUnavailable(false);
    api.getPolicy(agentId)
      .then((r) => { if (!cancelled) setPolicy(r.policy); })
      .catch(() => { if (!cancelled) setPolicyUnavailable(true); });
    api.getAgentSpending(agentId)
      .then((r) => { if (!cancelled) setSpending(r.spending); })
      .catch(() => { if (!cancelled) setSpendingUnavailable(true); });
    return () => { cancelled = true; };
  }, [agentId, reloadKey]);

  const retry = () => setReloadKey((k) => k + 1);

  const handleApprove = async () => {
    if (!approval || actionLoading) return;
    setActionLoading('approve');
    setActionError(null);
    try {
      await api.approve(approval.id);
      // Refresh approval state
      const r = await api.approvalDetail(approval.id);
      setApproval(r.approval);
    } catch (e: any) {
      if (e.code === 'AGENT_NOT_ACTIVE') {
        setActionError(e.message ?? 'Agent is paused or disabled; approvals cannot be executed');
      } else if (e.status === 409) {
        setActionError(e.message ?? 'Approval state changed; please refresh');
      } else {
        setActionError(e.message ?? 'Approve failed');
      }
    } finally {
      setActionLoading(null);
    }
  };

  const handleReject = async () => {
    if (!approval || actionLoading) return;
    setRejectId(null);
    setActionLoading('reject');
    setActionError(null);
    try {
      await api.reject(approval.id);
      const r = await api.approvalDetail(approval.id);
      setApproval(r.approval);
    } catch (e: any) {
      if (e.status === 409) {
        setActionError(e.message ?? 'Approval state changed; please refresh');
      } else {
        setActionError(e.message ?? 'Reject failed');
      }
    } finally {
      setActionLoading(null);
    }
  };

  if (loading) return <Skeleton label="Loading approval..." />;
  if (error) return <EmptyState title="Failed to load approval" message={error} error={true} actionLabel="Retry" onAction={retry} />;
  if (!approval) return (
    <EmptyState title="Approval not found" message="This approval does not exist or you do not have access." />
  );

  const isExpired = approval.status === 'expired' || (approval.expiresAt ? new Date(approval.expiresAt) <= new Date() : false);
  const isPending = approval.status === 'pending_approval' && !isExpired;
  const canApprove = isPending;
  const canReject = isPending;

  const asset = approval.intent.asset || '';
  const amount = approval.intent.amount ? Number(approval.intent.amount) : NaN;
  // The engine enforces requireHumanApprovalForAmountAbove; approvalThreshold
  // is decorative and must not be shown as the enforced threshold (#326).
  const threshold = policy ? Number(policy.requireHumanApprovalForAmountAbove) : NaN;
  const assetSpending = spending && asset ? spending[asset] : undefined;
  const activityPath = `/agents/${approval.agentId}/activity/${approval.activityId}`;
  const lifecycle = getLifecycleState({ kind: 'approval', record: approval });

  return (
    <section>
      <div className="page-header">
        <div>
          <h1>Approval <code>{approval.id.slice(0, 8)}</code></h1>
          <p className="muted" title={approval.agentId}>
            Agent: {resolveAgentName(approval.agentId, agentNames)} · Activity:{' '}
            <Link to={activityPath}>{approval.activityId.slice(0, 8)}</Link>
          </p>
        </div>
        <Link to="/approvals" className="btn btn-ghost btn-sm">Back to Approvals</Link>
      </div>

      <LifecycleTrail activeStep={lifecycle.activeStep} failed={lifecycle.failed} />

      <div className="detail-grid">
        <DetailCard title="Status"><StatusBadge status={isExpired ? 'expired' : approval.status} /></DetailCard>
        <DetailCard title="Agent"><AgentName agentId={approval.agentId} agentNames={agentNames} showId /></DetailCard>
        <DetailCard title="Activity">
          <Link to={activityPath}><code>{approval.activityId.slice(0, 8)}</code></Link>
        </DetailCard>
        <DetailCard title="Intent Type">{approval.intent.type}</DetailCard>
        <DetailCard title="Amount">
          <div><span className="amount">{approval.intent.amount || '-'}</span>{asset ? ` ${asset}` : ''}</div>
          {policyUnavailable ? (
            <div className="muted">Approval threshold unavailable</div>
          ) : policy ? (
            <div className="muted">
              Approval threshold: {policy.requireHumanApprovalForAmountAbove}{asset ? ` ${asset}` : ''}
              {Number.isFinite(amount) && Number.isFinite(threshold) && (
                amount > threshold
                  ? ` — exceeds the threshold by ${formatAmount(amount - threshold)}${asset ? ` ${asset}` : ''}`
                  : amount < threshold
                    ? ` — within the threshold by ${formatAmount(threshold - amount)}${asset ? ` ${asset}` : ''}`
                    : ' — equal to the threshold'
              )}
            </div>
          ) : (
            <div className="muted">Loading approval threshold…</div>
          )}
        </DetailCard>
        <DetailCard title="Asset">{asset}</DetailCard>
        <DetailCard title="Daily Spending">
          {spendingUnavailable ? (
            <span className="muted">Daily spending unavailable</span>
          ) : spending ? (
            assetSpending ? (
              <div>
                <div>
                  Used today: {formatAmount(assetSpending.used)} of {assetSpending.limit}
                  {asset ? ` ${asset}` : ''} · Remaining: {formatAmount(assetSpending.remaining)}
                  {asset ? ` ${asset}` : ''}
                </div>
                {Number.isFinite(amount) && (
                  <div className="muted">
                    {amount > assetSpending.remaining
                      ? `Approving would exceed the daily limit by ${formatAmount(amount - assetSpending.remaining)}${asset ? ` ${asset}` : ''}`
                      : `Remaining after approval: ${formatAmount(assetSpending.remaining - amount)}${asset ? ` ${asset}` : ''}`}
                  </div>
                )}
              </div>
            ) : (
              <span className="muted">No daily spending data for {asset || 'this asset'}</span>
            )
          ) : (
            <span className="muted">Loading daily spending…</span>
          )}
        </DetailCard>
        <DetailCard title="Destination">{approval.intent.destination ?? '-'}</DetailCard>
        <DetailCard title="Policy Decision">
          <div>Result: {POLICY_RESULT_LABELS[approval.policyDecision.result] ?? approval.policyDecision.result}</div>
          {approval.policyDecision.rule && <div>Rule: {approval.policyDecision.rule}</div>}
          <div className="muted">{approval.policyDecision.reason}</div>
        </DetailCard>
        <DetailCard title="Expires At">
          {approval.expiresAt ? new Date(approval.expiresAt).toLocaleString() : 'No expiry'}
        </DetailCard>
        <DetailCard title="Created">{new Date(approval.createdAt).toLocaleString()}</DetailCard>
        {approval.approver && (
          <DetailCard title="Approver">{approval.approver}</DetailCard>
        )}
        {approval.approvedAt && (
          <DetailCard title="Approved At">{new Date(approval.approvedAt).toLocaleString()}</DetailCard>
        )}
        {approval.rejectedAt && (
          <DetailCard title="Rejected At">{new Date(approval.rejectedAt).toLocaleString()}</DetailCard>
        )}
        {approval.txHash && (
          <DetailCard title="Transaction Hash">
            <Address address={approval.txHash} />
          </DetailCard>
        )}
      </div>

      {approval.error && (
        <div className="error-banner">{approval.error}</div>
      )}

      {actionError && (
        <div className="error-banner">{actionError}</div>
      )}

      <div style={{ display: 'flex', gap: 'var(--space-sm)', marginTop: 'var(--space-lg)' }}>
        {canApprove && (
          <button className="btn btn-primary" disabled={actionLoading !== null} onClick={() => setConfirmApprove(true)}>
            {actionLoading === 'approve' ? 'Approving...' : 'Approve'}
          </button>
        )}
        {canReject && (
          <button className="btn btn-danger" disabled={actionLoading !== null} onClick={() => setRejectId(approval.id)}>
            {actionLoading === 'reject' ? 'Rejecting...' : 'Reject'}
          </button>
        )}
      </div>
      {canApprove && confirmApprove && (
        <ApproveConfirmationModal
          approval={approval}
          agentNames={agentNames}
          confirming={actionLoading === 'approve'}
          onCancel={() => setConfirmApprove(false)}
          onConfirm={() => {
            setConfirmApprove(false);
            handleApprove();
          }}
        />
      )}
      {canReject && rejectId === approval.id && (
        <ConfirmationModal title="Reject this approval?" actionLabel="Reject"
          onCancel={() => setRejectId(null)} onConfirm={handleReject} />
      )}
    </section>
  );
}
