import {
  buildSecurityHeaders,
  type CfPagesContext,
  OPAQUE_TOKEN_REGEX,
  parseBoundedJsonBody,
  sha256Hex,
} from '../../../_lib/carSecurity';
import {buildRevokedViewSessionCookie} from '../../../_lib/carSession';

function jsonResponse(
  payload: Record<string, unknown>,
  status: number,
  headers: Record<string, string>
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {...headers, 'Content-Type': 'application/json'},
  });
}

export async function onRequestOptions(context: CfPagesContext): Promise<Response> {
  const headers = buildSecurityHeaders(context.request, context.env);
  if (!headers) {
    return new Response(JSON.stringify({status: 'forbidden'}), {
      status: 403,
      headers: {'Content-Type': 'application/json'},
    });
  }
  return new Response(null, {status: 204, headers});
}

export async function onRequestPost(context: CfPagesContext): Promise<Response> {
  const headers = buildSecurityHeaders(context.request, context.env);
  if (!headers) {
    return new Response(JSON.stringify({status: 'forbidden'}), {
      status: 403,
      headers: {'Content-Type': 'application/json'},
    });
  }

  const parsed = await parseBoundedJsonBody(context.request);
  if (!parsed.ok) {
    return jsonResponse(
      {status: 'invalid_request'},
      parsed.reason === 'too_large' ? 413 : 400,
      headers
    );
  }

  const rawToken =
    typeof parsed.data.token === 'string' ? parsed.data.token.trim() : '';
  if (!OPAQUE_TOKEN_REGEX.test(rawToken)) {
    return jsonResponse({status: 'invalid_or_not_found'}, 404, headers);
  }

  const viewSessionToken =
    typeof parsed.data.viewSessionToken === 'string'
      ? parsed.data.viewSessionToken.trim()
      : undefined;

  const tokenHash = await sha256Hex(rawToken);
  const revokedCookie = await buildRevokedViewSessionCookie(
    context.request,
    context.env,
    tokenHash,
    viewSessionToken
  );

  return jsonResponse(
    {status: 'session_expired'},
    200,
    {
      ...headers,
      'Set-Cookie': revokedCookie,
    }
  );
}
