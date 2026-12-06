import type { Capability, Provider } from "./provider";

export interface ProviderRegistration {
  provider: Provider;
  /** Lower runs first (resolve/search priority). */
  priority: number;
  enabled: boolean;
}

/** Holds provider registrations; the only core component that knows concrete provider instances exist. */
export class Registry {
  readonly #registrations: ProviderRegistration[];

  constructor(registrations: ProviderRegistration[]) {
    this.#registrations = [...registrations];
  }

  /** Enabled providers (optionally capability-filtered), priority ascending. */
  list(capability?: Capability): Provider[] {
    return this.#registrations
      .filter((r) => r.enabled)
      .filter((r) => capability === undefined || r.provider.capabilities.has(capability))
      .sort((a, b) => a.priority - b.priority)
      .map((r) => r.provider);
  }

  get(id: string): ProviderRegistration | undefined {
    return this.#registrations.find((r) => r.provider.id === id);
  }
}
