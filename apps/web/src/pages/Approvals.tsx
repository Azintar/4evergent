import { useEffect, useRef, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAgentNames } from '../agentNames';
import type { ApprovalRecord } from '../types';
import { AgentName, ApproveConfirmationModal, ConfirmationModal, Skeleton, EmptyState, IntentAmount, PaginationFooter } from '../components';

const PAGE_SIZE = 50;

type StatusFilter = 'pending_approval' | 'approved' | 'rejected' | 'expired';

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'pending_approval', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'expired', label: 'Expired' },
];

const EMPTY_STATES: Record<StatusFilter, { title: string; message: string }> = {
  pending_approval: {
    title: 'No pending approvals',
    message: 'Approvals requiring action will appear here.',
  },
  approved: {
    title: 'No approved approvals',
    message: 'Approved approvals will appear here for review.',
  },
  rejected: {
    title: 'No rejected approvals',
    message: 'Rejected approvals will appear here for review.',
  },
  expired: {
    title: 'No expired approvals',
    message: 'Expired approvals will appear here for review.',
  },
};

function decisionSummary(a: ApprovalRecord): string {
  const decidedAt = a.approvedAt ?? a.rejectedAt ?? a.expiredAt;
  const when = decidedAt ? new Date(decidedAt).toLocaleString() : null;
  const label =
    a.status === 'approved' ? 'Approved' :
    a.status === 'rejected' ? 'Rejected' :
    a.status === 'expired' ? 'Expired' : a.status;
  const parts = [when ? `${label} ${when}` : label];
  if (a.approver) parts.push(`by ${a.approver}`);
  return parts.join(' ');
}

export default function Approvals() {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('pending_approval');
  const [approvals, setApprovals] = useState<ApprovalRecord[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [approveTarget, setApproveTarget] = useState<ApprovalRecord | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const agentNames = useAgentNames();
  // Ignore responses from a superseded status filter so a slow fetch cannot
  // overwrite the list for the status the operator is now viewing.
  const requestSeq = useRef(0);

  const loadPage = useCallback(async (offset: number, replace: boolean) => {
    const seq = ++requestSeq.current;
    try {
      const r = await api.listApprovals(statusFilter, PAGE_SIZE, offset);
      if (seq !== requestSeq.current) return;
      setApprovals(replace ? r.approvals : (prev) => (prev ?? []).concat(r.approvals));
      setHasMore(r.hasMore);
      setTotal(r.total ?? null);
      setNextOffset(offset + r.approvals.length);
      if (!replace) setLoadMoreError(null);
    } catch (e: any) {
      if (seq !== requestSeq.current) return;
      if (replace) setError(e.message);
      else setLoadMoreError(e.message ?? 'Failed to load more approvals');
    }
  }, [statusFilter]);

  useEffect(() => {
    setApprovals(null);
    setHasMore(false);
    setTotal(null);
    setNextOffset(0);
    setError(null);
    setLoadMoreError(null);
    loadPage(0, true).catch(() => {});
  }, [loadPage]);

  const loadMore = () => {
    setLoadingMore(true);
    loadPage(nextOffset, false).finally(() => setLoadingMore(false));
  };

  const retryLoadMore = () => {
    setLoadMoreError(null);
    setLoadingMore(true);
    loadPage(nextOffset, false).finally(() => setLoadingMore(false));
  };

  const handleAction = (id: string, action: 'approve' | 'reject') => {
    if (loadingId === id) return;
    setLoadingId(id);
    const call = action === 'approve' ? api.approve(id) : api.reject(id);
    call
      .then(() => loadPage(0, true))
      .catch(() => { /* list untouched on failure; row remains */ })
      .finally(() => setLoadingId(null));
  };

  const retry = () => {
    setError(null);
    loadPage(0, true).catch(() => {});
  };

  const isPendingView = statusFilter === 'pending_approval';
  const statusLabel = STATUS_OPTIONS.find((o) => o.value === statusFilter)?.label.toLowerCase() ?? statusFilter;

  return (
    <section>
      <div className="page-header">
        <div>
          <h1>Approvals</h1>
          <p className="muted">Operational review queue for human-in-the-loop authorization.</p>
          {approvals !== null && total !== null && total > approvals.length && (
            <p className="muted">Showing {approvals.length} of {total} {statusLabel} approvals</p>
          )}
        </div>
      </div>

      <div className="filter-bar">
        <label htmlFor="approvals-status-filter">Status:</label>
        <select
          id="approvals-status-filter"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
        >
          {STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>

      {error ? (
        <EmptyState title="Failed to load approvals" message={error} error={true} actionLabel="Retry" onAction={retry} />
      ) : approvals === null ? (
        <Skeleton label="Loading approvals..." />
      ) : approvals.length === 0 ? (
        <EmptyState title={EMPTY_STATES[statusFilter].title} message={EMPTY_STATES[statusFilter].message} />
      ) : (
        <>
          <div className="table-wrapper">
            <table className="table">
              <thead>
                <tr>
                  <th>Approval</th><th>Agent</th><th>Intent</th><th>Amount</th>
                  {isPendingView ? <><th>Expires</th><th>Actions</th></> : <th>Decision</th>}
                </tr>
              </thead>
              <tbody>
                {approvals.map((a) => (
                  <tr key={a.id}>
                    <td><Link to={`/approvals/${a.id}`} className="table-row-link">{a.id.slice(0, 8)}</Link></td>
                    <td><AgentName agentId={a.agentId} agentNames={agentNames} /></td>
                    <td>{a.intent.type}</td>
                    <td><IntentAmount intent={a.intent} /></td>
                    {isPendingView ? (
                      <>
                        <td>{a.expiresAt ? new Date(a.expiresAt).toLocaleString() : 'no expiry'}</td>
                        <td>
                          {(() => {
                            const isExpired = a.status === 'expired' || (a.expiresAt ? new Date(a.expiresAt) <= new Date() : false);
                            if (isExpired) {
                              return <span className="badge badge-err">expired</span>;
                            }
                            return (
                              <div style={{ display: 'flex', gap: 'var(--space-xs)' }}>
                                <button className="btn btn-primary btn-sm" disabled={loadingId === a.id} onClick={() => setApproveTarget(a)}>
                                  {loadingId === a.id ? 'Processing...' : 'Approve'}
                                </button>
                                <button className="btn btn-danger btn-sm" disabled={loadingId === a.id} onClick={() => setRejectId(a.id)}>Reject</button>
                              </div>
                            );
                          })()}
                        </td>
                      </>
                    ) : (
                      <td>{decisionSummary(a)}</td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <PaginationFooter hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} itemCount={approvals.length} />
          {loadMoreError && <div className="error" role="alert">{loadMoreError} <button className="btn btn-secondary btn-sm" onClick={retryLoadMore}>Retry</button></div>}
        </>
      )}

      {approveTarget !== null && (
        <ApproveConfirmationModal
          approval={approveTarget}
          agentNames={agentNames}
          confirming={loadingId === approveTarget.id}
          onCancel={() => setApproveTarget(null)}
          onConfirm={() => {
            const id = approveTarget.id;
            setApproveTarget(null);
            handleAction(id, 'approve');
          }}
        />
      )}

      {rejectId !== null && (
        <ConfirmationModal title="Reject this approval?" actionLabel="Reject"
          onCancel={() => setRejectId(null)}
          onConfirm={() => {
            setRejectId(null);
            handleAction(rejectId, 'reject');
          }}
        />
      )}
    </section>
  );
}
