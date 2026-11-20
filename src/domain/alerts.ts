/**
 * Motor de alertas: evalúa condiciones presupuestarias y reconcilia la lista activa
 * sin repetir alertas que el usuario ya descartó mientras la condición siga vigente.
 */

import { formatCurrency } from '@/utils/formatters';
import { ActiveAlert, AlertSeverity, AlertType } from './types';

export interface AlertConditionInput {
  consumedPct: number;
  warningThresholdPct: number;
  monthlyBudgetBs: number;
}

export interface AlertCondition {
  type: AlertType;
  severity: AlertSeverity;
  title: string;
  message: string;
}

export function evaluateAlertConditions(input: AlertConditionInput): AlertCondition[] {
  const conditions: AlertCondition[] = [];

  if (input.monthlyBudgetBs > 0) {
    if (input.consumedPct >= 100) {
      conditions.push({
        type: 'budget_exceeded',
        severity: 'critical',
        title: 'Presupuesto agotado',
        message: `Superaste tu presupuesto de ${formatCurrency(input.monthlyBudgetBs)} para este ciclo.`,
      });
    } else if (input.consumedPct >= input.warningThresholdPct) {
      conditions.push({
        type: 'budget_warning',
        severity: 'warning',
        title: 'Cerca de tu límite',
        message: `Ya usaste más del ${input.warningThresholdPct}% de tu presupuesto de ${formatCurrency(input.monthlyBudgetBs)}.`,
      });
    }
  }

  return conditions;
}

export interface ReconcileResult {
  alerts: ActiveAlert[];
  dismissed: AlertType[];
  /** Alertas que aparecieron en esta evaluación (para notificar). */
  added: ActiveAlert[];
}

export function reconcileAlerts(
  current: ActiveAlert[],
  conditions: AlertCondition[],
  dismissed: AlertType[],
  now: number
): ReconcileResult {
  const activeTypes = new Set(conditions.map((c) => c.type));
  // Un descarte deja de aplicar cuando la condición desaparece.
  const stillDismissed = dismissed.filter((type) => activeTypes.has(type));
  const added: ActiveAlert[] = [];

  const alerts = conditions
    .filter((c) => !stillDismissed.includes(c.type))
    .map((condition) => {
      const existing = current.find((a) => a.type === condition.type);
      if (existing) {
        return { ...existing, title: condition.title, message: condition.message, severity: condition.severity };
      }
      const alert: ActiveAlert = { id: `${condition.type}-${now}`, timestamp: now, ...condition };
      added.push(alert);
      return alert;
    })
    .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1));

  return { alerts, dismissed: stillDismissed, added };
}

/** Evita re-renderizar si nada cambió realmente. */
export function alertsEqual(a: ActiveAlert[], b: ActiveAlert[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((alert, i) => alert.id === b[i].id && alert.message === b[i].message);
}

export interface NotificationRecord {
  at: number;
  cycleKey: string | null;
}

/**
 * Decide si una alerta nueva merece notificación del sistema:
 * - presupuesto: una sola vez por ciclo de facturación.
 */
export function shouldNotifyAlert(
  _alert: ActiveAlert,
  last: NotificationRecord | undefined,
  cycleKey: string | null
): boolean {
  if (!last) return true;
  return last.cycleKey !== cycleKey;
}
