import { describe, expect, it } from 'vitest';
import { AppController } from '../../src/app/app-controller';
import { DEFAULT_TRACKING_CONFIG } from '../../src/config/tracking-config';
import { JourneyStateEstimator } from '../../src/domain/railway/journey-state-estimator';
import { RailwayDataRepository } from '../../src/domain/railway/repository';
import { EstimationLogger } from '../../src/infrastructure/logging/logger';
import { HudRenderer } from '../../src/infrastructure/even-g2/hud-renderer';

const repository = {
  ensureCoverageAround: async () => ({ state: 'bundled', loadedTileCount: 0 }),
} as unknown as RailwayDataRepository;

// Borrow the controller's initial speed/journey state instead of hand-building them.
function initialStates() {
  const controller: any = new AppController(
    { start: () => {}, stop: () => {} },
    { match: async () => null, reset: () => {} } as any,
    new JourneyStateEstimator(repository, DEFAULT_TRACKING_CONFIG),
    repository,
    { connect: async () => false, render: async () => {}, clear: async () => {}, getLastImageResult: () => 'none' },
    new EstimationLogger(),
    DEFAULT_TRACKING_CONFIG
  );
  return { speed: controller.currentFullSpeedState, journey: controller.currentJourney };
}

describe('HudRenderer area', () => {
  const { speed, journey } = initialStates();
  const renderer = new HudRenderer();

  it('puts the given area into the model as-is', () => {
    const area = { prefectureName: '埼玉県', isCrossing: true };
    expect(renderer.createViewModel(speed, journey, 1000, area).area).toBe(area);
  });

  it('leaves area undefined when not given', () => {
    expect(renderer.createViewModel(speed, journey, 1000).area).toBeUndefined();
  });

  it('keeps the prefecture name out of rawFormattedText', () => {
    const model = renderer.createViewModel(speed, journey, 1000, { prefectureName: '埼玉県', isCrossing: true });
    expect(model.rawFormattedText).not.toContain('埼玉県');
    expect(model.rawFormattedText).toBe(renderer.createViewModel(speed, journey, 1000).rawFormattedText);
  });
});
