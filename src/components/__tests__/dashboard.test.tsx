import { screen } from '@testing-library/react-native';
import { BudgetHeroCard } from '@/components/dashboard/BudgetHeroCard';
import { WeeklyConsumptionCard } from '@/components/dashboard/WeeklyConsumptionCard';
import { calculateFinancialProjection } from '@/domain/billing';
import { buildWeeklySeries } from '@/domain/meter';
import { renderWithProviders } from '@/test-utils/render';

const projectionFor = (kWh: number) =>
  calculateFinancialProjection({
    cycleEnergyKWh: kWh,
    ratePerKWh: 1,
    monthlyBudgetBs: 100,
    cycleStartDay: 1,
    warningThresholdPct: 80,
    referenceDate: new Date(2026, 9, 10),
  });

describe('BudgetHeroCard', () => {
  it.each([
    [20, 'En meta', 'Disponible'],
    [85, 'Cerca del límite', 'Disponible'],
    [120, 'Excedido', 'Excedido'],
  ])('%s kWh → %s', async (kWh, status, statLabel) => {
    await renderWithProviders(<BudgetHeroCard projection={projectionFor(kWh)} monthlyBudgetBs={100} />);
    expect(screen.getByLabelText(`Estado: ${status}`)).toBeOnTheScreen();
    expect(screen.getByLabelText(new RegExp(`^${statLabel}:`))).toBeOnTheScreen();
    expect(screen.getByRole('progressbar')).toBeOnTheScreen();
  });
});

describe('WeeklyConsumptionCard', () => {
  it('estado vacío cuando no hay consumo', async () => {
    await renderWithProviders(<WeeklyConsumptionCard series={buildWeeklySeries({}, 0.85)} dailyTargetBs={6} />);
    expect(screen.getByText('Todavía no hay consumo registrado esta semana.')).toBeOnTheScreen();
  });

  it('describe el gráfico para lectores de pantalla', async () => {
    const today = new Date();
    const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    await renderWithProviders(<WeeklyConsumptionCard series={buildWeeklySeries({ [key]: 4 }, 1)} dailyTargetBs={3} />);
    expect(screen.getByLabelText(/Hoy: 4,00/)).toBeOnTheScreen();
  });
});
