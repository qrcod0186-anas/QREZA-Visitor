import type {VisitorDeviceMetadata, VisitorDeviceType} from '../types/visitor';

interface NavigatorUABrandVersion {
  brand: string;
  version: string;
}

interface NavigatorUADataValues {
  mobile?: boolean;
  platform?: string;
  platformVersion?: string;
  model?: string;
  brands?: NavigatorUABrandVersion[];
  fullVersionList?: NavigatorUABrandVersion[];
}

interface NavigatorUAData {
  mobile?: boolean;
  platform?: string;
  brands?: NavigatorUABrandVersion[];
  getHighEntropyValues?: (hints: string[]) => Promise<NavigatorUADataValues>;
}

interface NavigatorWithUAData extends Navigator {
  userAgentData?: NavigatorUAData;
}

const VALID_DEVICE_TYPES = new Set<VisitorDeviceType>([
  'mobile',
  'tablet',
  'desktop',
  'unknown',
]);

function cleanValue(raw: unknown, maxLength: number): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  // Strip ASCII control characters and collapse whitespace
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return null;
  }
  return cleaned.slice(0, maxLength);
}

function detectDeviceType(ua: string, uaDataMobile?: boolean): VisitorDeviceType {
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    return 'tablet';
  }
  if (uaDataMobile === true || /Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua)) {
    return 'mobile';
  }
  if (ua.length > 0) {
    return 'desktop';
  }
  return 'unknown';
}

function parseVendorAndModelFromUA(ua: string): {vendor: string | null; model: string | null} {
  if (/iPhone/i.test(ua)) {
    return {vendor: 'Apple', model: 'iPhone'};
  }
  if (/iPad/i.test(ua)) {
    return {vendor: 'Apple', model: 'iPad'};
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return {vendor: 'Apple', model: null};
  }
  if (/SM-[A-Za-z0-9-]+/.test(ua)) {
    const match = ua.match(/\b(SM-[A-Za-z0-9-]+)\b/);
    return {vendor: 'Samsung', model: match ? match[1] : null};
  }
  if (/Pixel\s+[A-Za-z0-9 ]+/i.test(ua)) {
    const match = ua.match(/\b(Pixel\s+[A-Za-z0-9]+(?:\s+Pro|\s+XL|\s+a)?)\b/i);
    return {vendor: 'Google', model: match ? match[1] : null};
  }
  if (/Huawei|HONOR/i.test(ua)) {
    return {vendor: /HONOR/i.test(ua) ? 'Honor' : 'Huawei', model: null};
  }
  return {vendor: null, model: null};
}

function parseOsFromUA(ua: string): {osName: string | null; osVersion: string | null} {
  const iosMatch = ua.match(/OS\s+(\d+(?:[._]\d+){0,2})\s+like\s+Mac\s+OS\s+X/i);
  if (iosMatch && /iPhone|iPad|iPod/i.test(ua)) {
    return {osName: 'iOS', osVersion: iosMatch[1].replace(/_/g, '.')};
  }
  const androidMatch = ua.match(/Android\s+(\d+(?:\.\d+){0,2})/i);
  if (androidMatch) {
    return {osName: 'Android', osVersion: androidMatch[1]};
  }
  const winMatch = ua.match(/Windows NT\s+(\d+(?:\.\d+)?)/i);
  if (winMatch) {
    return {osName: 'Windows', osVersion: winMatch[1]};
  }
  const macMatch = ua.match(/Mac OS X\s+(\d+(?:[._]\d+){0,2})/i);
  if (macMatch) {
    return {osName: 'macOS', osVersion: macMatch[1].replace(/_/g, '.')};
  }
  if (/CrOS/i.test(ua)) {
    return {osName: 'ChromeOS', osVersion: null};
  }
  if (/Linux/i.test(ua)) {
    return {osName: 'Linux', osVersion: null};
  }
  return {osName: null, osVersion: null};
}

function pickBrandBrowser(
  list: NavigatorUABrandVersion[] | undefined
): {browserName: string | null; browserVersion: string | null} {
  if (!Array.isArray(list)) {
    return {browserName: null, browserVersion: null};
  }
  const meaningful = list.filter(
    (entry) =>
      entry &&
      typeof entry.brand === 'string' &&
      !/not.?a.?brand/i.test(entry.brand) &&
      typeof entry.version === 'string'
  );
  const preferred =
    meaningful.find((e) => /Edge|Opera|OPR|Samsung|Brave|Firefox|Chrome/i.test(e.brand)) ||
    meaningful.find((e) => /Chromium/i.test(e.brand));
  if (!preferred) {
    return {browserName: null, browserVersion: null};
  }
  return {
    browserName: cleanValue(preferred.brand.replace(/^Google\s+/i, ''), 40),
    browserVersion: cleanValue(preferred.version, 40),
  };
}

function parseBrowserFromUA(ua: string): {browserName: string | null; browserVersion: string | null} {
  const patterns: Array<[string, RegExp]> = [
    ['Edge', /Edg[eA]?\/(\d+(?:\.\d+){0,3})/i],
    ['Opera', /(?:OPR|Opera)\/(\d+(?:\.\d+){0,3})/i],
    ['Samsung Internet', /SamsungBrowser\/(\d+(?:\.\d+){0,3})/i],
    ['Firefox', /(?:Firefox|FxiOS)\/(\d+(?:\.\d+){0,3})/i],
    ['Chrome', /(?:Chrome|CriOS)\/(\d+(?:\.\d+){0,3})/i],
    ['Safari', /Version\/(\d+(?:\.\d+){0,3}).*Safari\//i],
  ];
  for (const [name, regex] of patterns) {
    const match = ua.match(regex);
    if (match) {
      return {browserName: name, browserVersion: match[1]};
    }
  }
  return {browserName: null, browserVersion: null};
}

export function sanitizeDeviceMetadataInput(raw: unknown): VisitorDeviceMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const deviceType =
    typeof rec.deviceType === 'string' && VALID_DEVICE_TYPES.has(rec.deviceType as VisitorDeviceType)
      ? (rec.deviceType as VisitorDeviceType)
      : 'unknown';

  const result: VisitorDeviceMetadata = {
    deviceType,
    vendor: cleanValue(rec.vendor, 64),
    model: cleanValue(rec.model, 64),
    osName: cleanValue(rec.osName, 40),
    osVersion: cleanValue(rec.osVersion, 40),
    browserName: cleanValue(rec.browserName, 40),
    browserVersion: cleanValue(rec.browserVersion, 40),
  };

  const hasAnyField =
    result.deviceType !== 'unknown' ||
    result.vendor !== null ||
    result.model !== null ||
    result.osName !== null ||
    result.osVersion !== null ||
    result.browserName !== null ||
    result.browserVersion !== null;

  return hasAnyField ? result : null;
}

/**
 * Collects strictly browser-permitted, non-intrusive technical metadata.
 * Never attempts to read IMEI, Serial Number, raw IP, Canvas, or Audio fingerprints.
 */
export async function collectVisitorDeviceMetadata(
  navOverride?: Partial<NavigatorWithUAData> | null
): Promise<VisitorDeviceMetadata | null> {
  try {
    const nav: Partial<NavigatorWithUAData> | undefined =
      navOverride !== undefined
        ? navOverride ?? undefined
        : typeof navigator !== 'undefined'
          ? (navigator as NavigatorWithUAData)
          : undefined;

    if (!nav) {
      return null;
    }

    const ua = typeof nav.userAgent === 'string' ? nav.userAgent.slice(0, 512) : '';
    const uaData = nav.userAgentData;

    let highEntropy: NavigatorUADataValues | null = null;
    if (uaData && typeof uaData.getHighEntropyValues === 'function') {
      try {
        highEntropy = await uaData.getHighEntropyValues([
          'model',
          'platform',
          'platformVersion',
          'fullVersionList',
        ]);
      } catch {
        highEntropy = null;
      }
    }

    const fallbackDevice = parseVendorAndModelFromUA(ua);
    const fallbackOs = parseOsFromUA(ua);
    const fallbackBrowser = parseBrowserFromUA(ua);
    const brandBrowser = pickBrandBrowser(highEntropy?.fullVersionList ?? uaData?.brands);

    const modelFromHints = cleanValue(highEntropy?.model, 64);
    const osNameFromHints = cleanValue(highEntropy?.platform ?? uaData?.platform, 40);
    const osVersionFromHints = cleanValue(highEntropy?.platformVersion, 40);

    return sanitizeDeviceMetadataInput({
      deviceType: detectDeviceType(ua, highEntropy?.mobile ?? uaData?.mobile),
      vendor: fallbackDevice.vendor,
      model: modelFromHints ?? fallbackDevice.model,
      osName: osNameFromHints ?? fallbackOs.osName,
      osVersion: osVersionFromHints ?? fallbackOs.osVersion,
      browserName: brandBrowser.browserName ?? fallbackBrowser.browserName,
      browserVersion: brandBrowser.browserVersion ?? fallbackBrowser.browserVersion,
    });
  } catch {
    return null;
  }
}
