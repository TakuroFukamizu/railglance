import { describe, expect, it } from 'vitest';
import { AppController } from '../../src/app/app-controller';
import { DEFAULT_TRACKING_CONFIG } from '../../src/config/tracking-config';
import { JourneyStateEstimator } from '../../src/domain/railway/journey-state-estimator';
import { RailwayDataRepository } from '../../src/domain/railway/repository';
import { EstimationLogEntry, EstimationLogger } from '../../src/infrastructure/logging/logger';
import { createEstimationTelemetryEvent } from '../../src/infrastructure/telemetry/types';

const repository = {} as unknown as RailwayDataRepository;

describe('estimation telemetry and area', () => {
  it('does not include the prefecture name or the area field', () => {
    const controller: any = new AppController(
      { start: () => {}, stop: () => {} },
      { match: async () => null, reset: () => {} } as any,
      new JourneyStateEstimator(repository, DEFAULT_TRACKING_CONFIG),
      repository,
      { connect: async () => false, render: async () => {}, clear: async () => {}, getLastImageResult: () => 'none' },
      new EstimationLogger(),
      DEFAULT_TRACKING_CONFIG
    );
    const entry: EstimationLogEntry = {
      timestampMs: 1000,
      rawLocation: null,
      speedState: controller.currentFullSpeedState,
      match: null,
      journey: controller.currentJourney,
      hudViewModel: { ...controller.currentViewModel, area: { prefectureName: '埼玉県', isCrossing: true } },
    };
    const event = createEstimationTelemetryEvent(
      {
        sessionId: 's',
        release: 'r',
        environment: 'development',
        datasetVersion: null,
        evenSdkVersion: 'unknown',
      },
      entry
    );
    const json = JSON.stringify(event);
    expect(json).not.toContain('埼玉県');
    expect(json).not.toContain('area');
    expect(json).not.toContain('prefectureName');
  });
});
