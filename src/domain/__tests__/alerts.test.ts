import { alertsEqual, evaluateAlertConditions, reconcileAlerts, shouldNotifyAlert } from '../alerts';

const base = {
  consumedPct: 10,
  warningThresholdPct: 80,
  monthlyBudgetBs: 180,
};

describe('evaluateAlertConditions', () => {
  it('sin condiciones no hay alertas', () => {
    expect(evaluateAlertConditions(base)).toEqual([]);
  });

  it('advertencia y excedido son excluyentes', () => {
    expect(evaluateAlertConditions({ ...base, consumedPct: 85 }).map((a) => a.type)).toEqual(['budget_warning']);
    expect(evaluateAlertConditions({ ...base, consumedPct: 100 }).map((a) => a.type)).toEqual(['budget_exceeded']);
  });

  it('sin presupuesto no alerta', () => {
    expect(evaluateAlertConditions({ ...base, monthlyBudgetBs: 0, consumedPct: 500 })).toEqual([]);
  });
});

describe('reconcileAlerts', () => {
  const warning = evaluateAlertConditions({ ...base, consumedPct: 85 });
  const exceeded = evaluateAlertConditions({ ...base, consumedPct: 105 });

  it('crea alertas nuevas y las reporta como agregadas', () => {
    const r = reconcileAlerts([], warning, [], 1000);
    expect(r.alerts).toHaveLength(1);
    expect(r.added).toHaveLength(1);
    expect(r.alerts[0].id).toBe('budget_warning-1000');
  });

  it('conserva el id de una alerta existente (no notifica dos veces)', () => {
    const first = reconcileAlerts([], warning, [], 1000);
    const second = reconcileAlerts(first.alerts, warning, [], 2000);
    expect(second.alerts[0].id).toBe('budget_warning-1000');
    expect(second.added).toHaveLength(0);
  });

  it('una alerta descartada no reaparece mientras siga la condición', () => {
    const r = reconcileAlerts([], warning, ['budget_warning'], 1000);
    expect(r.alerts).toHaveLength(0);
    expect(r.dismissed).toEqual(['budget_warning']);
  });

  it('el descarte se olvida cuando la condición desaparece', () => {
    const r = reconcileAlerts([], [], ['budget_warning'], 1000);
    expect(r.dismissed).toEqual([]);
  });

  it('ordena las críticas primero', () => {
    const r = reconcileAlerts([], [...exceeded, ...warning], [], 1000);
    expect(r.alerts[0].severity).toBe('critical');
  });

  it('alertsEqual compara ids y mensajes', () => {
    const a = reconcileAlerts([], warning, [], 1).alerts;
    expect(alertsEqual(a, a)).toBe(true);
    expect(alertsEqual(a, [])).toBe(false);
    expect(alertsEqual(a, [{ ...a[0], message: 'otro' }])).toBe(false);
  });
});

describe('shouldNotifyAlert', () => {
  const budget = { id: 'b', type: 'budget_warning' as const, title: '', message: '', severity: 'warning' as const, timestamp: 10_000 };

  it('primera vez siempre notifica', () => {
    expect(shouldNotifyAlert(budget, undefined, '2026-10-01')).toBe(true);
  });

  it('presupuesto: una sola vez por ciclo', () => {
    expect(shouldNotifyAlert(budget, { at: 0, cycleKey: '2026-10-01' }, '2026-10-01')).toBe(false);
    expect(shouldNotifyAlert(budget, { at: 0, cycleKey: '2026-10-01' }, '2026-11-01')).toBe(true);
  });
});
