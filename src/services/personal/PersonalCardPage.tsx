import {
  AlertCircle,
  Briefcase,
  Building2,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Link2,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Shield,
  UserRound,
} from 'lucide-react';
import {useEffect, useState} from 'react';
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

interface PersonalCardPageProps {
  token: string;
  initialProfile?: PersonalCardPublicProfile | null;
  initialStatus?: Exclude<PersonalCardPageStatus, 'loading'>;
  onNavigateHome?: () => void;
}

export function PersonalCardPage({
  token,
  initialProfile = null,
  initialStatus,
  onNavigateHome,
}: PersonalCardPageProps) {
  const [status, setStatus] = useState<PersonalCardPageStatus>(
    initialStatus ?? (initialProfile ? 'valid' : 'loading')
  );
  const [profile, setProfile] = useState<PersonalCardPublicProfile | null>(
    initialProfile
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [photoFailed, setPhotoFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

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

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1800);
    } catch {
      // Clipboard API unavailable in restricted contexts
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
    const safeFileName = (profile.fullName || 'qreza-contact')
      .replace(/[\\/:*?"<>|]/g, '')
      .trim()
      .slice(0, 60);
    link.download = `${safeFileName || 'qreza-contact'}.vcf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  if (status === 'loading') {
    return (
      <div className="py-12 text-center" role="status" aria-live="polite">
        <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-2 border-[rgba(212,175,98,0.22)] border-t-[#D4AF62]" />
        <p className="text-[0.92rem] text-[#9A968F]">
          جاري التحقق من بيانات الكارت الشخصي...
        </p>
      </div>
    );
  }

  if (status !== 'valid' || !profile || !hasAnyVisiblePersonalContent(profile)) {
    const messageMap: Record<
      Exclude<PersonalCardPageStatus, 'loading' | 'valid'>,
      {title: string; body: string; retryable?: boolean}
    > = {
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
        retryable: true,
      },
      backend_unavailable: {
        title: 'خدمة الكارت الشخصي غير متاحة حاليًا',
        body: 'لا يتوفر حاليًا مصدر عام آمن لقراءة بيانات الكارت الشخصي. لن يتم عرض أي بيانات غير مصرح بها.',
      },
      server_unavailable: {
        title: 'تعذر تحميل البطاقة مؤقتًا',
        body: 'حدث تعذر مؤقت أثناء الاتصال بالخدمة. يُرجى المحاولة مرة أخرى لاحقًا.',
        retryable: true,
      },
    };
    const effectiveStatus: Exclude<PersonalCardPageStatus, 'loading' | 'valid'> =
      status === 'valid' ? 'no_public_data' : status;
    const info = messageMap[effectiveStatus];

    return (
      <section
        className="my-6 rounded-[20px] border border-[rgba(212,175,98,0.28)] bg-[#1D1D1D] px-6 py-8 text-center shadow-[0_12px_32px_-8px_rgba(0,0,0,0.65)]"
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
          {info.retryable && initialStatus === undefined && initialProfile === null && (
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-[rgba(212,175,98,0.55)] bg-[rgba(212,175,98,0.12)] px-6 py-2.5 text-[0.88rem] font-bold text-[#E8CD8C] transition-colors hover:bg-[rgba(212,175,98,0.2)]"
            >
              إعادة المحاولة
            </button>
          )}
          {onNavigateHome && (
            <button
              type="button"
              onClick={onNavigateHome}
              className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-[rgba(212,175,98,0.55)] bg-transparent px-6 py-2.5 text-[0.88rem] font-bold text-[#E8CD8C] transition-colors hover:bg-[rgba(212,175,98,0.14)]"
            >
              العودة للرئيسية
            </button>
          )}
        </div>
      </section>
    );
  }

  const hasContent = hasAnyVisiblePersonalContent(profile);
  const canExportVCard = canExportPersonalVCard(profile);
  const hasSocialOrContact = Boolean(
    profile.whatsappUrl ||
      profile.linkedinUrl ||
      profile.instagramUrl ||
      profile.xUrl ||
      profile.email ||
      profile.websiteUrl
  );
  const hasLocation = Boolean(
    profile.officeName || profile.workAddress || profile.googleMapsUrl
  );

  const socialItems = [
    profile.whatsappUrl
      ? {key: 'whatsapp', label: 'WhatsApp', href: profile.whatsappUrl, icon: MessageCircle}
      : null,
    profile.linkedinUrl
      ? {key: 'linkedin', label: 'LinkedIn', href: profile.linkedinUrl, icon: Briefcase}
      : null,
    profile.instagramUrl
      ? {key: 'instagram', label: 'Instagram', href: profile.instagramUrl, icon: Link2}
      : null,
    profile.xUrl
      ? {key: 'x', label: 'X', href: profile.xUrl, icon: ExternalLink}
      : null,
    profile.email
      ? {key: 'email', label: 'البريد الإلكتروني', href: `mailto:${profile.email}`, icon: Mail, external: false}
      : null,
    profile.websiteUrl
      ? {key: 'website', label: 'الموقع الإلكتروني', href: profile.websiteUrl, icon: Globe}
      : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  return (
    <div className="py-5">
      {/* Executive Hero Identity */}
      <section className="mb-5 text-center">
        <p className="font-en mb-4 text-[0.68rem] font-semibold tracking-[0.26em] text-[#D4AF62] uppercase">
          EXECUTIVE DIGITAL CARD
        </p>

        {profile.profilePhotoUrl && !photoFailed && (
          <div className="mx-auto mb-4 h-28 w-28 overflow-hidden rounded-full border-2 border-[rgba(212,175,98,0.55)] bg-[#141414] shadow-[0_12px_32px_-8px_rgba(0,0,0,0.75)]">
            <img
              src={profile.profilePhotoUrl}
              alt={profile.fullName ?? 'صورة صاحب البطاقة'}
              className="h-full w-full object-cover"
              referrerPolicy="no-referrer"
              onError={() => setPhotoFailed(true)}
            />
          </div>
        )}

        {(profile.honorific || profile.fullName) && (
          <h1
            dir="auto"
            className="text-[1.45rem] font-extrabold leading-snug text-[#F2F0EB]"
          >
            {profile.honorific && (
              <span className="ml-1.5 text-[1.05rem] font-semibold text-[#D4AF62]">
                {profile.honorific}
              </span>
            )}
            {profile.fullName}
          </h1>
        )}

        {profile.jobTitle && (
          <p
            dir="auto"
            className="mt-1.5 text-[0.94rem] font-medium text-[#E8CD8C]"
          >
            {profile.jobTitle}
          </p>
        )}

        {profile.bio && (
          <p
            dir="auto"
            className="mx-auto mt-3 max-w-[390px] whitespace-pre-line text-[0.88rem] leading-[1.7] text-[#9A968F]"
          >
            {profile.bio}
          </p>
        )}

        {canExportVCard && (
          <div className="mt-5">
            <button
              type="button"
              onClick={handleDownloadVCard}
              className="qreza-gold-btn text-[0.95rem] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E8CD8C]"
            >
              <Download className="h-[18px] w-[18px]" aria-hidden="true" />
              <span>حفظ جهة الاتصال (vCard)</span>
            </button>
          </div>
        )}
      </section>

      {!hasContent && (
        <section className="qreza-vehicle-card text-center">
          <UserRound
            className="mx-auto mb-2.5 h-6 w-6 text-[#D4AF62]/80"
            aria-hidden="true"
          />
          <p className="text-[0.86rem] leading-relaxed text-[#9A968F]">
            لا توجد بيانات عامة مفعّلة للعرض على هذه البطاقة حاليًا.
          </p>
        </section>
      )}

      {/* Multiple Phone Numbers */}
      {profile.phoneNumbers.length > 0 && (
        <section className="qreza-vehicle-card" aria-label="أرقام التواصل">
          <div className="mb-3 flex items-center gap-2 border-b border-[rgba(255,255,255,0.06)] pb-2.5">
            <Phone className="h-4 w-4 text-[#D4AF62]" aria-hidden="true" />
            <h2 className="text-[0.86rem] font-bold text-[#E8CD8C]">أرقام التواصل</h2>
          </div>
          <div className="space-y-2.5">
            {profile.phoneNumbers.map((entry, idx) => {
              const key = `phone-${idx}`;
              const isCopied = copiedKey === key;
              return (
                <div
                  key={key}
                  className="flex items-center justify-between gap-2 rounded-[14px] border border-[rgba(255,255,255,0.06)] bg-[#141414] px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    {entry.label && (
                      <p dir="auto" className="text-[0.74rem] text-[#9A968F]">
                        {entry.label}
                      </p>
                    )}
                    <a
                      href={entry.telHref}
                      dir="ltr"
                      className="block truncate font-mono text-[0.9rem] font-bold tabular-nums text-[#F2F0EB] hover:text-[#E8CD8C]"
                    >
                      {entry.number}
                    </a>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <a
                      href={entry.telHref}
                      aria-label={`اتصال ${entry.number}`}
                      className="flex h-9 w-9 items-center justify-center rounded-xl border border-[rgba(212,175,98,0.3)] bg-[rgba(212,175,98,0.1)] text-[#E8CD8C] transition-colors hover:bg-[rgba(212,175,98,0.2)]"
                    >
                      <Phone className="h-4 w-4" aria-hidden="true" />
                    </a>
                    <button
                      type="button"
                      onClick={() => handleCopy(key, entry.number)}
                      aria-label={`نسخ ${entry.number}`}
                      className="flex h-9 w-9 items-center justify-center rounded-xl border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.04)] text-[#9A968F] transition-colors hover:text-[#F2F0EB]"
                    >
                      {isCopied ? (
                        <Check className="h-4 w-4 text-[#4E9F72]" aria-hidden="true" />
                      ) : (
                        <Copy className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Office & Location */}
      {hasLocation && (
        <section className="qreza-vehicle-card" aria-label="المكتب والعنوان">
          <div className="mb-3 flex items-center gap-2 border-b border-[rgba(255,255,255,0.06)] pb-2.5">
            <Building2 className="h-4 w-4 text-[#D4AF62]" aria-hidden="true" />
            <h2 className="text-[0.86rem] font-bold text-[#E8CD8C]">المكتب والعنوان</h2>
          </div>

          <div className="space-y-3">
            {profile.officeName && (
              <p dir="auto" className="text-[0.94rem] font-bold text-[#F2F0EB]">
                {profile.officeName}
              </p>
            )}

            {profile.workAddress && (
              <p
                dir="auto"
                className="whitespace-pre-line text-[0.86rem] leading-relaxed text-[#9A968F]"
              >
                {profile.workAddress}
              </p>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              {profile.googleMapsUrl && (
                <a
                  href={profile.googleMapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-[12px] border border-[rgba(212,175,98,0.42)] bg-[rgba(212,175,98,0.1)] px-4 py-2 text-[0.84rem] font-bold text-[#E8CD8C] transition-colors hover:bg-[rgba(212,175,98,0.2)]"
                >
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                  <span>فتح في خرائط Google</span>
                </a>
              )}

              {profile.workAddress && (
                <button
                  type="button"
                  onClick={() => handleCopy('address', profile.workAddress!)}
                  className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-[12px] border border-[rgba(255,255,255,0.08)] bg-[#141414] px-4 py-2 text-[0.84rem] font-medium text-[#9A968F] transition-colors hover:text-[#F2F0EB]"
                >
                  {copiedKey === 'address' ? (
                    <>
                      <Check className="h-4 w-4 text-[#4E9F72]" aria-hidden="true" />
                      <span>تم نسخ العنوان</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" aria-hidden="true" />
                      <span>نسخ العنوان</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Working Hours */}
      {profile.workingHours.length > 0 && (
        <section className="qreza-vehicle-card" aria-label="ساعات العمل">
          <div className="mb-3 flex items-center gap-2 border-b border-[rgba(255,255,255,0.06)] pb-2.5">
            <Clock className="h-4 w-4 text-[#D4AF62]" aria-hidden="true" />
            <h2 className="text-[0.86rem] font-bold text-[#E8CD8C]">ساعات العمل</h2>
          </div>
          <div className="space-y-2">
            {profile.workingHours.map((item, idx) => (
              <div
                key={`hours-${idx}`}
                className="flex items-center justify-between gap-3 text-[0.85rem]"
              >
                <span dir="auto" className="text-[#9A968F]">
                  {item.day}
                </span>
                <span dir="auto" className="font-semibold text-[#F2F0EB]">
                  {item.hours}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Social & Direct Links */}
      {hasSocialOrContact && (
        <section className="qreza-vehicle-card" aria-label="روابط التواصل">
          <div className="mb-3 flex items-center gap-2 border-b border-[rgba(255,255,255,0.06)] pb-2.5">
            <Shield className="h-4 w-4 text-[#D4AF62]" aria-hidden="true" />
            <h2 className="text-[0.86rem] font-bold text-[#E8CD8C]">وسائل التواصل</h2>
          </div>
          <div className="grid grid-cols-1 gap-2.5">
            {socialItems.map((item) => {
              const Icon = item.icon;
              const isExternal = item.external !== false;
              return (
                <a
                  key={item.key}
                  href={item.href}
                  target={isExternal ? '_blank' : undefined}
                  rel={isExternal ? 'noopener noreferrer' : undefined}
                  className="qreza-alert-btn min-h-[54px] py-3"
                >
                  <span className="flex items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[rgba(212,175,98,0.2)] bg-[rgba(212,175,98,0.08)] text-[#D4AF62]">
                      <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                    </span>
                    <span className="text-[0.92rem] font-bold text-[#F2F0EB]">
                      {item.label}
                    </span>
                  </span>
                  <ExternalLink
                    className="h-4 w-4 shrink-0 text-[#6E6A63]"
                    aria-hidden="true"
                  />
                </a>
              );
            })}
          </div>
        </section>
      )}

      {/* Additional Links */}
      {profile.additionalLinks.length > 0 && (
        <section className="qreza-vehicle-card" aria-label="روابط إضافية">
          <div className="mb-3 flex items-center gap-2 border-b border-[rgba(255,255,255,0.06)] pb-2.5">
            <Link2 className="h-4 w-4 text-[#D4AF62]" aria-hidden="true" />
            <h2 className="text-[0.86rem] font-bold text-[#E8CD8C]">روابط إضافية</h2>
          </div>
          <div className="grid grid-cols-1 gap-2.5">
            {profile.additionalLinks.map((link, idx) => (
              <a
                key={`link-${idx}`}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                className="qreza-alert-btn min-h-[52px] py-2.5"
              >
                <span
                  dir="auto"
                  className="truncate text-[0.9rem] font-bold text-[#F2F0EB]"
                >
                  {link.label}
                </span>
                <ExternalLink
                  className="h-4 w-4 shrink-0 text-[#6E6A63]"
                  aria-hidden="true"
                />
              </a>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
