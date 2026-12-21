import {Clock} from 'lucide-react';
import type {PersonalWorkingHourEntry} from '../../types/personalCard';
import {
  getLocalizedWeekdayName,
  getLocalizedWorkingHourTime,
} from './personalCardPrivacy';

interface PersonalWorkingHoursSectionProps {
  hours: PersonalWorkingHourEntry[];
  lang: 'ar' | 'en';
}

export function PersonalWorkingHoursSection({
  hours,
  lang,
}: PersonalWorkingHoursSectionProps) {
  if (!hours || hours.length === 0) {
    return null;
  }

  const heading = lang === 'ar' ? 'مواعيد العمل' : 'Working Hours';

  return (
    <section
      className="qreza-personal-section"
      aria-labelledby="qreza-personal-hours-heading"
    >
      <div className="mb-3.5 flex items-center justify-between">
        <h2
          id="qreza-personal-hours-heading"
          className="inline-flex items-center gap-2.5 text-[1rem] font-extrabold text-[#F2F0EB]"
        >
          <Clock
            className="h-[19px] w-[19px] text-[#D4AF62]"
            strokeWidth={2.1}
            aria-hidden="true"
          />
          <span>{heading}</span>
        </h2>
      </div>

      <div className="flex flex-col gap-[9px]">
        {hours.map((entry, idx) => {
          const dayLabel = getLocalizedWeekdayName(entry, lang);
          const timeText = getLocalizedWorkingHourTime(entry, lang);
          const key = entry.dayKey ?? `custom-${idx}-${entry.day}`;

          return (
            <div
              key={key}
              className="flex items-center justify-between gap-3 rounded-[10px] border border-[rgba(255,255,255,0.06)] bg-[#141414] px-[13px] py-[10px] text-[0.86rem]"
            >
              <span dir="auto" className="font-semibold text-[#F2F0EB]">
                {dayLabel}
              </span>
              <span
                dir="ltr"
                className={
                  entry.isClosed
                    ? 'font-semibold text-[#6E6A63]'
                    : 'font-bold text-[#E8CD8C]'
                }
              >
                {timeText}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
