import type {
  PersonalAdditionalLink,
  PersonalCardPublicProfile,
  PersonalPhoneEntry,
  PersonalWorkingHourEntry,
} from '../../types/personalCard';
import type {ServiceCode} from '../../types/visitor';

const ALLOWED_SERVICE_CODES = new Set<string>(['car', 'personal']);
const EMAIL_REGEX = /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/;
const PHONE_CHARS_REGEX = /^\+?[0-9][0-9\s\-().]{5,24}$/;
const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/g;

export const EMPTY_PERSONAL_PROFILE: PersonalCardPublicProfile = {
  honorific: null,
  fullName: null,
  jobTitle: null,
  bio: null,
  profilePhotoUrl: null,
  officeName: null,
  workAddress: null,
  googleMapsUrl: null,
  whatsappUrl: null,
  linkedinUrl: null,
  instagramUrl: null,
  xUrl: null,
  email: null,
  websiteUrl: null,
  additionalLinks: [],
  phoneNumbers: [],
  workingHours: [],
};

/**
 * Only accepts a service code returned directly by the server/database.
 * Never reads URL query strings or client-supplied overrides.
 */
export function parseServerServiceCode(raw: unknown): ServiceCode | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  return ALLOWED_SERVICE_CODES.has(normalized)
    ? (normalized as ServiceCode)
    : null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Strictly checks public_visibility[key] === true.
 * An empty object ({}), missing key, false, or truthy non-boolean hides the field.
 */
export function isPublicFieldVisible(
  visibility: unknown,
  key: string
): boolean {
  if (!isPlainRecord(visibility)) {
    return false;
  }
  return visibility[key] === true;
}

function cleanText(raw: unknown, maxLength: number): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw.replace(CONTROL_CHARS_REGEX, '').trim();
  return cleaned.length > 0 ? cleaned.slice(0, maxLength) : null;
}

function cleanMultilineText(raw: unknown, maxLength: number): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, maxLength) : null;
}

export function sanitizeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function sanitizePhotoUrl(raw: unknown): string | null {
  const url = sanitizeExternalUrl(raw);
  if (!url) {
    return null;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function sanitizeEmail(raw: unknown): string | null {
  const cleaned = cleanText(raw, 254);
  if (!cleaned || !EMAIL_REGEX.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function sanitizePhoneNumber(raw: unknown): {display: string; telHref: string} | null {
  const cleaned = cleanText(raw, 32);
  if (!cleaned || !PHONE_CHARS_REGEX.test(cleaned)) {
    return null;
  }
  const hasPlus = cleaned.startsWith('+');
  const digitsOnly = cleaned.replace(/\D/g, '');
  if (digitsOnly.length < 6 || digitsOnly.length > 15) {
    return null;
  }
  return {
    display: cleaned,
    telHref: `tel:${hasPlus ? '+' : ''}${digitsOnly}`,
  };
}

function sanitizePhoneNumbers(raw: unknown): PersonalPhoneEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: PersonalPhoneEntry[] = [];
  for (const item of raw) {
    if (out.length >= 10) {
      break;
    }
    if (typeof item === 'string') {
      const phone = sanitizePhoneNumber(item);
      if (phone) {
        out.push({number: phone.display, label: null, telHref: phone.telHref});
      }
      continue;
    }
    if (!isPlainRecord(item)) {
      continue;
    }
    const rawNum = item.number ?? item.phone ?? item.value;
    const phone = sanitizePhoneNumber(rawNum);
    if (!phone) {
      continue;
    }
    const label = cleanText(item.label ?? item.title, 60);
    out.push({number: phone.display, label, telHref: phone.telHref});
  }
  return out;
}

function sanitizeAdditionalLinks(raw: unknown): PersonalAdditionalLink[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: PersonalAdditionalLink[] = [];
  for (const item of raw) {
    if (out.length >= 12 || !isPlainRecord(item)) {
      continue;
    }
    const url = sanitizeExternalUrl(item.url ?? item.href);
    if (!url) {
      continue;
    }
    const label = cleanText(item.label ?? item.title, 80);
    if (!label) {
      continue;
    }
    out.push({label, url});
  }
  return out;
}

function sanitizeWorkingHours(raw: unknown): PersonalWorkingHourEntry[] {
  if (Array.isArray(raw)) {
    const out: PersonalWorkingHourEntry[] = [];
    for (const item of raw) {
      if (out.length >= 14 || !isPlainRecord(item)) {
        continue;
      }
      const day = cleanText(item.day ?? item.label, 60);
      const hours = cleanText(item.hours ?? item.value ?? item.time, 80);
      if (day && hours) {
        out.push({day, hours});
      }
    }
    return out;
  }
  if (isPlainRecord(raw)) {
    const out: PersonalWorkingHourEntry[] = [];
    for (const [k, v] of Object.entries(raw)) {
      if (out.length >= 14) {
        break;
      }
      const day = cleanText(k, 60);
      const hours = cleanText(v, 80);
      if (day && hours) {
        out.push({day, hours});
      }
    }
    return out;
  }
  return [];
}

/**
 * Maps an already server-filtered snake_case profile object into PersonalCardPublicProfile.
 * Used by personalCardAdapter when the deployed Edge Function has already applied
 * public_visibility server-side. If rawRow itself contains a public_visibility map,
 * delegates to sanitizePersonalCardPublicProfile so === true is strictly enforced.
 */
export function sanitizeServerFilteredPersonalProfile(
  rawRow: unknown
): PersonalCardPublicProfile {
  if (!isPlainRecord(rawRow)) {
    return {...EMPTY_PERSONAL_PROFILE, additionalLinks: [], phoneNumbers: [], workingHours: []};
  }

  if (Object.prototype.hasOwnProperty.call(rawRow, 'public_visibility')) {
    return sanitizePersonalCardPublicProfile(rawRow, rawRow.public_visibility);
  }

  return {
    honorific: cleanText(rawRow.honorific, 40),
    fullName: cleanText(rawRow.full_name, 120),
    jobTitle: cleanText(rawRow.job_title, 120),
    bio: cleanMultilineText(rawRow.bio, 1000),
    profilePhotoUrl: sanitizePhotoUrl(rawRow.profile_photo_url),
    officeName: cleanText(rawRow.office_name, 120),
    workAddress: cleanMultilineText(rawRow.work_address, 300),
    googleMapsUrl: sanitizeExternalUrl(rawRow.google_maps_url),
    whatsappUrl: sanitizeExternalUrl(rawRow.whatsapp_url),
    linkedinUrl: sanitizeExternalUrl(rawRow.linkedin_url),
    instagramUrl: sanitizeExternalUrl(rawRow.instagram_url),
    xUrl: sanitizeExternalUrl(rawRow.x_url),
    email: sanitizeEmail(rawRow.email),
    websiteUrl: sanitizeExternalUrl(rawRow.website_url),
    additionalLinks: sanitizeAdditionalLinks(rawRow.additional_links),
    phoneNumbers: sanitizePhoneNumbers(rawRow.phone_numbers),
    workingHours: sanitizeWorkingHours(rawRow.working_hours),
  };
}

/**
 * Defense-in-depth sanitizer enforcing public_visibility strictly on every field.
 * Always strips internal columns (card_id, owner_user_id, unknown properties).
 */
export function sanitizePersonalCardPublicProfile(
  rawRow: unknown,
  rawVisibility?: unknown
): PersonalCardPublicProfile {
  if (!isPlainRecord(rawRow)) {
    return {...EMPTY_PERSONAL_PROFILE, additionalLinks: [], phoneNumbers: [], workingHours: []};
  }

  const visibility =
    rawVisibility !== undefined ? rawVisibility : rawRow.public_visibility;

  return {
    honorific: isPublicFieldVisible(visibility, 'honorific')
      ? cleanText(rawRow.honorific, 40)
      : null,
    fullName: isPublicFieldVisible(visibility, 'full_name')
      ? cleanText(rawRow.full_name, 120)
      : null,
    jobTitle: isPublicFieldVisible(visibility, 'job_title')
      ? cleanText(rawRow.job_title, 120)
      : null,
    bio: isPublicFieldVisible(visibility, 'bio')
      ? cleanMultilineText(rawRow.bio, 1000)
      : null,
    profilePhotoUrl: isPublicFieldVisible(visibility, 'profile_photo_url')
      ? sanitizePhotoUrl(rawRow.profile_photo_url)
      : null,
    officeName: isPublicFieldVisible(visibility, 'office_name')
      ? cleanText(rawRow.office_name, 120)
      : null,
    workAddress: isPublicFieldVisible(visibility, 'work_address')
      ? cleanMultilineText(rawRow.work_address, 300)
      : null,
    googleMapsUrl: isPublicFieldVisible(visibility, 'google_maps_url')
      ? sanitizeExternalUrl(rawRow.google_maps_url)
      : null,
    whatsappUrl: isPublicFieldVisible(visibility, 'whatsapp_url')
      ? sanitizeExternalUrl(rawRow.whatsapp_url)
      : null,
    linkedinUrl: isPublicFieldVisible(visibility, 'linkedin_url')
      ? sanitizeExternalUrl(rawRow.linkedin_url)
      : null,
    instagramUrl: isPublicFieldVisible(visibility, 'instagram_url')
      ? sanitizeExternalUrl(rawRow.instagram_url)
      : null,
    xUrl: isPublicFieldVisible(visibility, 'x_url')
      ? sanitizeExternalUrl(rawRow.x_url)
      : null,
    email: isPublicFieldVisible(visibility, 'email')
      ? sanitizeEmail(rawRow.email)
      : null,
    websiteUrl: isPublicFieldVisible(visibility, 'website_url')
      ? sanitizeExternalUrl(rawRow.website_url)
      : null,
    additionalLinks: isPublicFieldVisible(visibility, 'additional_links')
      ? sanitizeAdditionalLinks(rawRow.additional_links)
      : [],
    phoneNumbers: isPublicFieldVisible(visibility, 'phone_numbers')
      ? sanitizePhoneNumbers(rawRow.phone_numbers)
      : [],
    workingHours: isPublicFieldVisible(visibility, 'working_hours')
      ? sanitizeWorkingHours(rawRow.working_hours)
      : [],
  };
}

function escapeVCardValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * Checks whether a sanitized public personal card profile has any visible content.
 */
export function hasAnyVisiblePersonalContent(
  profile: PersonalCardPublicProfile
): boolean {
  return Boolean(
    profile.honorific ||
      profile.fullName ||
      profile.jobTitle ||
      profile.bio ||
      profile.profilePhotoUrl ||
      profile.officeName ||
      profile.workAddress ||
      profile.googleMapsUrl ||
      profile.whatsappUrl ||
      profile.linkedinUrl ||
      profile.instagramUrl ||
      profile.xUrl ||
      profile.email ||
      profile.websiteUrl ||
      profile.additionalLinks.length > 0 ||
      profile.phoneNumbers.length > 0 ||
      profile.workingHours.length > 0
  );
}

/**
 * Checks whether a sanitized public personal card profile has enough allowed data for vCard export.
 */
export function canExportPersonalVCard(
  profile: PersonalCardPublicProfile
): boolean {
  return Boolean(
    profile.fullName ||
      profile.phoneNumbers.length > 0 ||
      profile.email ||
      profile.websiteUrl
  );
}

/**
 * Builds a UTF-8 vCard 3.0 string strictly from already-sanitized visible fields.
 * Never includes hidden, internal, placeholder, or mock data.
 */
export function buildPersonalCardVCard(
  profile: PersonalCardPublicProfile
): string | null {
  if (!canExportPersonalVCard(profile)) {
    return null;
  }

  const lines: string[] = ['BEGIN:VCARD', 'VERSION:3.0'];

  const fullNameParts = [profile.honorific, profile.fullName].filter(
    (part): part is string => Boolean(part && part.trim())
  );
  if (fullNameParts.length > 0) {
    const fn = fullNameParts.join(' ');
    lines.push(`FN;CHARSET=UTF-8:${escapeVCardValue(fn)}`);
    const familyOrFull = escapeVCardValue(profile.fullName ?? fn);
    const prefix = profile.honorific ? escapeVCardValue(profile.honorific) : '';
    lines.push(`N;CHARSET=UTF-8:${familyOrFull};;;${prefix};`);
  }

  if (profile.officeName) {
    lines.push(`ORG;CHARSET=UTF-8:${escapeVCardValue(profile.officeName)}`);
  }

  if (profile.jobTitle) {
    lines.push(`TITLE;CHARSET=UTF-8:${escapeVCardValue(profile.jobTitle)}`);
  }

  for (const phone of profile.phoneNumbers) {
    const rawHrefValue = phone.telHref.replace(/^tel:/i, '').trim();
    if (!rawHrefValue) {
      continue;
    }
    const labelPart = phone.label
      ? `;TYPE=VOICE,WORK`
      : `;TYPE=VOICE,CELL`;
    lines.push(`TEL${labelPart}:${rawHrefValue}`);
  }

  if (profile.email) {
    lines.push(`EMAIL;TYPE=INTERNET:${escapeVCardValue(profile.email)}`);
  }

  if (profile.websiteUrl) {
    lines.push(`URL:${escapeVCardValue(profile.websiteUrl)}`);
  }

  if (profile.workAddress) {
    lines.push(`ADR;TYPE=WORK;CHARSET=UTF-8:;;${escapeVCardValue(profile.workAddress)};;;;`);
  }

  if (profile.bio) {
    lines.push(`NOTE;CHARSET=UTF-8:${escapeVCardValue(profile.bio)}`);
  }

  lines.push('END:VCARD');
  return `${lines.join('\r\n')}\r\n`;
}
