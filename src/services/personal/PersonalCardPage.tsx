import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Link2,
  Mail,
  MapPin,
  MessageCircle,
  Navigation,
  Phone,
  UserPlus,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {QrezaBrandMark} from '../../components/QrezaBrandMark';
import type {
  PersonalCardPageStatus,
  PersonalCardPublicProfile,
} from '../../types/personalCard';
import {resolvePersonalCardByToken} from './personalCardApi';
import {
  buildPersonalCardVCard,
  canExportPersonalVCard,
  hasAnyVisiblePersonalContent,
} from './personalCardPrivacy';
import {PersonalWorkingHoursSection} from './PersonalWorkingHoursSection';

type CardLang = 'ar' | 'en';

interface PersonalCardPageProps {
  token: string;
  initialProfile?: PersonalCardPublicProfile | null;
  initialStatus?: Exclude<PersonalCardPageStatus, 'loading'>;
  onNavigateHome?: () => void;
}

const UI_TEXT = {
  ar: {
    subtitle: 'EXECUTIVE DIGITAL CARD',
    langToggle: 'EN',
    langToggleAria: 'تغيير اللغة إلى الإنجليزية',
    loading: 'جاري التحقق من بيانات الكارت الشخصي...',
    saveContact: 'حفظ جهة الاتصال',
    phonesHeading: 'أرقام الهاتف والتواصل المباشر',
    whatsappButton: 'تواصل عبر واتساب',
    whatsappAria: 'فتح محادثة واتساب',
    callLabel: 'اتصال',
    copyPhoneLabel: 'نسخ الرقم',
    locationHeading: 'موقع العمل والمكتب',
    openMap: 'الانتقال عبر خرائط جوجل',
    copyAddressLabel: 'نسخ العنوان',
    socialHeading: 'روابط التواصل والمنصات',
    additionalLinksHeading: 'روابط إضافية',
    emailPlatform: 'البريد الإلكتروني',
    websitePlatform: 'الموقع الإلكتروني',
    phoneCopiedToast: 'تم نسخ رقم الهاتف إلى الحافظة',
    addressCopiedToast: 'تم نسخ عنوان المكتب إلى الحافظة',
    vcardToast: 'تم تحميل ملف جهة الاتصال (vCard)',
    retry: 'إعادة المحاولة',
    home: 'العودة للرئيسية',
    footerTagline: 'Smart Executive Identity',
    avatarAlt: 'صورة شخصية',
    messages: {
      invalid_or_not_found: {
        title: 'البطاقة غير متاحة',
        body: 'تعذر العثور على هذه البطاقة أو أنها غير صالحة حاليًا.',
      },
      inactive_or_suspended: {
        title: 'البطاقة غير مفعّلة',
        body: 'هذه البطاقة غير نشطة حاليًا أو تم إيقاف عرضها مؤقتًا من قبل صاحبها.',
      },
      unsupported_service: {
        title: 'الخدمة غير متاحة حاليًا',
        body: 'هذه البطاقة غير مرتبطة بخدمة الكارت الشخصي النشطة حاليًا.',
      },
      no_public_data: {
        title: 'لا توجد بيانات عامة للعرض',
        body: 'لم يقم صاحب البطاقة بتفعيل أي بيانات عامة للعرض على هذه البطاقة حاليًا.',
      },
      timeout: {
        title: 'انتهت مهلة الاتصال',
        body: 'استغرق تحميل بيانات البطاقة وقتًا أطول من المعتاد. يُرجى المحاولة مرة أخرى.',
      },
      backend_unavailable: {
        title: 'خدمة الكارت الشخصي غير متاحة حاليًا',
        body: 'لا يتوفر حاليًا مصدر عام آمن لقراءة بيانات الكارت الشخصي. لن يتم عرض أي بيانات غير مصرح بها.',
      },
      server_unavailable: {
        title: 'تعذر تحميل البطاقة مؤقتًا',
        body: 'حدث تعذر مؤقت أثناء الاتصال بالخدمة. يُرجى المحاولة مرة أخرى لاحقًا.',
      },
    },
  },
  en: {
    subtitle: 'EXECUTIVE DIGITAL CARD',
    langToggle: 'عربي',
    langToggleAria: 'Switch language to Arabic',
    loading: 'Verifying digital card details...',
    saveContact: 'Save Contact',
    phonesHeading: 'Phone Numbers & Direct Contact',
    whatsappButton: 'Chat on WhatsApp',
    whatsappAria: 'Open WhatsApp chat',
    callLabel: 'Call',
    copyPhoneLabel: 'Copy number',
    locationHeading: 'Office Location',
    openMap: 'Open in Google Maps',
    copyAddressLabel: 'Copy address',
    socialHeading: 'Social & Professional Links',
    additionalLinksHeading: 'Additional Links',
    emailPlatform: 'Email',
    websitePlatform: 'Website',
    phoneCopiedToast: 'Phone number copied to clipboard',
    addressCopiedToast: 'Office address copied to clipboard',
    vcardToast: 'Contact card (vCard) downloaded',
    retry: 'Try Again',
    home: 'Back to Home',
    footerTagline: 'Smart Executive Identity',
    avatarAlt: 'Profile photo',
    messages: {
      invalid_or_not_found: {
        title: 'Card Unavailable',
        body: 'We could not find this card or it is currently invalid.',
      },
      inactive_or_suspended: {
        title: 'Card Inactive',
        body: 'This card is currently inactive or temporarily paused by its owner.',
      },
      unsupported_service: {
        title: 'Service Unavailable',
        body: 'This card is not linked to an active personal card service.',
      },
      no_public_data: {
        title: 'No Public Details Available',
        body: 'The card owner has not enabled any public fields to display right now.',
      },
      timeout: {
        title: 'Connection Timed Out',
        body: 'Loading the card took longer than expected. Please try again.',
      },
      backend_unavailable: {
        title: 'Personal Card Service Unavailable',
        body: 'No secure public data source is currently available for this card.',
      },
      server_unavailable: {
        title: 'Temporarily Unable to Load Card',
        body: 'A temporary connection issue occurred. Please try again later.',
      },
    },
  },
} as const;

function LinkedInIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z" />
      <rect x="2" y="9" width="4" height="12" />
      <circle cx="4" cy="4" r="2" />
    </svg>
  );
}

function InstagramIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
    </svg>
  );
}

function XIcon() {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 4l11.733 16h4.267l-11.733 -16z" />
      <path d="M4 20l6.768 -6.768m2.46 -2.46l6.772 -6.772" />
    </svg>
  );
}

export function PersonalCardPage({
  token,
  initialProfile = null,
  initialStatus,
  onNavigateHome,
}: PersonalCardPageProps) {
  const [lang, setLang] = useState<CardLang>('ar');
  const [status, setStatus] = useState<PersonalCardPageStatus>(
    initialStatus ?? (initialProfile ? 'valid' : 'loading')
  );
  const [profile, setProfile] = useState<PersonalCardPublicProfile | null>(
    initialProfile
  );
  const [photoFailed, setPhotoFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastVisible, setToastVisible] = useState(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dict = UI_TEXT[lang];
  const isRtl = lang === 'ar';

  // Sync document lang/dir while PersonalCardPage is mounted; restore Arabic RTL on unmount.
  useEffect(() => {
    const prevLang = document.documentElement.lang;
    const prevDir = document.documentElement.dir;
    document.documentElement.lang = lang;
    document.documentElement.dir = isRtl ? 'rtl' : 'ltr';
    return () => {
      document.documentElement.lang = prevLang || 'ar';
      document.documentElement.dir = prevDir || 'rtl';
    };
  }, [lang, isRtl]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (initialStatus !== undefined || initialProfile !== null) {
      setStatus(initialStatus ?? 'valid');
      setProfile(initialProfile);
      setPhotoFailed(false);
      return;
    }

    const controller = new AbortController();
    setStatus('loading');
    setProfile(null);
    setPhotoFailed(false);

    resolvePersonalCardByToken(token, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) {
          return;
        }
        if (res.status === 'valid' && res.profile) {
          if (hasAnyVisiblePersonalContent(res.profile)) {
            setProfile(res.profile);
            setStatus('valid');
          } else {
            setProfile(null);
            setStatus('no_public_data');
          }
        } else {
          setProfile(null);
          setStatus(res.status === 'valid' ? 'no_public_data' : res.status);
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setProfile(null);
        setStatus('server_unavailable');
      });

    return () => {
      controller.abort();
    };
  }, [token, initialProfile, initialStatus, retryNonce]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setToastVisible(true);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToastVisible(false);
    }, 3000);
  };

  const handleCopy = async (text: string, successToast: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showToast(successToast);
        return;
      }
    } catch {
      // Fallback below
    }

    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.className = 'fixed opacity-0 pointer-events-none';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
      showToast(successToast);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  };

  const handleDownloadVCard = () => {
    if (!profile) {
      return;
    }
    const vcardContent = buildPersonalCardVCard(profile);
    if (!vcardContent) {
      return;
    }
    const blob = new Blob([vcardContent], {type: 'text/vcard;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const safeFileName = (profile.fullName || 'QREZA-Contact')
      .replace(/[\\/:*?"<>|]/g, '')
      .trim()
      .slice(0, 60);
    link.download = `${safeFileName || 'QREZA-Contact'}_QREZA.vcf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast(dict.vcardToast);
  };

  const headerNode = (
    <header className="qreza-header !pt-5 !pb-4">
      <button
        type="button"
        onClick={() => setLang((current) => (current === 'ar' ? 'en' : 'ar'))}
        aria-label={dict.langToggleAria}
        className="qreza-personal-lang-btn"
      >
        {dict.langToggle}
      </button>
      <a
        href="/"
        aria-label="QREZA"
        className="inline-flex min-h-[40px] items-center rounded-lg px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62]"
      >
        <QrezaBrandMark />
      </a>
      <div className="qreza-brand-subtitle font-en">{dict.subtitle}</div>
    </header>
  );

  const footerNode = (
    <footer className="mt-7 border-t border-[rgba(255,255,255,0.06)] pt-[18px] text-center">
      <div className="font-brand text-[1rem] font-bold text-[#D4AF62]">
        QREZA
      </div>
      <div className="font-en mt-1 text-[0.68rem] tracking-[0.16em] text-[#9A968F] uppercase">
        {dict.footerTagline}
      </div>
    </footer>
  );

  if (status === 'loading') {
    return (
      <div dir={isRtl ? 'rtl' : 'ltr'} className="flex flex-1 flex-col">
        {headerNode}
        <div className="flex-1 py-16 text-center" role="status" aria-live="polite">
          <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-2 border-[rgba(212,175,98,0.22)] border-t-[#D4AF62]" />
          <p className="text-[0.92rem] text-[#9A968F]">{dict.loading}</p>
        </div>
        {footerNode}
      </div>
    );
  }

  if (status !== 'valid' || !profile || !hasAnyVisiblePersonalContent(profile)) {
    const effectiveStatus: Exclude<PersonalCardPageStatus, 'loading' | 'valid'> =
      status === 'valid' ? 'no_public_data' : status;
    const info = dict.messages[effectiveStatus];
    const retryable =
      effectiveStatus === 'timeout' || effectiveStatus === 'server_unavailable';

    return (
      <div dir={isRtl ? 'rtl' : 'ltr'} className="flex flex-1 flex-col">
        {headerNode}
        <div className="flex-1">
          <section
            className="qreza-personal-hero mt-6 px-6 py-8 text-center"
            role="alert"
          >
            <div className="mx-auto mb-4 flex h-[54px] w-[54px] items-center justify-center rounded-full border border-[rgba(212,175,98,0.35)] bg-[rgba(212,175,98,0.1)] text-[#D4AF62]">
              <AlertCircle className="h-6 w-6" aria-hidden="true" />
            </div>
            <h1 className="text-[1.18rem] font-extrabold text-[#F2F0EB]">
              {info.title}
            </h1>
            <p className="mx-auto mt-2 max-w-[340px] text-[0.88rem] leading-relaxed text-[#9A968F]">
              {info.body}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              {retryable &&
                initialStatus === undefined &&
                initialProfile === null && (
                  <button
                    type="button"
                    onClick={() => setRetryNonce((n) => n + 1)}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-[rgba(212,175,98,0.55)] bg-[rgba(212,175,98,0.12)] px-6 py-2.5 text-[0.88rem] font-bold text-[#E8CD8C] transition-colors hover:bg-[rgba(212,175,98,0.2)]"
                  >
                    {dict.retry}
                  </button>
                )}
              {onNavigateHome && (
                <button
                  type="button"
                  onClick={onNavigateHome}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-[rgba(212,175,98,0.55)] bg-transparent px-6 py-2.5 text-[0.88rem] font-bold text-[#E8CD8C] transition-colors hover:bg-[rgba(212,175,98,0.14)]"
                >
                  {dict.home}
                </button>
              )}
            </div>
          </section>
        </div>
        {footerNode}
      </div>
    );
  }

  const canExportVCard = canExportPersonalVCard(profile);
  const showAvatar = Boolean(profile.profilePhotoUrl && !photoFailed);
  const hasHero = Boolean(
    showAvatar ||
      profile.honorific ||
      profile.fullName ||
      profile.jobTitle ||
      profile.bio ||
      canExportVCard
  );
  const hasDirectContact = Boolean(
    profile.phoneNumbers.length > 0 || profile.whatsappUrl
  );
  const hasLocation = Boolean(
    profile.officeName || profile.workAddress || profile.googleMapsUrl
  );

  const socialItems = [
    profile.linkedinUrl
      ? {
          key: 'linkedin',
          label: 'LinkedIn',
          href: profile.linkedinUrl,
          icon: <LinkedInIcon />,
          external: true,
        }
      : null,
    profile.instagramUrl
      ? {
          key: 'instagram',
          label: 'Instagram',
          href: profile.instagramUrl,
          icon: <InstagramIcon />,
          external: true,
        }
      : null,
    profile.xUrl
      ? {
          key: 'x',
          label: 'X (Twitter)',
          href: profile.xUrl,
          icon: <XIcon />,
          external: true,
        }
      : null,
    profile.email
      ? {
          key: 'email',
          label: dict.emailPlatform,
          href: `mailto:${profile.email}`,
          icon: <Mail className="h-[18px] w-[18px]" aria-hidden="true" />,
          external: false,
        }
      : null,
    profile.websiteUrl
      ? {
          key: 'website',
          label: dict.websitePlatform,
          href: profile.websiteUrl,
          icon: <Globe className="h-[18px] w-[18px]" aria-hidden="true" />,
          external: true,
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="flex flex-1 flex-col">
      {headerNode}

      <div className="flex-1">
        {/* 2. PROFILE HERO CARD */}
        {hasHero && (
          <section
            className="qreza-personal-hero"
            aria-label={isRtl ? 'البطاقة التعريفية' : 'Executive Profile'}
          >
            {showAvatar && (
              <div className="qreza-personal-avatar-ring">
                <div className="qreza-personal-avatar-inner">
                  <img
                    src={profile.profilePhotoUrl!}
                    alt={profile.fullName ?? dict.avatarAlt}
                    className="block h-full w-full object-cover"
                    referrerPolicy="no-referrer"
                    onError={() => setPhotoFailed(true)}
                  />
                </div>
              </div>
            )}

            {profile.honorific && (
              <span
                dir="auto"
                className="qreza-personal-honorific mb-2 inline-block rounded-full border border-[rgba(212,175,98,0.24)] bg-[rgba(212,175,98,0.14)] px-3.5 py-[3px] text-[0.78rem] font-bold text-[#E8CD8C]"
              >
                {profile.honorific}
              </span>
            )}

            {profile.fullName && (
              <h1
                dir="auto"
                className="qreza-personal-name mb-1 text-[1.55rem] leading-[1.25] font-extrabold text-[#F2F0EB]"
              >
                {profile.fullName}
              </h1>
            )}

            {profile.jobTitle && (
              <div
                dir="auto"
                className="qreza-personal-role mb-3 text-[0.96rem] font-bold text-[#D4AF62]"
              >
                {profile.jobTitle}
              </div>
            )}

            {profile.bio && (
              <p
                dir="auto"
                className="qreza-personal-bio mx-auto mb-[18px] max-w-[410px] whitespace-pre-line text-[0.86rem] leading-[1.65] text-[#9A968F]"
              >
                {profile.bio}
              </p>
            )}

            {canExportVCard && (
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={handleDownloadVCard}
                  className="qreza-gold-btn qreza-personal-cta min-h-[48px] text-[0.94rem] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E8CD8C]"
                >
                  <UserPlus
                    className="h-[18px] w-[18px]"
                    strokeWidth={2.3}
                    aria-hidden="true"
                  />
                  <span>{dict.saveContact}</span>
                </button>
              </div>
            )}
          </section>
        )}

        {/* 3. DIRECT CONTACT SECTION (Phone Numbers & Independent WhatsApp Button) */}
        {hasDirectContact && (
          <section
            className="qreza-personal-section"
            aria-labelledby="qreza-personal-phones-heading"
          >
            <div className="mb-3.5 flex items-center justify-between">
              <h2
                id="qreza-personal-phones-heading"
                className="qreza-personal-section-title inline-flex items-center gap-2.5 text-[1rem] font-extrabold text-[#F2F0EB]"
              >
                <Phone
                  className="h-[19px] w-[19px] shrink-0 text-[#D4AF62]"
                  strokeWidth={2.1}
                  aria-hidden="true"
                />
                <span>{dict.phonesHeading}</span>
              </h2>
            </div>

            <div className="flex flex-col gap-2.5">
              {profile.phoneNumbers.map((entry, idx) => (
                <div
                  key={`phone-${idx}`}
                  className="flex items-center justify-between gap-2.5 rounded-[14px] border border-[rgba(255,255,255,0.06)] bg-[#141414] px-[13px] py-[11px] transition-colors hover:border-[rgba(212,175,98,0.24)]"
                >
                  <div className="flex min-w-0 flex-1 flex-col">
                    {entry.label && (
                      <span
                        dir="auto"
                        className="qreza-personal-phone-label text-[0.74rem] font-semibold text-[#9A968F]"
                      >
                        {entry.label}
                      </span>
                    )}
                    <a
                      href={entry.telHref}
                      dir="ltr"
                      className="qreza-personal-phone-num truncate text-start text-[0.98rem] font-extrabold tracking-[0.03em] text-[#F2F0EB] hover:text-[#E8CD8C]"
                    >
                      {entry.number}
                    </a>
                  </div>

                  <div className="inline-flex shrink-0 items-center gap-[7px]">
                    <a
                      href={entry.telHref}
                      title={dict.callLabel}
                      aria-label={`${dict.callLabel} ${entry.number}`}
                      className="qreza-personal-icon-btn"
                    >
                      <Phone
                        className="h-[17px] w-[17px]"
                        strokeWidth={2.2}
                        aria-hidden="true"
                      />
                    </a>
                    <button
                      type="button"
                      onClick={() => handleCopy(entry.number, dict.phoneCopiedToast)}
                      title={dict.copyPhoneLabel}
                      aria-label={`${dict.copyPhoneLabel} ${entry.number}`}
                      className="qreza-personal-icon-btn"
                    >
                      <Copy
                        className="h-[16px] w-[16px]"
                        strokeWidth={2.1}
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                </div>
              ))}

              {profile.whatsappUrl && (
                <a
                  href={profile.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={dict.whatsappAria}
                  className="qreza-personal-whatsapp-btn"
                >
                  <MessageCircle
                    className="h-[18px] w-[18px] shrink-0"
                    strokeWidth={2.2}
                    aria-hidden="true"
                  />
                  <span>{dict.whatsappButton}</span>
                </a>
              )}
            </div>
          </section>
        )}

        {/* 4. WORKING HOURS SECTION */}
        <PersonalWorkingHoursSection hours={profile.workingHours} lang={lang} />

        {/* 5. OFFICE LOCATION SECTION */}
        {hasLocation && (
          <section
            className="qreza-personal-section"
            aria-labelledby="qreza-personal-location-heading"
          >
            <div className="mb-3.5 flex items-center justify-between">
              <h2
                id="qreza-personal-location-heading"
                className="qreza-personal-section-title inline-flex items-center gap-2.5 text-[1rem] font-extrabold text-[#F2F0EB]"
              >
                <MapPin
                  className="h-[19px] w-[19px] shrink-0 text-[#D4AF62]"
                  strokeWidth={2.1}
                  aria-hidden="true"
                />
                <span>{dict.locationHeading}</span>
              </h2>
            </div>

            <div className="qreza-personal-location-box">
              <div className="relative z-10 flex items-start gap-[11px]">
                <div
                  className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] border border-[rgba(212,175,98,0.24)] bg-[rgba(212,175,98,0.14)] text-[#D4AF62]"
                  aria-hidden="true"
                >
                  <MapPin className="h-[18px] w-[18px]" strokeWidth={2.2} />
                </div>
                <div className="min-w-0 flex-1">
                  {profile.officeName && (
                    <div
                      dir="auto"
                      className="qreza-personal-location-title mb-0.5 text-[0.92rem] font-extrabold text-[#F2F0EB]"
                    >
                      {profile.officeName}
                    </div>
                  )}
                  {profile.workAddress && (
                    <div
                      dir="auto"
                      className="qreza-personal-location-address whitespace-pre-line text-[0.82rem] leading-[1.55] text-[#9A968F]"
                    >
                      {profile.workAddress}
                    </div>
                  )}
                </div>
              </div>

              {(profile.googleMapsUrl || profile.workAddress) && (
                <div
                  className={
                    profile.googleMapsUrl && profile.workAddress
                      ? 'relative z-10 grid grid-cols-[1fr_auto] gap-2'
                      : 'relative z-10 flex flex-wrap gap-2'
                  }
                >
                  {profile.googleMapsUrl && (
                    <a
                      href={profile.googleMapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="qreza-personal-map-btn"
                    >
                      <Navigation
                        className="h-4 w-4"
                        strokeWidth={2.2}
                        aria-hidden="true"
                      />
                      <span>{dict.openMap}</span>
                    </a>
                  )}
                  {profile.workAddress && (
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy(profile.workAddress!, dict.addressCopiedToast)
                      }
                      title={dict.copyAddressLabel}
                      aria-label={dict.copyAddressLabel}
                      className="qreza-personal-icon-btn"
                    >
                      <Copy
                        className="h-4 w-4"
                        strokeWidth={2.1}
                        aria-hidden="true"
                      />
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        {/* 6. SOCIAL & PROFESSIONAL LINKS SECTION */}
        {socialItems.length > 0 && (
          <section
            className="qreza-personal-section"
            aria-labelledby="qreza-personal-social-heading"
          >
            <div className="mb-3.5 flex items-center justify-between">
              <h2
                id="qreza-personal-social-heading"
                className="qreza-personal-section-title inline-flex items-center gap-2.5 text-[1rem] font-extrabold text-[#F2F0EB]"
              >
                <Link2
                  className="h-[19px] w-[19px] shrink-0 text-[#D4AF62]"
                  strokeWidth={2.1}
                  aria-hidden="true"
                />
                <span>{dict.socialHeading}</span>
              </h2>
            </div>

            <div className="flex flex-wrap justify-center gap-3">
              {socialItems.map((item) => (
                <a
                  key={item.key}
                  href={item.href}
                  target={item.external ? '_blank' : undefined}
                  rel={item.external ? 'noopener noreferrer' : undefined}
                  title={item.label}
                  aria-label={item.label}
                  className="qreza-personal-social-tile"
                >
                  {item.icon}
                </a>
              ))}
            </div>
          </section>
        )}

        {/* Additional Links */}
        {profile.additionalLinks.length > 0 && (
          <section
            className="qreza-personal-section"
            aria-labelledby="qreza-personal-extra-links-heading"
          >
            <div className="mb-3.5 flex items-center justify-between">
              <h2
                id="qreza-personal-extra-links-heading"
                className="qreza-personal-section-title inline-flex items-center gap-2.5 text-[1rem] font-extrabold text-[#F2F0EB]"
              >
                <Link2
                  className="h-[19px] w-[19px] shrink-0 text-[#D4AF62]"
                  strokeWidth={2.1}
                  aria-hidden="true"
                />
                <span>{dict.additionalLinksHeading}</span>
              </h2>
            </div>

            <div className="flex flex-col gap-2.5">
              {profile.additionalLinks.map((link, idx) => (
                <a
                  key={`link-${idx}`}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-[48px] items-center justify-between gap-3 rounded-[14px] border border-[rgba(255,255,255,0.06)] bg-[#141414] px-4 py-3 text-[0.9rem] font-bold text-[#F2F0EB] transition-colors hover:border-[rgba(212,175,98,0.24)] hover:text-[#E8CD8C]"
                >
                  <span dir="auto" className="truncate">
                    {link.label}
                  </span>
                  <ExternalLink
                    className="h-4 w-4 shrink-0 text-[#D4AF62]"
                    aria-hidden="true"
                  />
                </a>
              ))}
            </div>
          </section>
        )}
      </div>

      {footerNode}

      {/* Feedback Toast */}
      <div
        className={`qreza-personal-toast${toastVisible ? ' is-visible' : ''}`}
        role="status"
        aria-live="polite"
      >
        <Check
          className="h-4 w-4 shrink-0 text-[#D4AF62]"
          strokeWidth={2.5}
          aria-hidden="true"
        />
        <span>{toastMessage ?? ''}</span>
      </div>
    </div>
  );
}
