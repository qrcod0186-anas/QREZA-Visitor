import {Clock} from 'lucide-react';
import type {
  PersonalWeekdayKey,
  PersonalWorkingHourEntry,
} from '../../types/personalCard';
import {
  formatTimeDisplay,
  getLocalizedWeekdayName,
} from './personalCardPrivacy';

export const SATURDAY_FIRST_WEEK_ORDER: readonly PersonalWeekdayKey[] = [
  'saturday',
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
];

const SATURDAY_FIRST_INDEX = new Map<PersonalWeekdayKey, number>(
  SATURDAY_FIRST_WEEK_ORDER.map((day, index) => [day, index])
);

const WEEKDAY_LABELS_AR_EN: Record<PersonalWeekdayKey, {ar: string; en: string}> = {
  saturday: {ar: 'السبت', en: 'Saturday'},
  sunday: {ar: 'الأحد', en: 'Sunday'},
  monday: {ar: 'الاثنين', en: 'Monday'},
  tuesday: {ar: 'الثلاثاء', en: 'Tuesday'},
  wednesday: {ar: 'الأربعاء', en: 'Wednesday'},
  thursday: {ar: 'الخميس', en: 'Thursday'},
  friday: {ar: 'الجمعة', en: 'Friday'},
};

export interface GroupedWorkingHourCard {
  key: string;
  startDay: string;
  endDay: string | null;
  label: string;
  timeText: string;
  dayKeys: PersonalWeekdayKey[];
}

function getNormalizedScheduleKey(entry: PersonalWorkingHourEntry): string | null {
  if (entry.isClosed) {
    return null;
  }
  if (entry.open && entry.close) {
    return `${entry.open.trim().toUpperCase()}__${entry.close.trim().toUpperCase()}`;
  }
  const fallback = entry.hours.trim();
  if (!fallback) {
    return null;
  }
  return `RAW__${fallback.toLowerCase()}`;
}

function getDisplayTimeText(entry: PersonalWorkingHourEntry): string {
  if (entry.open && entry.close) {
    return `${formatTimeDisplay(entry.open)} – ${formatTimeDisplay(entry.close)}`;
  }
  return entry.hours.trim();
}

/**
 * Filters out closed days, orders valid open days strictly Saturday -> Friday,
 * and groups only consecutive open days with identical open & close times.
 * Never wraps across the Friday -> Saturday week boundary.
 */
export function groupWorkingHoursForDisplay(
  hours: PersonalWorkingHourEntry[],
  lang: 'ar' | 'en'
): GroupedWorkingHourCard[] {
  if (!Array.isArray(hours) || hours.length === 0) {
    return [];
  }

  const openKnownDays: Array<{
    entry: PersonalWorkingHourEntry;
    dayKey: PersonalWeekdayKey;
    index: number;
    scheduleKey: string;
    timeText: string;
  }> = [];
  const openCustomDays: Array<{
    entry: PersonalWorkingHourEntry;
    timeText: string;
  }> = [];
  const seenWeekdays = new Set<PersonalWeekdayKey>();

  for (const entry of hours) {
    const scheduleKey = getNormalizedScheduleKey(entry);
    if (!scheduleKey) {
      continue;
    }
    const timeText = getDisplayTimeText(entry);
    if (!timeText) {
      continue;
    }
    if (entry.dayKey !== null && SATURDAY_FIRST_INDEX.has(entry.dayKey)) {
      if (seenWeekdays.has(entry.dayKey)) {
        continue;
      }
      seenWeekdays.add(entry.dayKey);
      openKnownDays.push({
        entry,
        dayKey: entry.dayKey,
        index: SATURDAY_FIRST_INDEX.get(entry.dayKey)!,
        scheduleKey,
        timeText,
      });
    } else {
      openCustomDays.push({entry, timeText});
    }
  }

  openKnownDays.sort((a, b) => a.index - b.index);

  const groups: GroupedWorkingHourCard[] = [];

  for (const item of openKnownDays) {
    const prev = groups[groups.length - 1];
    const canMerge =
      prev &&
      prev.dayKeys.length > 0 &&
      SATURDAY_FIRST_INDEX.get(prev.dayKeys[prev.dayKeys.length - 1]) === item.index - 1 &&
      prev.timeText === item.timeText &&
      prev.key.endsWith(`::${item.scheduleKey}`);

    if (canMerge) {
      const endLabel = WEEKDAY_LABELS_AR_EN[item.dayKey][lang];
      prev.endDay = endLabel;
      prev.dayKeys.push(item.dayKey);
      prev.label = `${prev.startDay} – ${endLabel}`;
    } else {
      const startLabel = WEEKDAY_LABELS_AR_EN[item.dayKey][lang];
      groups.push({
        key: `${item.dayKey}::${item.scheduleKey}`,
        startDay: startLabel,
        endDay: null,
        label: startLabel,
        timeText: item.timeText,
        dayKeys: [item.dayKey],
      });
    }
  }

  openCustomDays.forEach((item, idx) => {
    const label = getLocalizedWeekdayName(item.entry, lang);
    groups.push({
      key: `custom-${idx}-${label}`,
      startDay: label,
      endDay: null,
      label,
      timeText: item.timeText,
      dayKeys: [],
    });
  });

  return groups;
}

interface PersonalWorkingHoursSectionProps {
  hours: PersonalWorkingHourEntry[];
  lang: 'ar' | 'en';
}

export function PersonalWorkingHoursSection({
  hours,
  lang,
}: PersonalWorkingHoursSectionProps) {
  const groupedCards = groupWorkingHoursForDisplay(hours, lang);

  if (groupedCards.length === 0) {
    return null;
  }

  const heading = lang === 'ar' ? 'مواعيد العمل' : 'Working Hours';
  const gridClass =
    groupedCards.length === 1
      ? 'qreza-personal-hours-grid is-single'
      : 'qreza-personal-hours-grid';

  return (
    <section
      className="qreza-personal-section"
      aria-labelledby="qreza-personal-hours-heading"
    >
      <div className="mb-3.5 flex items-center justify-between">
        <h2
          id="qreza-personal-hours-heading"
          className="qreza-personal-section-title inline-flex items-center gap-2.5 text-[1rem] font-extrabold text-[#F2F0EB]"
        >
          <Clock
            className="h-[19px] w-[19px] shrink-0 text-[#D4AF62]"
            strokeWidth={2.1}
            aria-hidden="true"
          />
          <span>{heading}</span>
        </h2>
      </div>

      <div className={gridClass}>
        {groupedCards.map((card) => (
          <div key={card.key} className="qreza-personal-hours-card">
            <span dir="auto" className="qreza-personal-hours-day">
              {card.label}
            </span>
            <span dir="ltr" className="qreza-personal-hours-time">
              {card.timeText}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
