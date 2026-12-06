import { WorkerEntrypoint } from 'cloudflare:workers';
import { catalogRequest } from '../functions/lib/catalog-service.js';

export class TicketPricing extends WorkerEntrypoint {
  fetch(request) {
    return catalogRequest(request, this.env);
  }
}
