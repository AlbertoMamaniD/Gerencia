import { fireEvent, screen } from '@testing-library/react-native';
import { EnergySavingCard } from '@/components/dashboard/EnergySavingCard';
import { MeterActionCard } from '@/components/dashboard/MeterActionCard';
import { renderWithProviders } from '@/test-utils/render';

describe('MeterActionCard (MVP)', () => {
  it('muestra la lectura, la tarifa y permite registrar en 1 toque', async () => {
    await renderWithProviders(
      <MeterActionCard
        meterKWh={1452.7}
        lastCalibrationTime={Date.now() - 3600000}
        ratePerKWh={0.74}
      />
    );

    expect(screen.getByText('Tu Medidor de Luz')).toBeOnTheScreen();
    expect(screen.getByText('1.452,7 kWh')).toBeOnTheScreen();
    expect(screen.getByText('Bs 0,74')).toBeOnTheScreen();
    expect(screen.getByTestId('quick-scan-cta')).toBeOnTheScreen();
  });

  it('muestra estado sin datos cuando aún no hay lecturas', async () => {
    await renderWithProviders(
      <MeterActionCard meterKWh={0} lastCalibrationTime={null} ratePerKWh={0.74} />
    );

    expect(screen.getByText('Sin datos')).toBeOnTheScreen();
    expect(screen.getByText('Foto pendiente')).toBeOnTheScreen();
  });
});

describe('EnergySavingCard (MVP)', () => {
  it('muestra consejos de ahorro en dinero (Bs) y permite rotar', async () => {
    await renderWithProviders(<EnergySavingCard />);

    expect(screen.getByText('Tip de Ahorro Familiar')).toBeOnTheScreen();
    expect(screen.getByText(/Ahorro estimado/)).toBeOnTheScreen();

    // Rotar consejo
    fireEvent.press(screen.getByRole('button', { name: 'Ver otro consejo de ahorro' }));
    expect(screen.getByText('Tip de Ahorro Familiar')).toBeOnTheScreen();
  });
});
