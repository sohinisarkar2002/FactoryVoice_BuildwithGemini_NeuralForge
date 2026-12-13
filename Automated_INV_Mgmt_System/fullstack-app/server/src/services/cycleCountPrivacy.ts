/**
 * Blind cycle counts: until a Manager/Admin has reviewed a count, the Viewer who
 * submitted it must not learn the system stock snapshot (or the variance, which
 * reveals it). Managers and Admins always see the full record.
 */
export function redactPendingCountForViewer<T extends { status: string; systemCount: number; variance: number }>(
  count: T,
  role: string
): Omit<T, 'systemCount' | 'variance'> & { systemCount: number | null; variance: number | null } {
  const hide = role === 'VIEWER' && count.status === 'SUBMITTED';
  return {
    ...count,
    systemCount: hide ? null : count.systemCount,
    variance: hide ? null : count.variance
  };
}
