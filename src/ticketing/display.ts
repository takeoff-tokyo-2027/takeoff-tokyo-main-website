const paymentLabels = new Map([
  ['pending', 'Pending'],
  ['processing', 'Processing'],
  ['paid', 'Paid'],
  ['failed', 'Failed'],
  ['expired', 'Expired'],
  ['not_applicable', 'Free'],
]);

export function paymentStatusLabel(status: unknown): string {
  return (typeof status === 'string' && paymentLabels.get(status)) || 'Needs review';
}

export function ticketStatusLabel(status: string): string {
  if (status === 'not_sent') return 'Not Sent';
  return ['active', 'revoked', 'suspended'].includes(status)
    ? ticketTypeLabel(status)
    : 'Unavailable';
}

export function ticketTypeLabel(code: string): string {
  return code.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
}

export interface AdmissionDetails {
  name: string | null;
  email: string | null;
  type: string | null;
}

export function admissionLabel(admission: AdmissionDetails) {
  return (
    [admission.name, admission.email, admission.type && ticketTypeLabel(admission.type)]
      .filter(Boolean)
      .join(' · ') || 'Admission details unavailable'
  );
}
