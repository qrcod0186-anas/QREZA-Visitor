import type {
  PersonalAdditionalLink,
  PersonalCardPublicProfile,
  PersonalPhoneEntry,
  PersonalWeekdayKey,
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

const WEEKDAY_ORDER: readonly PersonalWeekdayKey[] = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

const WEEKDAY_INDEX = new Map<PersonalWeekdayKey, number>(
  WEEKDAY_ORDER.map((day, index) => [day, index])
);

const WEEKDAY_LABELS: Record<PersonalWeekdayKey, {ar: string; en: string}> = {
  sunday: {ar: 'الأحد', en: 'Sunday'},
  monday: {ar: 'الاثنين', en: 'Monday'},
  tuesday: {ar: 'الثلاثاء', en: 'Tuesday'},
  wednesday: {ar: 'الأربعاء', en: 'Wednesday'},
  thursday: {ar: 'الخميس', en: 'Thursday'},
  friday: {ar: 'الجمعة', en: 'Friday'},
  saturday: {ar: 'السبت', en: 'Saturday'},
};

const WEEKDAY_ALIASES: Record<string, PersonalWeekdayKey> = {
  sun: 'sunday',
  sunday: 'sunday',
  الأحد: 'sunday',
  الاحد: 'sunday',
  أحد: 'sunday',
  احد: 'sunday',
  mon: 'monday',
  monday: 'monday',
  الاثنين: 'monday',
  الإثنين: 'monday',
  اثنين: 'monday',
  إثنين: 'monday',
  tue: 'tuesday',
  tues: 'tuesday',
  tuesday: 'tuesday',
  الثلاثاء: 'tuesday',
  ثلاثاء: 'tuesday',
  wed: 'wednesday',
  wednesday: 'wednesday',
  الأربعاء: 'wednesday',
  الاربعاء: 'wednesday',
  أربعاء: 'wednesday',
  اربعاء: 'wednesday',
  thu: 'thursday',
  thur: 'thursday',
  thurs: 'thursday',
  thursday: 'thursday',
  الخميس: 'thursday',
  خميس: 'thursday',
  fri: 'friday',
  friday: 'friday',
  الجمعة: 'friday',
  الجمعه: 'friday',
  جمعة: 'friday',
  جمعه: 'friday',
  sat: 'saturday',
  saturday: 'saturday',
  السبت: 'saturday',
  سبت: 'saturday',
};

const TIME_24H_REGEX = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
const TIME_12H_REGEX = /^(0?[1-9]|1[0-2]):([0-5]\d)\s*(AM|PM)$/i;
const CLOSED_TEXT_VALUES = new Set([
  'closed',
  'off',
  'day off',
  'holiday',
  'مغلق',
  'إجازة',
  'اجازة',
  'إجازة أسبوعية',
  'اجازة اسبوعية',
  'عطلة',
]);

export function resolveWeekdayKey(rawDay: string): PersonalWeekdayKey | null {
  const normalized = rawDay.replace(CONTROL_CHARS_REGEX, '').trim().toLowerCase();
  return WEEKDAY_ALIASES[normalized] ?? null;
}

export function getLocalizedWeekdayName(
  entry: PersonalWorkingHourEntry,
  lang: 'ar' | 'en'
): string {
  if (entry.dayKey) {
    return WEEKDAY_LABELS[entry.dayKey][lang];
  }
  return entry.day;
}

function normalizeTimeValue(raw: unknown): string | null {
  const cleaned = cleanText(raw, 20);
  if (!cleaned) {
    return null;
  }
  const match24 = TIME_24H_REGEX.exec(cleaned);
  if (match24) {
    const hours = String(Number(match24[1])).padStart(2, '0');
    return `${hours}:${match24[2]}`;
  }
  const match12 = TIME_12H_REGEX.exec(cleaned);
  if (match12) {
    const hours = String(Number(match12[1])).padStart(2, '0');
    const period = match12[3].toUpperCase();
    return `${hours}:${match12[2]} ${period}`;
  }
  return null;
}

export function formatTimeDisplay(rawTime: string): string {
  const match24 = TIME_24H_REGEX.exec(rawTime.trim());
  if (match24) {
    const hour24 = Number(match24[1]);
    const minute = match24[2];
    const period = hour24 >= 12 ? 'PM' : 'AM';
    const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
    return `${String(hour12).padStart(2, '0')}:${minute} ${period}`;
  }
  return rawTime.trim();
}

export function getLocalizedWorkingHourTime(
  entry: PersonalWorkingHourEntry,
  lang: 'ar' | 'en'
): string {
  if (entry.isClosed) {
    return lang === 'ar' ? 'إجازة أسبوعية' : 'Closed';
  }
  if (entry.open && entry.close) {
    return `${formatTimeDisplay(entry.open)} – ${formatTimeDisplay(entry.close)}`;
  }
  return entry.hours;
}

/**
 * Accepts only valid WhatsApp links containing a phone number (7-15 digits)
 * or raw valid phone numbers converted safely to https://wa.me/<digits>.
 */
export function sanitizeWhatsAppUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) {
    return null;
  }

  // Raw phone number support if backend ever sends E.164/digits directly
  if (PHONE_CHARS_REGEX.test(trimmed)) {
    const digits = trimmed.replace(/\D/g, '');
    if (/^[1-9]\d{6,14}$/.test(digits)) {
      return `https://wa.me/${digits}`;
    }
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'wa.me') {
    const pathDigits = parsed.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
    if (!/^[1-9]\d{6,14}$/.test(pathDigits)) {
      return null;
    }
    return `https://wa.me/${pathDigits}`;
  }

  if (host === 'api.whatsapp.com' || host === 'web.whatsapp.com') {
    const phoneParam = parsed.searchParams.get('phone')?.replace(/\D/g, '') ?? '';
    if (!/^[1-9]\d{6,14}$/.test(phoneParam)) {
      return null;
    }
    return `https://wa.me/${phoneParam}`;
  }

  return null;
}

function buildWorkingHourEntry(
  rawDay: unknown,
  rawValue: unknown
): PersonalWorkingHourEntry | null {
  const cleanedDay = cleanText(rawDay, 60);
  if (!cleanedDay) {
    return null;
  }
  const dayKey = resolveWeekdayKey(cleanedDay);
  const canonicalDayLabel = dayKey ? WEEKDAY_LABELS[dayKey].ar : cleanedDay;

  // Object shape: { open: "09:00", close: "18:00", closed: false }
  if (isPlainRecord(rawValue)) {
    const isClosedExplicit = rawValue.closed === true;
    const open = normalizeTimeValue(rawValue.open ?? rawValue.from ?? rawValue.start);
    const close = normalizeTimeValue(rawValue.close ?? rawValue.to ?? rawValue.end);

    if (isClosedExplicit) {
      return {
        day: canonicalDayLabel,
        dayKey,
        hours: 'Closed',
        open: null,
        close: null,
        isClosed: true,
      };
    }

    if (open && close) {
      return {
        day: canonicalDayLabel,
        dayKey,
        hours: `${formatTimeDisplay(open)} – ${formatTimeDisplay(close)}`,
        open,
        close,
        isClosed: false,
      };
    }

    // Legacy nested string value inside object (e.g. { hours: "09:00 - 17:00" })
    const legacyHours = cleanText(rawValue.hours ?? rawValue.value ?? rawValue.time, 80);
    if (legacyHours) {
      const closedByText = CLOSED_TEXT_VALUES.has(legacyHours.toLowerCase());
      return {
        day: canonicalDayLabel,
        dayKey,
        hours: closedByText ? 'Closed' : legacyHours,
        open: null,
        close: null,
        isClosed: closedByText,
      };
    }

    return null;
  }

  // String shape: "09:00 - 17:00" or "Closed" / "إجازة أسبوعية"
  const stringHours = cleanText(rawValue, 80);
  if (!stringHours) {
    return null;
  }

  const closedByText = CLOSED_TEXT_VALUES.has(stringHours.toLowerCase());
  return {
    day: canonicalDayLabel,
    dayKey,
    hours: closedByText ? 'Closed' : stringHours,
    open: null,
    close: null,
    isClosed: closedByText,
  };
}

function sortWorkingHours(entries: PersonalWorkingHourEntry[]): PersonalWorkingHourEntry[] {
  return [...entries].sort((a, b) => {
    const idxA = a.dayKey ? (WEEKDAY_INDEX.get(a.dayKey) ?? 99) : 99;
    const idxB = b.dayKey ? (WEEKDAY_INDEX.get(b.dayKey) ?? 99) : 99;
    return idxA - idxB;
  });
}

function sanitizeWorkingHours(raw: unknown): PersonalWorkingHourEntry[] {
  let candidate: unknown = raw;

  // Handle stringified JSON safely in case upstream returns JSON text
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      return [];
    }
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }

  const entries: PersonalWorkingHourEntry[] = [];
  const seenKeys = new Set<string>();

  if (Array.isArray(candidate)) {
    for (const item of candidate) {
      if (entries.length >= 14 || !isPlainRecord(item)) {
        continue;
      }
      const entry = buildWorkingHourEntry(item.day ?? item.label ?? item.key, item);
      if (!entry) {
        continue;
      }
      const dedupeKey = entry.dayKey ?? entry.day.toLowerCase();
      if (seenKeys.has(dedupeKey)) {
        continue;
      }
      seenKeys.add(dedupeKey);
      entries.push(entry);
    }
    return sortWorkingHours(entries);
  }

  if (isPlainRecord(candidate)) {
    for (const [key, value] of Object.entries(candidate)) {
      if (entries.length >= 14) {
        break;
      }
      const entry = buildWorkingHourEntry(key, value);
      if (!entry) {
        continue;
      }
      const dedupeKey = entry.dayKey ?? entry.day.toLowerCase();
      if (seenKeys.has(dedupeKey)) {
        continue;
      }
      seenKeys.add(dedupeKey);
      entries.push(entry);
    }
    return sortWorkingHours(entries);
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
    whatsappUrl: sanitizeWhatsAppUrl(rawRow.whatsapp_url),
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
      ? sanitizeWhatsAppUrl(rawRow.whatsapp_url)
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
