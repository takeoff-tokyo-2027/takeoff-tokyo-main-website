import { WorkerEntrypoint } from 'cloudflare:workers';
import { drainOutbox } from './email-outbox.js';

export class TicketEmail extends WorkerEntrypoint {
  /** @param {'local' | 'staging' | 'production'} environment */
  async wake(environment) {
    if (environment !== this.env.APP_ENV) throw new Error('Email environment mismatch');
    await drainOutbox(this.env);
  }
}
