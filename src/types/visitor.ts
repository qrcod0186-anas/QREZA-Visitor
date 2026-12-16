export type ServiceCode = 'car';

export type CarAlertType =
  | 'blocking_road'
  | 'lights_on'
  | 'doors_open'
  | 'vehicle_damaged'
  | 'other';

export type VisitorPageStatus =
  | 'loading'
  | 'valid'
  | 'invalid_or_not_found'
  | 'inactive_or_suspended'
  | 'visitor_blocked'
  | 'server_unavailable';

export type AlertSubmissionStatus =
  | 'idle'
  | 'confirming'
  | 'submitting'
  | 'alert_success'
  | 'rate_limited'
  | 'duplicate_cooldown'
  | 'security_failed'
  | 'blocked_visitor'
  | 'submit_error';

export type SubmitCarAlertOutcomeStatus = Exclude<
  AlertSubmissionStatus,
  'idle' | 'confirming' | 'submitting'
>;

export interface SubmitCarAlertResult {
  status: SubmitCarAlertOutcomeStatus;
  retryAfterSeconds?: number;
}

export interface CarVehiclePublicSummary {
  label: string | null;
  color: string | null;
  plateHint: string | null;
}

export interface CarContactPublicInfo {
  phoneAllowed: boolean;
  phoneE164: string | null;
}

export interface CarVisitorPublicData {
  status: Exclude<VisitorPageStatus, 'loading'>;
  service?: ServiceCode;
  ownerDisplayName?: string | null;
  vehicle?: CarVehiclePublicSummary | null;
  contact?: CarContactPublicInfo;
}

export interface CarAlertOption {
  value: CarAlertType;
  label: string;
  helper: string;
}

export type VisitorRouteMatch =
  | {kind: 'home'}
  | {kind: 'qr'; token: string}
  | {kind: 'not_found'};
