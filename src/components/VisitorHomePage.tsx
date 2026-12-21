import {
  Briefcase,
  Car,
  CarTaxiFront,
  ChevronDown,
  Clock,
  Home,
  Link2Off,
  Lock,
  Menu,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Truck,
  UtensilsCrossed,
  Wifi,
  X,
} from 'lucide-react';
import {useEffect, useState} from 'react';
import {CarHeroArtwork} from '../services/car/CarHeroArtwork';
import {PersonalCardHeroArtwork} from '../services/personal/PersonalCardHeroArtwork';
import {QrezaBrandMark} from './QrezaBrandMark';

interface VisitorHomePageProps {
  expiredNotice?: boolean;
  onDismissExpiredNotice?: () => void;
}

interface CardCategoryItem {
  id: string;
  title: string;
  categoryMeta: string;
  statusLabel: string;
  availableNow: boolean;
  description: string;
  highlights: string;
  icon: typeof Car;
}

const CARD_CATEGORIES: readonly CardCategoryItem[] = [
  {
    id: 'car',
    title: 'كروت السيارة',
    categoryMeta: 'المركبات',
    statusLabel: 'متاح الآن',
    availableNow: true,
    description:
      'تواصل فوري مع صاحب السيارة وتنبيهه في الطوارئ عبر qreza.pages.dev مع حماية الرقم وجلسة عرض 120 ثانية.',
    highlights: 'تنبيهات فورية · خصوصية الرقم · مهلة 120 ثانية',
    icon: Car,
  },
  {
    id: 'business',
    title: 'كروت شخصية',
    categoryMeta: 'الأعمال',
    statusLabel: 'متاح الآن',
    availableNow: true,
    description:
      'بطاقة تعريف رقمية تعرض بيانات التواصل المعتمدة ومواعيد العمل وحفظ جهة الاتصال vCard عبر qreza.pages.dev.',
    highlights: 'هوية احترافية · مواعيد العمل · vCard',
    icon: Briefcase,
  },
  {
    id: 'phone',
    title: 'بطاقة الهاتف',
    categoryMeta: 'المفقودات',
    statusLabel: 'قريبًا',
    availableNow: false,
    description:
      'تساعد من يعثر على هاتف مفقود على التواصل مع صاحبه بخصوصية لإرجاع الجهاز بسرعة وأمان.',
    highlights: 'أمان للهاتف · تواصل سريع',
    icon: Smartphone,
  },
  {
    id: 'menu',
    title: 'منيو المطعم',
    categoryMeta: 'الضيافة',
    statusLabel: 'قريبًا',
    availableNow: false,
    description:
      'صفحة منيو تفاعلية للطاولات تتيح للزوار استعراض الأصناف المحدّثة مباشرة عبر المتصفح.',
    highlights: 'منيو رقمي · تحديث فوري للأصناف',
    icon: UtensilsCrossed,
  },
  {
    id: 'wifi',
    title: 'بطاقات واي فاي',
    categoryMeta: 'الشبكات',
    statusLabel: 'قريبًا',
    availableNow: false,
    description:
      'تتيح للمقاهي والمطاعم تحديث بيانات شبكة الواي فاي من المنصة دون إعادة طباعة البطاقة.',
    highlights: 'تحديث كلمة المرور دون إعادة طباعة',
    icon: Wifi,
  },
  {
    id: 'taxi',
    title: 'كارت التاكسي',
    categoryMeta: 'النقل الفردي',
    statusLabel: 'قريبًا',
    availableNow: false,
    description:
      'بطاقة مخصصة لسائقي التوصيل والأجرة لعرض بيانات التواصل المعتمدة وأوقات التفرغ بوضوح.',
    highlights: 'تواصل مباشر · جدول العمل',
    icon: CarTaxiFront,
  },
];

const FEATURE_ITEMS = [
  {
    id: 'privacy',
    title: 'خصوصية وأمان تام',
    desc: 'تنبيهات فورية دون كشف رقم الهاتف الشخصي للعامة إلا بإذن صريح من المالك.',
    icon: Lock,
  },
  {
    id: 'timeout',
    title: 'حماية مهلة 120 ثانية',
    desc: 'إبطال تلقائي لجلسة عرض بيانات السيارة بعد دقيقتين في الواجهة والخادم.',
    icon: Clock,
  },
  {
    id: 'dynamic',
    title: 'مرونة وتحديث مستمر',
    desc: 'بطاقة مطبوعة ثابتة مرتبطة بصفحة ديناميكية تتحكم بحالتها وبياناتها بسهولة.',
    icon: RefreshCw,
  },
  {
    id: 'instant',
    title: 'مباشرة دون تثبيت',
    desc: 'فتح فوري عبر كاميرا الهاتف على qreza.pages.dev بلا تطبيقات أو تسجيل.',
    icon: Sparkles,
  },
] as const;

const HOW_IT_WORKS_STEPS = [
  {
    num: '01',
    title: 'الحصول على البطاقة',
    desc: 'تُطبع بطاقة QR مخصصة للخدمة ومربوطة برمز آمن خاص بالمنصة.',
  },
  {
    num: '02',
    title: 'تفعيل وربط البيانات',
    desc: 'يربط المالك البطاقة بمركبته ويحدد ما يظهر للعامة وخيارات التواصل.',
  },
  {
    num: '03',
    title: 'مسح الزائر للبطاقة',
    desc: 'يمسح الزائر الكارت بكاميرا الهاتف فتفتح صفحة qreza.pages.dev فورًا.',
  },
  {
    num: '04',
    title: 'تنبيه محمي ومؤقت',
    desc: 'يُرسل التنبيه الفوري خلال مهلة 120 ثانية ثم تُغلق الجلسة تلقائيًا.',
  },
] as const;

const FAQ_ITEMS = [
  {
    question: 'هل أحتاج إلى تثبيت تطبيق لفتح بطاقة سيارة عبر QREZA؟',
    answer:
      'لا. عند مسح بطاقة السيارة المعتمدة بكاميرا الهاتف، تُفتح صفحة الزائر مباشرة على qreza.pages.dev دون الحاجة إلى تنزيل أي تطبيق أو إنشاء حساب.',
  },
  {
    question: 'لماذا تنتهي مهلة عرض بيانات السيارة بعد دقيقتين؟',
    answer:
      'لحماية خصوصية صاحب السيارة ومنع استغلال الروابط المحفوظة أو إعادة فتحها لاحقًا؛ لذلك تستمر جلسة العرض 120 ثانية فقط ثم تُغلق الجلسة من الواجهة والخادم.',
  },
  {
    question: 'هل يظهر رقم هاتف صاحب السيارة للجميع؟',
    answer:
      'لا. يظل رقم الهاتف مخفيًا تمامًا ما لم يفعّل صاحب السيارة إتاحته صراحةً، ويمكن للزائر دائمًا إرسال تنبيهات فورية ومجهولة الهوية دون كشف بيانات الطرفين.',
  },
  {
    question: 'هل جميع أنواع البطاقات الأخرى متاحة حاليًا؟',
    answer:
      'خدمتا كروت السيارة والكروت الشخصية متاحتان وتعملان فعليًا الآن على qreza.pages.dev، بينما بقية البطاقات (الهاتف، المنيو، الواي فاي، التاكسي، والنقل والشحن) وتطبيق الإدارة قيد التجهيز وستُطرح قريبًا.',
  },
];

export function VisitorHomePage({
  expiredNotice = false,
  onDismissExpiredNotice,
}: VisitorHomePageProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);
  const [infoModalOpen, setInfoModalOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 36);
    };
    window.addEventListener('scroll', onScroll, {passive: true});
    return () => {
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  const handleCloseMenu = () => setMobileMenuOpen(false);

  return (
    <div className="font-cairo min-h-screen bg-[#0A0A0C] text-[#F2F0EB]">
      {/* ==================== Top Navbar ==================== */}
      <header
        className={`fixed top-0 right-0 left-0 z-50 transition-all duration-300 ${
          scrolled
            ? 'border-b border-[rgba(212,175,55,0.18)] bg-[#0A0A0C]/92 shadow-lg backdrop-blur-md'
            : 'border-b border-transparent bg-transparent'
        }`}
      >
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between gap-6">
            {/* Zone 1: Brand Wordmark */}
            <a
              href="#top"
              className="inline-flex min-h-[40px] items-center rounded-xl px-1 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62]"
              aria-label="QREZA — الصفحة الرئيسية"
            >
              <QrezaBrandMark />
            </a>

            {/* Zone 2: Clean Single-Line Nav Links */}
            <nav
              aria-label="التنقل الرئيسي"
              className="hidden md:flex items-center gap-6 text-xs font-semibold text-zinc-300 lg:text-sm"
            >
              <a
                href="#features"
                className="whitespace-nowrap shrink-0 transition-colors hover:text-[#F3D37A] hover:underline underline-offset-4"
              >
                المميزات
              </a>
              <a
                href="#cards"
                className="whitespace-nowrap shrink-0 transition-colors hover:text-[#F3D37A] hover:underline underline-offset-4"
              >
                أنواع الخدمات
              </a>
              <a
                href="#how-it-works"
                className="whitespace-nowrap shrink-0 transition-colors hover:text-[#F3D37A] hover:underline underline-offset-4"
              >
                كيف تعمل الخدمة
              </a>
              <a
                href="#faq"
                className="whitespace-nowrap shrink-0 transition-colors hover:text-[#F3D37A] hover:underline underline-offset-4"
              >
                الأسئلة الشائعة
              </a>
            </nav>

            {/* Zone 3: Primary CTA */}
            <div className="hidden md:flex items-center shrink-0">
              <button
                type="button"
                onClick={() => setInfoModalOpen(true)}
                className="bg-gold-gradient min-h-[38px] whitespace-nowrap shrink-0 rounded-xl px-4 py-1.5 text-xs font-bold text-[#0A0A0C] shadow-lg shadow-[#D4AF37]/20 transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F3D37A]"
              >
                آلية الاستخدام
              </button>
            </div>

            {/* Mobile Menu Toggle */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-label={mobileMenuOpen ? 'إغلاق القائمة' : 'فتح القائمة'}
              aria-expanded={mobileMenuOpen}
              className="md:hidden flex h-10 w-10 items-center justify-center rounded-xl border border-[rgba(212,175,55,0.3)] bg-[#121216] text-[#F3D37A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62]"
            >
              {mobileMenuOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Menu className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="md:hidden border-b border-[rgba(212,175,55,0.2)] bg-[#121216]/95 backdrop-blur-xl">
            <nav className="space-y-1.5 px-4 py-3" aria-label="قائمة الجوال">
              <a
                href="#features"
                onClick={handleCloseMenu}
                className="block min-h-[40px] rounded-xl px-3.5 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-[#1A1A20] hover:text-[#F3D37A]"
              >
                المميزات
              </a>
              <a
                href="#cards"
                onClick={handleCloseMenu}
                className="block min-h-[40px] rounded-xl px-3.5 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-[#1A1A20] hover:text-[#F3D37A]"
              >
                أنواع الخدمات
              </a>
              <a
                href="#how-it-works"
                onClick={handleCloseMenu}
                className="block min-h-[40px] rounded-xl px-3.5 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-[#1A1A20] hover:text-[#F3D37A]"
              >
                كيف تعمل الخدمة
              </a>
              <a
                href="#faq"
                onClick={handleCloseMenu}
                className="block min-h-[40px] rounded-xl px-3.5 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-[#1A1A20] hover:text-[#F3D37A]"
              >
                الأسئلة الشائعة
              </a>
              <div className="pt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    handleCloseMenu();
                    setInfoModalOpen(true);
                  }}
                  className="bg-gold-gradient min-h-[42px] w-full rounded-xl py-2.5 text-xs font-bold text-[#0A0A0C]"
                >
                  آلية الاستخدام
                </button>
              </div>
            </nav>
          </div>
        )}
      </header>

      <main id="top">
        {/* Session Expiry Notice if redirected from expired /q/:token */}
        {expiredNotice && (
          <div className="mx-auto max-w-4xl px-4 pt-20 sm:px-6">
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xl border border-[rgba(212,175,55,0.45)] bg-[#121216] px-4 py-3 text-xs text-[#F3D37A] shadow-lg sm:text-sm"
            >
              <div className="flex items-center gap-2.5">
                <Clock className="h-4 w-4 shrink-0 text-[#D4AF37]" aria-hidden="true" />
                <span className="font-semibold">
                  انتهت مهلة عرض بيانات السيارة. يرجى مسح رمز QR مرة أخرى لعرض البيانات.
                </span>
              </div>
              {onDismissExpiredNotice && (
                <button
                  type="button"
                  onClick={onDismissExpiredNotice}
                  aria-label="إغلاق التنبيه"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-800 text-zinc-400 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* ==================== Hero Section ==================== */}
        <section
          className={`royal-grid-bg relative overflow-hidden pb-12 sm:pb-14 lg:pb-16 ${
            expiredNotice ? 'pt-8 lg:pt-10' : 'pt-24 lg:pt-28'
          }`}
        >
          <div className="pointer-events-none absolute top-1/4 -right-32 h-64 w-64 rounded-full bg-[#D4AF37]/10 blur-[100px]" />
          <div className="pointer-events-none absolute bottom-10 -left-32 h-72 w-72 rounded-full bg-[#F3D37A]/10 blur-[110px]" />

          <div className="relative z-10 mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-8">
              {/* Text Column */}
              <div className="text-center lg:col-span-6 lg:text-right">
                <p className="mb-3 text-[11px] font-bold tracking-wide text-[#F3D37A] sm:text-xs">
                  منصة QREZA للبطاقات الذكية وحماية الخصوصية
                </p>

                <h1 className="text-balance mb-4 text-2xl font-black leading-[1.32] text-white sm:text-3xl lg:text-[2.45rem] lg:leading-[1.26]">
                  بطاقة QR واحدة.. تربطك بكل ما يهمك{' '}
                  <span className="text-gold-gradient block sm:inline">بذكاء وأمان</span>
                </h1>

                <p className="mx-auto mb-6 max-w-xl text-xs leading-relaxed text-zinc-400 sm:text-sm lg:mx-0">
                  تتيح لك منصة <span className="font-bold text-white">QREZA</span> ربط
                  بطاقات مطبوعة ومخصصة بصفحات ويب سريعة ومحمية على{' '}
                  <span dir="ltr" className="font-semibold text-[#F3D37A]">
                    qreza.pages.dev
                  </span>
                  ، لتسهيل التواصل الفوري وإرسال التنبيهات دون كشف بياناتك الشخصية.
                </p>

                <div className="flex flex-col items-center justify-center gap-3 sm:flex-row lg:justify-start">
                  <button
                    type="button"
                    onClick={() => setInfoModalOpen(true)}
                    className="bg-gold-gradient flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-6 py-2.5 text-xs font-extrabold text-[#0A0A0C] shadow-lg shadow-[#D4AF37]/25 transition-transform active:scale-95 sm:w-auto sm:text-sm"
                  >
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                    <span>تعرّف على خدمة السيارة</span>
                  </button>

                  <a
                    href="#cards"
                    className="flex min-h-[44px] w-full items-center justify-center rounded-xl border border-[rgba(212,175,55,0.3)] bg-[#121216]/85 px-6 py-2.5 text-xs font-bold text-white transition-colors hover:border-[#F3D37A] hover:bg-[#1A1A20] sm:w-auto sm:text-sm"
                  >
                    استكشف البطاقات
                  </a>
                </div>

                {/* Truthful Platform Metrics */}
                <div className="mx-auto mt-7 grid max-w-md grid-cols-3 gap-3 border-t border-zinc-800/80 pt-5 lg:mx-0">
                  <div className="text-center lg:text-right">
                    <div className="text-base font-black tabular-nums text-[#F3D37A] sm:text-lg">
                      120 ثانية
                    </div>
                    <div className="mt-0.5 text-[11px] text-zinc-400">
                      مهلة عرض بيانات السيارة
                    </div>
                  </div>
                  <div className="border-x border-zinc-800/80 px-2 text-center lg:border-r-0 lg:px-0 lg:text-right">
                    <div className="text-base font-black tabular-nums text-[#F3D37A] sm:text-lg">
                      100%
                    </div>
                    <div className="mt-0.5 text-[11px] text-zinc-400">
                      خصوصية رقم المالك
                    </div>
                  </div>
                  <div className="text-center lg:text-right">
                    <div className="text-base font-black tabular-nums text-[#F3D37A] sm:text-lg">
                      0
                    </div>
                    <div className="mt-0.5 text-[11px] text-zinc-400">
                      تطبيقات مطلوبة للزائر
                    </div>
                  </div>
                </div>
              </div>

              {/* Luxury Non-QR Visual Showcase Cards (Zero Fake/Scannable QR) */}
              <div className="flex justify-center lg:col-span-6">
                <div className="grid w-full max-w-[640px] grid-cols-1 gap-4 sm:grid-cols-2">
                  {/* Car Card Showcase */}
                  <div className="animate-float relative w-full">
                    <div className="pointer-events-none absolute inset-0 -z-10 scale-95 rounded-2xl bg-gradient-to-tr from-[#D4AF37]/20 via-transparent to-[#F3D37A]/15 blur-2xl" />

                    <div className="relative flex h-full flex-col overflow-hidden rounded-2xl border border-[rgba(212,175,55,0.4)] bg-gradient-to-br from-[#1A1A20] via-[#111114] to-[#08080A] p-4 shadow-2xl shadow-black/80">
                      <div className="mb-3 flex items-center justify-between gap-2 text-[10px]">
                        <span className="font-bold tracking-wider text-[#F3D37A]">
                          QREZA CAR CARD
                        </span>
                        <span className="shrink-0 font-semibold text-emerald-400">
                          متاح الآن
                        </span>
                      </div>

                      {/* Actual project vehicle illustration — no scannable QR */}
                      <CarHeroArtwork />

                      <div className="mt-3.5 space-y-2 border-t border-zinc-800/80 pt-3 text-[11px]">
                        <div className="flex items-center justify-between gap-2 text-zinc-300">
                          <span className="text-zinc-400">جلسة العرض الآمنة</span>
                          <span className="font-mono font-bold tabular-nums text-[#F3D37A]">
                            02:00
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-zinc-300">
                          <span className="text-zinc-400">النطاق الرسمي</span>
                          <span dir="ltr" className="font-mono text-zinc-200">
                            qreza.pages.dev
                          </span>
                        </div>
                      </div>

                      <div className="mt-3.5 flex items-center justify-center gap-1.5 rounded-xl border border-[rgba(212,175,55,0.22)] bg-[rgba(212,175,55,0.08)] px-2.5 py-2 text-[10px] font-semibold text-[#F3D37A]">
                        <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>معاينة توضيحية · تعمل البطاقات الفعلية عبر الكارت المطبوع</span>
                      </div>
                    </div>
                  </div>

                  {/* Personal Card Showcase */}
                  <div className="animate-float relative w-full">
                    <div className="pointer-events-none absolute inset-0 -z-10 scale-95 rounded-2xl bg-gradient-to-tr from-[#F3D37A]/15 via-transparent to-[#D4AF37]/20 blur-2xl" />

                    <div className="relative flex h-full flex-col overflow-hidden rounded-2xl border border-[rgba(212,175,55,0.4)] bg-gradient-to-br from-[#1A1A20] via-[#111114] to-[#08080A] p-4 shadow-2xl shadow-black/80">
                      <div className="mb-3 flex items-center justify-between gap-2 text-[10px]">
                        <span className="font-bold tracking-wider text-[#F3D37A]">
                          QREZA PERSONAL CARD
                        </span>
                        <span className="shrink-0 font-semibold text-emerald-400">
                          متاح الآن
                        </span>
                      </div>

                      {/* Matching executive personal card illustration — no scannable QR */}
                      <PersonalCardHeroArtwork />

                      <div className="mt-3.5 space-y-2 border-t border-zinc-800/80 pt-3 text-[11px]">
                        <div className="flex items-center justify-between gap-2 text-zinc-300">
                          <span className="text-zinc-400">حفظ جهة الاتصال</span>
                          <span dir="ltr" className="font-mono font-bold text-[#F3D37A]">
                            vCard
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-zinc-300">
                          <span className="text-zinc-400">النطاق الرسمي</span>
                          <span dir="ltr" className="font-mono text-zinc-200">
                            qreza.pages.dev
                          </span>
                        </div>
                      </div>

                      <div className="mt-3.5 flex items-center justify-center gap-1.5 rounded-xl border border-[rgba(212,175,55,0.22)] bg-[rgba(212,175,55,0.08)] px-2.5 py-2 text-[10px] font-semibold text-[#F3D37A]">
                        <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>معاينة توضيحية · تعمل البطاقات الفعلية عبر الكارت المطبوع</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ==================== Features Grid Section ==================== */}
        <section
          id="features"
          className="border-y border-zinc-900 bg-[#121216]/45 py-11 sm:py-14 lg:py-16"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto mb-7 max-w-xl text-center sm:mb-9">
              <span className="text-[11px] font-bold tracking-wider text-[#F3D37A] sm:text-xs">
                المميزات الرئيسية
              </span>
              <h2 className="mt-1.5 mb-2 text-xl font-black text-white sm:text-2xl lg:text-3xl">
                لماذا تختار <span className="text-gold-gradient">QREZA</span>؟
              </h2>
              <p className="text-xs text-zinc-400 sm:text-sm">
                بنية مصممة لحماية بيانات المالك وتمكين الزوار من التواصل الفوري بوضوح وأمان.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
              {FEATURE_ITEMS.map((feature) => {
                const Icon = feature.icon;
                return (
                  <article
                    key={feature.id}
                    className="glass-card flex h-full flex-col rounded-2xl p-3.5 sm:p-5"
                  >
                    <div className="mb-2.5 flex h-9 w-9 items-center justify-center rounded-xl border border-[rgba(212,175,55,0.3)] bg-[rgba(212,175,55,0.1)] text-[#F3D37A] sm:mb-3 sm:h-10 sm:w-10">
                      <Icon className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                    </div>
                    <h3 className="mb-1.5 text-xs font-bold text-white sm:text-sm">
                      {feature.title}
                    </h3>
                    <p className="text-[11px] leading-relaxed text-zinc-400 sm:text-xs">
                      {feature.desc}
                    </p>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* ==================== Service & Card Types Grid Section ==================== */}
        <section id="cards" className="py-11 sm:py-14 lg:py-16">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto mb-7 max-w-xl text-center sm:mb-9">
              <span className="text-[11px] font-bold tracking-wider text-[#F3D37A] sm:text-xs">
                أنواع الخدمات والبطاقات
              </span>
              <h2 className="mt-1.5 mb-2 text-xl font-black text-white sm:text-2xl lg:text-3xl">
                استخدامات وأنواع <span className="text-gold-gradient">البطاقات الذكية</span>
              </h2>
              <p className="text-xs text-zinc-400 sm:text-sm">
                خدمتا كروت السيارة والكروت الشخصية متاحتان الآن، وبقية خدمات QREZA يجري تجهيزها للإطلاق قريبًا.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4">
              {CARD_CATEGORIES.map((card) => {
                const Icon = card.icon;
                return (
                  <article
                    key={card.id}
                    className={`glass-card flex h-full flex-col rounded-2xl p-3.5 sm:p-5 ${
                      card.availableNow
                        ? 'border-[rgba(212,175,55,0.42)]'
                        : 'opacity-90'
                    }`}
                  >
                    <div className="mb-2.5 flex items-start justify-between gap-2 sm:mb-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[rgba(212,175,55,0.3)] bg-[#1A1A20] text-[#F3D37A] sm:h-10 sm:w-10">
                        <Icon className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                      </div>
                      <div className="text-left text-[10px] font-bold leading-tight sm:text-[11px]">
                        <span className="block text-zinc-400">{card.categoryMeta}</span>
                        <span
                          className={
                            card.availableNow ? 'text-emerald-400' : 'text-[#F3D37A]'
                          }
                        >
                          {card.statusLabel}
                        </span>
                      </div>
                    </div>

                    <h3 className="mb-1.5 text-xs font-bold text-white sm:text-sm">
                      {card.title}
                    </h3>
                    <p className="flex-grow text-[11px] leading-relaxed text-zinc-400 sm:text-xs">
                      {card.description}
                    </p>

                    <div className="mt-3 border-t border-zinc-800/80 pt-2.5 text-[10px] font-semibold text-[#F3D37A] sm:text-[11px]">
                      {card.highlights}
                    </div>
                  </article>
                );
              })}

              {/* 7. Logistics & Shipping (Coming Soon) — Unified Inside the Grid */}
              <article className="glass-card col-span-2 flex h-full flex-col justify-between rounded-2xl border-[rgba(212,175,55,0.35)] bg-gradient-to-br from-[#121216] via-[#0A0A0C] to-[#121216] p-3.5 sm:p-5 md:col-span-3 lg:col-span-2">
                <div>
                  <div className="mb-2.5 flex items-start justify-between gap-2 sm:mb-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[rgba(212,175,55,0.4)] bg-[rgba(212,175,55,0.12)] text-[#F3D37A] sm:h-10 sm:w-10">
                      <Truck className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                    </div>
                    <div className="text-left text-[10px] font-bold leading-tight sm:text-[11px]">
                      <span className="block text-zinc-400">النقل البري والشحن</span>
                      <span className="text-[#F3D37A]">قريبًا</span>
                    </div>
                  </div>

                  <h3 className="mb-1.5 text-xs font-bold text-white sm:text-sm">
                    شركات النقل البري والشحن
                  </h3>
                  <p className="text-[11px] leading-relaxed text-zinc-400 sm:text-xs">
                    نظام مخصص لتعريف الطرود وتتبع مسارها عبر بطاقات مشفرة بحيث لا تظهر بيانات العميل عند المسح العادي، وتُتاح حصريًا لمندوبي التوصيل المعتمدين عند الإطلاق.
                  </p>
                </div>

                <div className="mt-3 rounded-xl border border-zinc-800 bg-[#0A0A0C]/85 p-2.5 sm:p-3">
                  <div className="mb-2 text-[10px] font-bold text-[#F3D37A] sm:text-[11px]">
                    مراحل التتبع المخططة (قريبًا):
                  </div>
                  <ol className="grid grid-cols-2 gap-1.5 text-[10px] font-medium text-zinc-300 sm:text-[11px]">
                    <li className="flex items-center gap-1.5">
                      <span className="font-mono font-bold tabular-nums text-[#F3D37A]">
                        01.
                      </span>
                      <span>تجهيز الشحنة</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <span className="font-mono font-bold tabular-nums text-[#F3D37A]">
                        02.
                      </span>
                      <span>مرحلة الشحن</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <span className="font-mono font-bold tabular-nums text-[#F3D37A]">
                        03.
                      </span>
                      <span>الوصول للمخازن</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <span className="font-mono font-bold tabular-nums text-emerald-400">
                        04.
                      </span>
                      <span>التسليم للعميل</span>
                    </li>
                  </ol>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* ==================== How It Works Grid Section ==================== */}
        <section
          id="how-it-works"
          className="border-y border-zinc-900 bg-[#121216]/45 py-11 sm:py-14 lg:py-16"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto mb-7 max-w-xl text-center sm:mb-9">
              <span className="text-[11px] font-bold tracking-wider text-[#F3D37A] sm:text-xs">
                آلية العمل
              </span>
              <h2 className="mt-1.5 mb-2 text-xl font-black text-white sm:text-2xl lg:text-3xl">
                كيف تعمل خدمة <span className="text-gold-gradient">QREZA</span>؟
              </h2>
              <p className="text-xs text-zinc-400 sm:text-sm">
                أربع خطوات واضحة من تفعيل البطاقة المطبوعة حتى تواصل الزائر بأمان.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
              {HOW_IT_WORKS_STEPS.map((step) => (
                <article
                  key={step.num}
                  className="glass-card flex h-full flex-col rounded-2xl p-3.5 sm:p-5"
                >
                  <div className="mb-2.5 flex items-center justify-between gap-2 sm:mb-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[rgba(212,175,55,0.45)] bg-[#0A0A0C] text-xs font-black tabular-nums text-[#F3D37A] shadow-md shadow-[#D4AF37]/10 sm:h-10 sm:w-10 sm:text-sm">
                      {step.num}
                    </div>
                    <span className="text-[10px] font-semibold text-zinc-500 sm:text-[11px]">
                      خطوة {step.num}
                    </span>
                  </div>
                  <h3 className="mb-1.5 text-xs font-bold text-white sm:text-sm">
                    {step.title}
                  </h3>
                  <p className="text-[11px] leading-relaxed text-zinc-400 sm:text-xs">
                    {step.desc}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ==================== FAQ Accordion Section ==================== */}
        <section id="faq" className="py-11 sm:py-14 lg:py-16">
          <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
            <div className="mb-7 text-center sm:mb-9">
              <span className="text-[11px] font-bold tracking-wider text-[#F3D37A] sm:text-xs">
                استفساراتك
              </span>
              <h2 className="mt-1.5 mb-2 text-xl font-black text-white sm:text-2xl lg:text-3xl">
                الأسئلة <span className="text-gold-gradient">الشائعة</span>
              </h2>
              <p className="text-xs text-zinc-400 sm:text-sm">
                إجابات واضحة حول تجربة الزوار وحماية بيانات صاحب السيارة.
              </p>
            </div>

            <div className="space-y-3">
              {FAQ_ITEMS.map((item, idx) => {
                const isOpen = openFaqIndex === idx;
                return (
                  <div
                    key={item.question}
                    className="glass-card overflow-hidden rounded-2xl"
                  >
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => setOpenFaqIndex(isOpen ? null : idx)}
                      className="flex min-h-[50px] w-full items-center justify-between gap-3 px-4 py-3 text-right focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62] sm:px-5 sm:py-3.5"
                    >
                      <span className="text-xs font-bold text-white sm:text-sm">
                        {item.question}
                      </span>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-[#D4AF37] transition-transform duration-300 ${
                          isOpen ? 'rotate-180 text-[#F3D37A]' : ''
                        }`}
                        aria-hidden="true"
                      />
                    </button>
                    {isOpen && (
                      <div className="px-4 pb-3.5 sm:px-5 sm:pb-4">
                        <p className="text-[11px] leading-relaxed text-zinc-400 sm:text-xs">
                          {item.answer}
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* ==================== CTA Banner Section ==================== */}
        <section className="py-8 sm:py-10">
          <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
            <div className="relative overflow-hidden rounded-2xl border border-[rgba(212,175,55,0.4)] bg-gradient-to-br from-[#18181E] via-[#121216] to-[#0A0A0C] p-6 text-center shadow-2xl shadow-[#D4AF37]/10 sm:p-8 lg:p-10">
              <div className="pointer-events-none absolute -top-20 right-1/4 h-56 w-56 rounded-full bg-[#D4AF37]/12 blur-[80px]" />
              <h2 className="text-balance relative z-10 mb-2.5 text-lg font-black text-white sm:text-2xl lg:text-3xl">
                تواصل ذكي يحفظ{' '}
                <span className="text-gold-gradient">خصوصية مركبتك</span>
              </h2>
              <p className="relative z-10 mx-auto mb-5 max-w-lg text-xs text-zinc-400 sm:text-sm">
                تعمل صفحات زوار كروت السيارة والكروت الشخصية مباشرة على{' '}
                <span dir="ltr" className="font-semibold text-[#F3D37A]">
                  https://qreza.pages.dev
                </span>{' '}
                عند مسح أي بطاقة معتمدة، مع إتاحة بقية الخدمات وتطبيق الإدارة قريبًا.
              </p>
              <div className="relative z-10 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <button
                  type="button"
                  onClick={() => setInfoModalOpen(true)}
                  className="bg-gold-gradient min-h-[44px] w-full rounded-xl px-7 py-2.5 text-xs font-extrabold text-[#0A0A0C] shadow-lg shadow-[#D4AF37]/25 transition-transform active:scale-95 sm:w-auto sm:text-sm"
                >
                  تفاصيل الخدمة والتشغيل
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* ==================== Footer ==================== */}
      <footer className="border-t border-zinc-900 bg-[#0A0A0C] py-7">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col items-center justify-between gap-4 md:flex-row">
            <div className="flex flex-wrap items-center justify-center gap-3">
              <QrezaBrandMark />
              <span className="h-3.5 w-px bg-zinc-800" aria-hidden="true" />
              <span dir="ltr" className="text-xs font-medium text-zinc-400">
                qreza.pages.dev
              </span>
            </div>
            <p className="text-center text-xs font-medium text-zinc-500 md:text-left">
              جميع الحقوق محفوظة لمنصة{' '}
              <span className="font-bold text-[#F3D37A]">QREZA</span> &copy; 2026
            </p>
          </div>
        </div>
      </footer>

      {/* ==================== Honest Service Info Modal (No Fake App Links) ==================== */}
      {infoModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="qreza-modal-title"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setInfoModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[rgba(212,175,55,0.4)] bg-[#121216] p-5 shadow-2xl sm:p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl border border-[rgba(212,175,55,0.3)] bg-[rgba(212,175,55,0.1)] text-[#F3D37A]">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <h3 id="qreza-modal-title" className="mb-2 text-base font-bold text-white sm:text-lg">
              كيف تبدأ مع QREZA؟
            </h3>
            <p className="mb-4 text-xs leading-relaxed text-zinc-400 sm:text-sm">
              صفحات زوار كروت السيارة والكروت الشخصية تعمل حاليًا مباشرةً عبر{' '}
              <span dir="ltr" className="font-semibold text-[#F3D37A]">
                qreza.pages.dev
              </span>{' '}
              عند مسح رمز QR المطبوع دون الحاجة إلى تثبيت أي تطبيق.
            </p>
            <div className="mb-5 rounded-xl border border-zinc-800 bg-[#0A0A0C] p-3.5 text-[11px] leading-relaxed text-zinc-300 sm:text-xs">
              تطبيق المالك وروابط المتاجر الرسمية وبقية أنواع البطاقات (المفقودات، المنيو، الواي فاي، التاكسي، والنقل والشحن) ستُتاح <strong className="text-[#F3D37A]">قريبًا</strong>.
            </div>
            <button
              type="button"
              onClick={() => setInfoModalOpen(false)}
              className="bg-gold-gradient min-h-[42px] w-full rounded-xl py-2 text-xs font-bold text-[#0A0A0C] sm:text-sm"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function VisitorNotFoundPage({onReturnHome}: {onReturnHome?: () => void}) {
  return (
    <div className="py-8">
      <section className="qreza-vehicle-card text-center">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-[rgba(212,175,98,0.22)] bg-[rgba(212,175,98,0.08)] text-[#D4AF62]">
          <Link2Off className="h-7 w-7" aria-hidden="true" />
        </div>
        <h1 className="text-balance text-xl font-extrabold text-[#F2F0EB]">
          الصفحة المطلوبة غير موجودة
        </h1>
        <p className="mx-auto mt-3 max-w-sm text-sm leading-relaxed text-[#9A968F]">
          للانتقال إلى صفحة سيارة، يُرجى مسح رمز QR المطبوع على المركبة لفتح الرابط المخصص لها مباشرةً.
        </p>
        {onReturnHome && (
          <div className="mt-6">
            <button
              type="button"
              onClick={onReturnHome}
              className="qreza-gold-btn text-[0.95rem]"
            >
              <Home className="h-4 w-4" aria-hidden="true" />
              <span>العودة إلى الصفحة الرئيسية</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
