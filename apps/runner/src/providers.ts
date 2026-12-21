/**
 * Opens the provider a runner is configured for (post-takeover §10). The fixture is the only provider Shortpaid can
 * act on; an anchor's SEP-24 records and a provider export file are observed only, each under its own detection
 * policy, so an independent provider's findings are escalations, never recoveries.
 */
import { readFileSync, statSync } from 'node:fs';
import { Keypair } from '@stellar/stellar-sdk';
import { AnchorClient, Sep24ObservationPort, detectionPolicyForAnchor } from '@shortpaid/anchor';
import type { DetectionPolicy } from '@shortpaid/core';
import { FixtureProviderClient, ImportedObservationPort, type ObservationPort } from '@shortpaid/provider';
import { fixturePolicy, type ProviderSource, type RunnerConfig } from './config.ts';

/** An export larger than this is refused before it is read (a provider export is records, not media). */
export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;

export function providerSource(config: RunnerConfig): ProviderSource {
  if (config.provider) return config.provider;
  if (!config.providerUrl || !config.providerToken) throw new Error('no provider is configured');
  return { kind: 'fixture', url: config.providerUrl, token: config.providerToken };
}

/** No calibration: whatever the grace, findings from an export are never grounds for a recovery. */
export function importPolicy(scope: string, graceMs: number): DetectionPolicy {
  return {
    schema: 'shortpaid.detection-policy/1',
    name: 'import-uncalibrated',
    providerScope: scope,
    network: 'testnet',
    graceMs,
    calibration: null,
  };
}

export function readImport(src: Extract<ProviderSource, { kind: 'import' }>): ImportedObservationPort {
  const size = statSync(src.file).size;
  if (size > MAX_IMPORT_BYTES)
    throw new Error(`import file is ${size} bytes; the limit is ${MAX_IMPORT_BYTES} (split the export)`);
  const text = readFileSync(src.file, 'utf8');
  return /\.csv$/i.test(src.file)
    ? ImportedObservationPort.fromCsv(text, src.name ?? '', src.exportedAt ?? '')
    : ImportedObservationPort.fromJson(text);
}

export async function openProvider(
  config: RunnerConfig,
  o: { fetchImpl?: typeof fetch } = {},
): Promise<{ port: ObservationPort; policy: DetectionPolicy; source: ProviderSource }> {
  const source = providerSource(config);
  switch (source.kind) {
    case 'fixture':
      return {
        port: new FixtureProviderClient(source.url, source.token),
        policy: config.policy ?? fixturePolicy(config.graceMs),
        source,
      };
    case 'import': {
      const port = readImport(source);
      return { port, policy: config.policy ?? importPolicy(port.scope, config.graceMs), source };
    }
    case 'sep24': {
      const anchor = new AnchorClient({
        homeDomain: source.homeDomain,
        ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}),
      });
      await anchor.authenticate(Keypair.fromSecret(source.authSecret));
      return {
        port: new Sep24ObservationPort(anchor, source.trackedIds),
        policy: config.policy ?? detectionPolicyForAnchor(source.homeDomain),
        source,
      };
    }
  }
}
