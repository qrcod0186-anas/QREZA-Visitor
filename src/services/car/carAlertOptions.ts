import type {CarAlertOption, CarAlertType} from '../../types/visitor';

export const CAR_ALERT_OPTIONS: readonly CarAlertOption[] = [
  {
    value: 'blocking_road',
    label: 'السيارة تعيق الطريق',
    helper: 'إبلاغ المالك بأن السيارة تعرقل المرور أو مدخلًا',
  },
  {
    value: 'lights_on',
    label: 'أنوار السيارة تعمل',
    helper: 'تنبيه المالك لترك المصابيح مضاءة',
  },
  {
    value: 'doors_open',
    label: 'أبواب السيارة مفتوحة',
    helper: 'تنبيه المالك بترك باب أو نافذة غير مغلقة',
  },
  {
    value: 'vehicle_damaged',
    label: 'السيارة تعرضت للضرر',
    helper: 'إخطار المالك بوجود احتكاك أو ضرر بالمركبة',
  },
  {
    value: 'other',
    label: 'تنبيه آخر',
    helper: 'إرسال ملاحظة مخصصة لمالك السيارة',
  },
] as const;

export function getCarAlertLabel(alertType: CarAlertType): string {
  const match = CAR_ALERT_OPTIONS.find((item) => item.value === alertType);
  return match ? match.label : 'تنبيه';
}
