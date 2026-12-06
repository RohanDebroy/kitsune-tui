/** Typed errors surfaced by net/aggregator/services and rendered as toasts (spec §7.4). */

function named(name: string) {
  return class extends Error {
    override readonly name = name;
  };
}

export const ProviderTimeoutError = named("ProviderTimeoutError");
export const CircuitOpenError = named("CircuitOpenError");
export const ChallengeFailedError = named("ChallengeFailedError");
export const NetworkError = named("NetworkError");
export const MpvMissingError = named("MpvMissingError");
export const YtDlpMissingError = named("YtDlpMissingError");
