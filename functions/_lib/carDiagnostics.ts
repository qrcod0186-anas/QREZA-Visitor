export type DiagnosticEndpoint =
  | '/api/public/car/session/create'
  | '/api/public/car/session/view'
  | '/api/public/car/session-invalidate'
  | '/api/public/car/resolve'
  | '/api/public/car/alert'
  | '/api/public/car/unblock-request';

export type DiagnosticStage =
  | 'security_headers'
  | 'parse_request_body'
  | 'validate_qr_token'
  | 'validate_session_token'
  | 'validate_visitor_key'
  | 'validate_alert_input'
  | 'validate_unblock_input'
  | 'check_env_config'
  | 'central_create_session'
  | 'central_get_view_session'
  | 'central_invalidate_session'
  | 'transitional_get_car_page'
  | 'transitional_verify_cookie'
  | 'submit_alert_upstream'
  | 'submit_unblock_upstream'
  | 'legacy_resolve_car_page';

export type DiagnosticService =
  | 'cloudflare_pages'
  | 'supabase_create_car_view_session'
  | 'supabase_get_car_view_session'
  | 'supabase_invalidate_car_view_session'
  | 'supabase_get_car_visitor_page'
  | 'supabase_submit_car_visitor_alert'
  | 'supabase_submit_car_visitor_unblock_request';

export type DiagnosticErrorType =
  | 'forbidden_origin'
  | 'payload_too_large'
  | 'invalid_json'
  | 'invalid_qr_token_format'
  | 'invalid_session_token_format'
  | 'invalid_visitor_key'
  | 'session_revoked_in_isolate'
  | 'session_expired_or_missing_cookie'
  | 'invalid_alert_payload'
  | 'missing_upstream_url'
  | 'upstream_function_not_found'
  | 'upstream_auth_error'
  | 'upstream_http_error'
  | 'malformed_upstream_payload'
  | 'invalid_upstream_session_metadata'
  | 'upstream_network_error'
  | 'upstream_rate_limited'
  | 'upstream_security_failed'
  | 'upstream_card_rejected'
  | 'visitor_blocked';

export interface SafeDiagnosticRecord {
  event: 'qreza_car_diagnostic';
  traceId: string;
  endpoint: DiagnosticEndpoint;
  stage: DiagnosticStage;
  service: DiagnosticService;
  httpStatus: number;
  errorType: DiagnosticErrorType;
}

export function createDiagnosticTraceId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(new ArrayBuffer(16));
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function logCarDiagnostic(params: {
  traceId: string;
  endpoint: DiagnosticEndpoint;
  stage: DiagnosticStage;
  service: DiagnosticService;
  httpStatus: number;
  errorType: DiagnosticErrorType;
}): SafeDiagnosticRecord {
  // Strict allowlist: never include tokens, hashes, phone numbers, owner names, or vehicle data.
  const entry: SafeDiagnosticRecord = {
    event: 'qreza_car_diagnostic',
    traceId: params.traceId,
    endpoint: params.endpoint,
    stage: params.stage,
    service: params.service,
    httpStatus: Number.isFinite(params.httpStatus) ? Math.trunc(params.httpStatus) : 0,
    errorType: params.errorType,
  };
  console.error(JSON.stringify(entry));
  return entry;
}

export function classifyUpstreamHttpError(status: number): DiagnosticErrorType {
  if (status === 401 || status === 403) {
    return 'upstream_auth_error';
  }
  return 'upstream_http_error';
}
