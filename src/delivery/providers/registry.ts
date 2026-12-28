/**
 * Provider registry / factory (brief Day 7): maps each channel to
 * its providers in failover order (delivery_providers.priority).
 * The registry is failover-ready but deliberately does not fail
 * over: choosing the next provider on a retryable failure, with
 * idempotency across the switch, is the Day 8 routing engine.
 *
 * Day 8 registers the APNS provider behind FCM, completing the
 * brief's push failover pair FCM -> APNS (MSG91 -> Twilio for SMS).
 */
import { ApnsPushProvider } from './apns-provider';
import { EmailProvider } from './email-provider';
import { InAppProvider } from './in-app-provider';
import { FcmPushProvider } from './push-provider';
import { Msg91SmsProvider, TwilioSmsProvider, type SmsDispatchGuard } from './sms-provider';
import { WhatsAppProvider } from './whatsapp-provider';
import type { DeliveryProvider, ProviderChannel, ProviderHealth } from './types';

export class ProviderRegistry {
  private readonly byChannel = new Map<ProviderChannel, DeliveryProvider[]>();

  register(provider: DeliveryProvider): this {
    const list = this.byChannel.get(provider.channel) ?? [];
    list.push(provider);
    list.sort((a, b) => a.priority - b.priority);
    this.byChannel.set(provider.channel, list);
    return this;
  }

  /** Providers for a channel in failover order; empty if none. */
  forChannel(channel: ProviderChannel): readonly DeliveryProvider[] {
    return this.byChannel.get(channel) ?? [];
  }

  /** First-choice provider for a channel, if one is registered. */
  primary(channel: ProviderChannel): DeliveryProvider | undefined {
    return this.forChannel(channel)[0];
  }

  channels(): ProviderChannel[] {
    return [...this.byChannel.keys()];
  }

  all(): DeliveryProvider[] {
    return [...this.byChannel.values()].flat();
  }

  /** Health of every registered provider (Day 12 /health input). */
  healthCheckAll(): Promise<ProviderHealth[]> {
    return Promise.all(this.all().map((provider) => provider.healthCheck()));
  }
}

/**
 * Default wiring from environment: credentials present means
 * sandbox mode against the real test endpoints, absent means mock
 * transport. The SMS guard should be the Day 6 compliance gate's
 * guardSmsDispatch so DND is re-checked at dispatch.
 */
export function createDefaultRegistry(
  env: NodeJS.ProcessEnv = process.env,
  smsGuard?: SmsDispatchGuard,
): ProviderRegistry {
  return new ProviderRegistry()
    .register(Msg91SmsProvider.fromEnv(env, smsGuard))
    .register(TwilioSmsProvider.fromEnv(env, smsGuard))
    .register(EmailProvider.fromEnv(env))
    .register(FcmPushProvider.fromEnv(env))
    .register(ApnsPushProvider.fromEnv(env))
    .register(WhatsAppProvider.fromEnv(env))
    .register(new InAppProvider());
}
