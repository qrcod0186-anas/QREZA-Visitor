export type ServiceCode = 'car' | 'personal';

export type CarAlertType = string;

export type VisitorPageStatus =
  | 'loading'
  | 'valid'
  | 'session_expired'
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
  | 'session_expired'
  | 'security_failed'
  | 'blocked_visitor'
  | 'alert_type_inactive'
  | 'alert_type_not_allowed'
  | 'alert_types_unavailable'
  | 'invalid_details'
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
  whatsappAllowed: boolean;
  whatsappPhoneE164: string | null;
}

export interface CarViewSessionInfo {
  token?: string;
  sessionId: string;
  issuedAt: number;
  expiresAt: number;
  serverNow: number;
}

export type CreateCarSessionResult =
  | {
      status: 'session_created';
      sessionToken: string;
      redirectPath: string;
      sessionId: string;
      issuedAt: number;
      expiresAt: number;
      serverNow: number;
    }
  | {
      status:
        | 'invalid_or_not_found'
        | 'inactive_or_suspended'
        | 'visitor_blocked'
        | 'server_unavailable';
    };

export interface CarAlertOption {
  value: CarAlertType;
  label: string;
  helper: string;
}

export interface CarVisitorPublicData {
  status: Exclude<VisitorPageStatus, 'loading'>;
  service?: ServiceCode;
  ownerDisplayName?: string | null;
  vehicle?: CarVehiclePublicSummary | null;
  contact?: CarContactPublicInfo;
  viewSession?: CarViewSessionInfo;
  alertTypes?: CarAlertOption[];
  alertTypesError?: boolean;
}

export type VisitorRouteMatch =
  | {kind: 'home'}
  | {kind: 'qr'; token: string}
  | {kind: 'view_session'; sessionToken: string}
  | {kind: 'not_found'};

export type VisitorDeviceType = 'mobile' | 'tablet' | 'desktop' | 'unknown';

export interface VisitorDeviceMetadata {
  deviceType: VisitorDeviceType;
  vendor: string | null;
  model: string | null;
  osName: string | null;
  osVersion: string | null;
  browserName: string | null;
  browserVersion: string | null;
}

export type UnblockRequestOutcomeStatus =
  | 'submitted'
  | 'already_open'
  | 'limit_reached'
  | 'not_blocked'
  | 'security_failed'
  | 'invalid_request'
  | 'server_unavailable';

export interface SubmitUnblockRequestResult {
  status: UnblockRequestOutcomeStatus;
}
