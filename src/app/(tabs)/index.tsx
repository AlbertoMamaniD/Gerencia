import { BudgetHeroCard } from '@/components/dashboard/BudgetHeroCard';
import { EnergySavingCard } from '@/components/dashboard/EnergySavingCard';
import { MeterActionCard } from '@/components/dashboard/MeterActionCard';
import { WeeklyConsumptionCard } from '@/components/dashboard/WeeklyConsumptionCard';
import { Screen } from '@/components/layout/Screen';
import { ScreenHeader } from '@/components/layout/ScreenHeader';
import { Banner } from '@/components/ui';
import { roundTo } from '@/domain/billing';
import { useProjection, useWeeklySeries } from '@/hooks/useEnergyInsights';
import { useEnergyStore } from '@/store/useEnergyStore';

export default function DashboardScreen() {
  const meterKWh = useEnergyStore((s) => s.ledger.meterKWh);
  const lastCalibrationTime = useEnergyStore((s) => s.captures[0]?.timestamp ?? null);
  const budget = useEnergyStore((s) => s.budget);
  const alerts = useEnergyStore((s) => s.alerts);
  const dismissAlert = useEnergyStore((s) => s.dismissAlert);

  const projection = useProjection();
  const weekly = useWeeklySeries();
  const dailyTargetBs = roundTo(budget.monthlyBudgetBs / projection.cycle.lengthDays);

  return (
    <Screen
      testID="dashboard-screen"
      header={<ScreenHeader showBrand title="AhorraTech" subtitle="Control de tu factura" />}
    >
      {alerts.map((alert) => (
        <Banner
          key={alert.id}
          tone={alert.severity === 'critical' ? 'danger' : 'warning'}
          title={alert.title}
          message={alert.message}
          onDismiss={() => dismissAlert(alert.id)}
          testID={`alert-${alert.type}`}
        />
      ))}

      <BudgetHeroCard projection={projection} monthlyBudgetBs={budget.monthlyBudgetBs} />

      <MeterActionCard
        meterKWh={meterKWh}
        lastCalibrationTime={lastCalibrationTime}
        ratePerKWh={budget.ratePerKWh}
      />

      <WeeklyConsumptionCard series={weekly} dailyTargetBs={dailyTargetBs} />

      <EnergySavingCard />
    </Screen>
  );
}
