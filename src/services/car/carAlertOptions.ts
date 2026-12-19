import type {CarAlertOption, CarAlertType} from '../../types/visitor';

export function getCarAlertLabel(
  alertType: CarAlertType,
  options: readonly CarAlertOption[] = []
): string {
  const match = options.find((item) => item.value === alertType);
  return match ? match.label : 'تنبيه';
}
